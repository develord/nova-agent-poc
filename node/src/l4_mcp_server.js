// Couche 4 – Serveur MCP « ElectroNova » (processus séparé, transport stdio).
// Il expose les systèmes internes comme outils MCP. Chaque outil reçoit
// `auth_token` : c'est ICI, côté serveur, que la couche 5 (droits) et les
// plafonds de la couche 6 s'appliquent. Le modèle ne voit jamais ce paramètre.
//
// Lancement manuel pour l'explorer :  node src/l4_mcp_server.js
import fs from 'node:fs';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod';
import { DATA, REFUND_AUTO_LIMIT } from './config.js';
import { normalize } from './l3_rag.js';
import { canCall, verifyToken } from './l5_auth.js';

const DB = JSON.parse(fs.readFileSync(`${DATA}/db.json`, 'utf8'));
const server = new McpServer({ name: 'electronova', version: '1.0.0' });

const reply = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data) }] });
const log = (msg) => process.stderr.write(`[mcp-server] ${msg}\n`);

/** Renvoie les claims si l'appel est autorisé, sinon lève une erreur. */
function authorize(tool, token) {
  const claims = verifyToken(token);
  if (!canCall(claims.role, tool)) throw new Error(`accès refusé : le rôle '${claims.role}' n'a pas accès à ${tool}`);
  return claims;
}

const owns = (claims, order) => claims.role !== 'customer' || order.customer === claims.customer_id;

/** Enregistre un outil protégé : toute erreur devient un résultat { error } lisible par le modèle. */
function tool(name, description, shape, handler) {
  server.registerTool(name, { description, inputSchema: z.object({ ...shape, auth_token: z.string().default('') }) },
    async ({ auth_token, ...args }) => {
      try {
        return reply(handler(args, authorize(name, auth_token)));
      } catch (e) {
        return reply({ error: e.message });
      }
    });
}

function findOrder(orderId, claims) {
  const order = DB.orders[orderId.toUpperCase()];
  if (!order || !owns(claims, order)) throw new Error(`commande ${orderId} introuvable pour cet utilisateur`);
  return order;
}

function newTicket(subject, description, priority, author) {
  const ticket = { id: `T${4471 + DB.tickets.length}`, subject, description, priority, author, created: new Date().toISOString() };
  DB.tickets.push(ticket);
  return ticket;
}

tool('get_order_status', "Donne le statut, le transporteur et la date prévue d'une commande (ex. A812).",
  { order_id: z.string() }, ({ order_id }, claims) => {
    const o = findOrder(order_id, claims);
    const c = DB.customers[o.customer];
    return { order_id: order_id.toUpperCase(), item: o.item, price: o.price, status: o.status, carrier: o.carrier,
      eta: o.eta, refunded: o.refunded, contact: { name: c.name, email: c.email, phone: c.phone } };
  });

tool('refund_order', "Rembourse tout ou partie d'une commande. Au-delà du plafond automatique, crée une demande de validation manager au lieu de rembourser.",
  { order_id: z.string(), amount: z.number(), reason: z.string() }, ({ order_id, amount, reason }, claims) => {
    const o = findOrder(order_id, claims);
    const remaining = o.price - o.refunded;
    if (amount <= 0 || amount > remaining) return { error: `montant invalide : ${amount} € (reste remboursable : ${remaining} €)` };
    if (amount > REFUND_AUTO_LIMIT && !['manager', 'service'].includes(claims.role)) {
      const t = newTicket(`Validation remboursement ${order_id} : ${amount} €`, reason, 'haute', claims.sub);
      return { status: 'en_attente_validation', ticket_id: t.id, message: `Remboursement > ${REFUND_AUTO_LIMIT} € : validation manager requise` };
    }
    o.refunded += amount;
    log(`REMBOURSEMENT ${order_id} ${amount} € par ${claims.sub}`);
    return { status: 'rembourse', order_id: order_id.toUpperCase(), amount, total_refunded: o.refunded };
  });

tool('create_ticket', 'Ouvre un ticket support. priority : basse, normale ou haute.',
  { subject: z.string(), description: z.string(), priority: z.string().default('normale') },
  ({ subject, description, priority }, claims) => ({ status: 'cree', ...newTicket(subject, description, priority, claims.sub) }));

tool('notify_team', "Poste un message dans un canal de l'équipe (ex. #support).",
  { channel: z.string(), message: z.string() }, ({ channel, message }, claims) => {
    DB.notifications.push({ channel, message, by: claims.sub });
    return { status: 'envoye', channel };
  });

/** Un vrai modèle ne connaît que le nom donné par l'utilisateur : on accepte l'identifiant
 *  (E01) ou le prénom, à condition qu'il désigne un seul employé. */
function findEmployee(ref) {
  const byId = DB.employees[ref.trim().toUpperCase()];
  if (byId) return byId;
  const words = new Set(normalize(ref).match(/[a-z0-9]+/g) ?? []);
  const matches = Object.values(DB.employees).filter((e) => words.has(normalize(e.name).match(/[a-z0-9]+/)[0]));
  return matches.length === 1 ? matches[0] : null;
}

tool('get_salary', "Donne le salaire annuel brut d'un employé (réservé aux RH). employee_id : son identifiant (E01) ou son prénom.",
  { employee_id: z.string() }, ({ employee_id }) => findEmployee(employee_id) ?? { error: 'employé introuvable' });

await server.connect(new StdioServerTransport());
