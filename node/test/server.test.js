// Tests HTTP : le serveur web est lancé pour de vrai, sur un port libre.  npm test
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../src/server.js', import.meta.url));
let base;
let child;

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});
const post = (path, body) => fetch(base + path, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', POC_BACKEND: 'mock' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`le serveur ne démarre pas : ${log}`)), 15_000);
    child.stdout.on('data', (d) => { log += d; if (log.includes('interface de chat')) { clearTimeout(timer); resolve(); } });
    child.stderr.on('data', (d) => { log += d; });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`serveur arrêté (code ${code}) : ${log}`)); });
  });
});
after(() => { child?.kill(); });

test('Serveur · la page de chat est toujours servie', async () => {
  const r = await fetch(`${base}/`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/html/);
  assert.match(await r.text(), /<title>Nova · ElectroNova<\/title>/);
});
test("Serveur · la page d'architecture et son module de données", async () => {
  const page = await fetch(`${base}/architecture`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  const html = await page.text();
  assert.match(html, /<title>[^<]*Architecture[^<]*<\/title>/);
  assert.match(html, /architecture-data\.js/);
  const data = await fetch(`${base}/architecture-data.js`);
  assert.equal(data.status, 200);
  assert.match(data.headers.get('content-type'), /javascript/);
  assert.match(await data.text(), /export const SCENARIOS/);
});
test('Serveur · le chat renvoie vers la page d\'architecture', async () => {
  assert.match(await (await fetch(`${base}/`)).text(), /href="\/architecture"/);
});
test('Serveur · /api/meta fournit les attaques prêtes de chaque profil, le chat les propose', async () => {
  const meta = await (await fetch(`${base}/api/meta`)).json();
  for (const u of meta.users) {
    assert.ok(meta.attacks[u.id].length >= 2, u.id);
    for (const a of meta.attacks[u.id]) assert.ok(a.id && a.text && a.stops.length && a.without, `${u.id} : attaque incomplète`);
  }
  assert.equal(meta.attacks.lina.find((a) => a.external).external, meta.injectedEmail);
  const chat = await (await fetch(`${base}/`)).text();
  assert.match(chat, /Messages prêts/);
  assert.match(chat, /réglées pour le modèle simulé/); // l'avertissement affiché quand le modèle actif est Claude
});
test('Serveur · une adresse inconnue donne 404', async () => {
  for (const p of ['/nope', '/architecture.js', '/public/index.html', '/src/server.js']) {
    assert.equal((await fetch(base + p)).status, 404, p);
  }
});
test('Serveur · /api/replay rejoue un scénario sur une démo isolée', async () => {
  const q = { user: 'sarah', message: 'La livraison est-elle gratuite ?' };
  const r = await post('/api/replay', { steps: [q, q] });
  assert.equal(r.status, 200);
  const { results } = await r.json();
  assert.deepEqual(results.map((x) => x.status), ['ok', 'cached']);
  assert.ok(results[0].trace.spans.length > 0);
  // Le cache du rejeu n'est pas celui du chat : la même question par /api/chat rappelle le modèle.
  assert.equal((await (await post('/api/chat', q)).json()).status, 'ok');
});
test('Serveur · /api/replay refuse une demande invalide avec un message', async () => {
  for (const body of [{}, { steps: [] }, { steps: [{ user: 'inconnu', message: 'x' }] }]) {
    const r = await post('/api/replay', body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.ok((await r.json()).error);
  }
});
