// Vérifie la connexion à Claude avant la démo ou les evals :  npm run check
import Anthropic from '@anthropic-ai/sdk';
import { MODEL_BIG, MODEL_SMALL } from './config.js';
import { ClaudeLLM, textOf } from './l1_llm.js';

if (!process.env.ANTHROPIC_API_KEY) {
  console.log("ANTHROPIC_API_KEY absente : ajoute-la dans les variables d'environnement, puis relance.");
  process.exit(1);
}
const llm = new ClaudeLLM();
const ping = { name: 'ping', description: 'Répond pong.', input_schema: { type: 'object', properties: {}, required: [] } };
let ok = true;
for (const model of [MODEL_SMALL, MODEL_BIG]) {
  try {
    const r = await llm.create(model, 'Réponds en un mot.', [{ role: 'user', content: 'Dis bonjour.' }], [ping]);
    console.log(`  ✓ ${model.padEnd(18)} stop=${r.stopReason.padEnd(9)} tokens=${r.tokensIn}+${r.tokensOut}  « ${textOf(r.content).trim().slice(0, 40)} »`);
  } catch (e) {
    ok = false;
    if (e instanceof Anthropic.AuthenticationError) console.log(`  ✗ ${model}: clé refusée (401).`);
    else if (e instanceof Anthropic.PermissionDeniedError) console.log(`  ✗ ${model}: accès refusé (403) : ${e.message}`);
    else if (e instanceof Anthropic.NotFoundError) console.log(`  ✗ ${model}: modèle introuvable pour ce compte (404).`);
    else if (e instanceof Anthropic.RateLimitError) console.log(`  ✗ ${model}: limite de débit ou crédit épuisé (429).`);
    else if (e instanceof Anthropic.APIConnectionError) console.log(`  ✗ ${model}: réseau inaccessible : ${e.message}`);
    else throw e;
  }
}
process.exit(ok ? 0 : 1);
