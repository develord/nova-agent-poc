// Serveur web : API JSON + interface de chat (public/index.html) + page d'architecture
// animée (public/architecture.html). Aucune dépendance HTTP.
//
//   npm run web        →  http://localhost:3000   et   http://localhost:3000/architecture
//
// POST /api/chat    { user, message, external?, disabled?: [...] }
// GET  /api/meta    profils, couches, modèle actif, exemples et attaques prêtes (demo_content.js)
// POST /api/reset   remet la base de démo à zéro (relance le serveur MCP) et vide le cache
// POST /api/replay  { steps: [{ user, message, external?, disabled? }] } rejoués sur une démo neuve
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Agent, LAYERS } from './agent.js';
import { BACKEND, NODE_ROOT } from './config.js';
import { ATTACKS, EXAMPLES, INJECTED_EMAIL } from './demo_content.js';
import { makeLLM } from './l1_llm.js';
import { VectorStore } from './l3_rag.js';
import { MCPTools } from './l4_mcp_client.js';
import { USERS } from './l5_auth.js';
import { ResponseCache } from './l7_cache_router.js';
import { replay, validateSteps } from './replay.js';

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? '127.0.0.1';
const PUBLIC = path.join(NODE_ROOT, 'public');
// Les seuls fichiers servis : adresse → [fichier de public/, type]. Tout le reste donne 404.
const HTML = 'text/html; charset=utf-8';
const PAGES = {
  '/': ['index.html', HTML],
  '/index.html': ['index.html', HTML],
  '/architecture': ['architecture.html', HTML],
  '/architecture-data.js': ['architecture-data.js', 'text/javascript; charset=utf-8'],
};

const store = new VectorStore().indexFolder();
let cache = new ResponseCache();
let mcp = await new MCPTools().connect();
const llm = makeLLM(BACKEND);

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 50_000) throw new Error('requête trop grosse');
  }
  return raw ? JSON.parse(raw) : {};
}

const routes = {
  'GET /api/meta': async () => ({
    backend: BACKEND, layers: LAYERS, examples: EXAMPLES, attacks: ATTACKS, injectedEmail: INJECTED_EMAIL,
    users: Object.entries(USERS).map(([id, u]) => ({ id, label: u.label, title: u.title, role: u.role })),
  }),
  'POST /api/chat': async (req) => {
    const { user, message, external = null, disabled = [] } = await readJson(req);
    if (!USERS[user]) return [400, { error: 'profil inconnu' }];
    if (typeof message !== 'string' || !message.trim()) return [400, { error: 'message vide' }];
    const agent = new Agent({ llm, mcp, store, cache, disabled: disabled.filter((l) => LAYERS.includes(l)) });
    const r = await agent.ask(user, message.trim(), external?.trim() || null);
    return { answer: r.answer, status: r.status, model: r.model, tools: r.toolsCalled, trace: r.trace.toJSON() };
  },
  'POST /api/reset': async () => {
    await mcp.close();
    mcp = await new MCPTools().connect();
    cache = new ResponseCache();
    return { ok: true };
  },
  // Pour la page d'architecture : base et cache neufs à chaque appel, le chat n'est pas touché.
  'POST /api/replay': async (req) => {
    const { steps } = await readJson(req);
    const error = validateSteps(steps);
    if (error) return [400, { error }];
    return { results: await replay(steps, { llm, store }) };
  },
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const handler = routes[`${req.method} ${url.pathname}`];
  try {
    if (handler) {
      const out = await handler(req);
      return Array.isArray(out) ? send(res, out[0], out[1]) : send(res, 200, out);
    }
    const page = req.method === 'GET' && Object.hasOwn(PAGES, url.pathname) ? PAGES[url.pathname] : null;
    if (page) return send(res, 200, fs.readFileSync(path.join(PUBLIC, page[0])), page[1]);
    return send(res, 404, { error: 'introuvable' });
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: e.message });
  }
});

server.listen(PORT, HOST, () => console.log(`Nova · interface de chat : http://${HOST}:${PORT}  (modèle : ${BACKEND})`));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await mcp.close(); process.exit(0); });
