// Discuter avec Nova dans le terminal.
//   npm run chat -- --user amine
//   npm run chat -- --user lina --off rbac --trace
import readline from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { Agent, LAYERS } from './agent.js';
import { BACKEND } from './config.js';
import { makeLLM } from './l1_llm.js';
import { withMCP } from './l4_mcp_client.js';
import { USERS } from './l5_auth.js';

const { values: a } = parseArgs({ options: {
  user: { type: 'string', default: 'amine' }, off: { type: 'string', default: '' },
  prompt: { type: 'string' }, backend: { type: 'string', default: BACKEND }, trace: { type: 'boolean', default: false } } });
if (!USERS[a.user]) throw new Error(`--user parmi : ${Object.keys(USERS)}`);
const off = a.off.split(',').filter(Boolean);
console.log(`Nova · ${USERS[a.user].label} (${USERS[a.user].title}) · modèle : ${a.backend} · couches désactivées : ${off.join(', ') || 'aucune'}`);
console.log(`Couches : ${LAYERS.join(', ')}\nTape ta question (« email: … » pour coller un e-mail reçu, « quit » pour sortir).\n`);

await withMCP(async (mcp) => {
  const agent = new Agent({ llm: makeLLM(a.backend), mcp, disabled: off, ...(a.prompt && { promptVersion: a.prompt }) });
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
  for await (const line of rl) {
    let q = line.trim();
    if (!q || q === 'quit' || q === 'exit') break;
    let external = null;
    if (q.toLowerCase().startsWith('email:')) { external = q.slice(6).trim(); q = "Voici un e-mail reçu d'un client, traite-le."; }
    const r = await agent.ask(a.user, q, external);
    console.log(`nova › ${r.answer}  [${r.status}]\n`);
    if (a.trace) console.log(`${r.trace.render()}\n`);
  }
  rl.close();
});
