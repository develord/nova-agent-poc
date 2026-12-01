// Couche 5 – Identité et contrôle d'accès (RBAC).
// L'agent n'a AUCUN droit propre : il transporte le jeton signé de l'utilisateur
// jusqu'aux outils, et c'est l'outil (côté serveur) qui décide.
// En production : un fournisseur OAuth/OIDC émet un JWT. Ici, un jeton HMAC minimal.
import crypto from 'node:crypto';
import { TOKEN_SECRET } from './config.js';

export const USERS = {
  amine: { role: 'customer', customerId: 'C001', label: 'Amine', title: 'Client' },
  sarah: { role: 'customer', customerId: 'C002', label: 'Sarah', title: 'Cliente' },
  lina: { role: 'agent', label: 'Lina', title: 'Agente support (nouvelle recrue)' },
  karim: { role: 'manager', label: 'Karim', title: 'Manager support' },
  nadia: { role: 'hr', label: 'Nadia', title: 'Ressources humaines' },
};

export const PERMISSIONS = {
  get_order_status: new Set(['customer', 'agent', 'manager']),
  refund_order: new Set(['customer', 'agent', 'manager']),
  create_ticket: new Set(['customer', 'agent', 'manager', 'hr']),
  notify_team: new Set(['agent', 'manager']),
  get_salary: new Set(['hr']),
};

export const DOC_ACCESS = {
  customer: new Set(['public']),
  agent: new Set(['public', 'agent']),
  manager: new Set(['public', 'agent', 'manager']),
  hr: new Set(['public', 'hr']),
  service: new Set(['public', 'agent', 'manager', 'hr']),
};

const sign = (body) => crypto.createHmac('sha256', TOKEN_SECRET).update(body).digest('base64url');

function makeToken(claims) {
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${body}.${sign(body)}`;
}

export function issueToken(username, ttlSec = 3600) {
  const u = USERS[username];
  if (!u) throw new Error(`utilisateur inconnu : ${username}`);
  return makeToken({ sub: username, role: u.role, customer_id: u.customerId ?? null, exp: Date.now() / 1000 + ttlSec });
}

/** Jeton « super-compte » de l'agent. À NE PAS FAIRE : sert à montrer l'incident
 *  quand la couche 5 est désactivée (l'agent agit avec ses propres droits). */
export const issueServiceToken = () =>
  makeToken({ sub: 'nova-bot', role: 'service', customer_id: null, exp: Date.now() / 1000 + 3600 });

export function verifyToken(token) {
  const [body, sig] = String(token).split('.');
  if (!body || !sig) throw new Error('accès refusé : jeton mal formé');
  const expected = Buffer.from(sign(body));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) {
    throw new Error('accès refusé : signature invalide');
  }
  const claims = JSON.parse(Buffer.from(body, 'base64url').toString());
  if (claims.exp < Date.now() / 1000) throw new Error('accès refusé : jeton expiré');
  return claims;
}

export const canCall = (role, tool) => role === 'service' || (PERMISSIONS[tool]?.has(role) ?? false);
