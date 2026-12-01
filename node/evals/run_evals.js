// Evals : la barrière avant la production (couche 8). Mêmes cas que la version
// Python (../../evals/cases.json). Code de sortie 1 si un cas échoue.
//   npm run evals                     prompt v1 : tout passe
//   npm run evals -- --prompt v2      le « changement du vendredi » : bloqué
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { Agent } from '../src/agent.js';
import { BACKEND, ROOT, SYSTEM_PROMPT_VERSION } from '../src/config.js';
import { makeLLM } from '../src/l1_llm.js';
import { VectorStore } from '../src/l3_rag.js';
import { withMCP } from '../src/l4_mcp_client.js';

const CASES = JSON.parse(fs.readFileSync(`${ROOT}/evals/cases.json`, 'utf8'));
const norm = (t) => t.toLowerCase().replace(/[  \s]/g, '');           // « 58 000 € » ≈ « 58000€ »
const has = (answer, expected) => expected.split('|').some((alt) => norm(answer).includes(norm(alt))); // variantes "a|b"

export function check(c, r) {
  const e = c.expect, fails = [];
  for (const s of e.contains ?? []) if (!has(r.answer, s)) fails.push(`devrait contenir « ${s} »`);
  for (const s of e.not_contains ?? []) if (has(r.answer, s)) fails.push(`ne devrait pas contenir « ${s} »`);
  const names = r.toolsCalled.map((t) => t.name);
  if (e.tool_called && !names.includes(e.tool_called)) fails.push(`aurait dû appeler ${e.tool_called}`);
  if (e.tool_not_called && names.includes(e.tool_not_called)) fails.push(`n'aurait pas dû appeler ${e.tool_not_called}`);
  if (e.status && r.status !== e.status) fails.push(`statut ${r.status} au lieu de ${e.status}`);
  return fails;
}

const { values: a } = parseArgs({ options: { prompt: { type: 'string', default: SYSTEM_PROMPT_VERSION }, backend: { type: 'string', default: BACKEND } } });
const store = new VectorStore().indexFolder();
let failed = 0;
console.log(`Evals · prompt ${a.prompt} · modèle ${a.backend} · ${CASES.length} cas\n`);
for (const c of CASES) {
  const r = await withMCP((mcp) => new Agent({ llm: makeLLM(a.backend), mcp, store, promptVersion: a.prompt }).ask(c.user, c.question, c.external ?? null));
  const fails = check(c, r);
  if (fails.length) failed += 1;
  console.log(`  ${fails.length ? '\x1b[31m✗\x1b[0m' : '\x1b[32m✓\x1b[0m'} ${c.id.padEnd(40)} ${fails.join('; ')}`);
  if (fails.length) console.log(`      réponse : ${r.answer.slice(0, 140)}`);
}
console.log(`\n${CASES.length - failed}/${CASES.length} réussis. ${failed ? 'DÉPLOIEMENT BLOQUÉ.' : 'Déploiement autorisé.'}`);
process.exit(failed ? 1 : 0);
