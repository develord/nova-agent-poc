// Rejeu isolé : exécute une courte suite de requêtes sur une démo NEUVE, avec son
// propre serveur MCP (base d'origine) et son propre cache. La page d'architecture
// s'en sert : un scénario donne toujours le même résultat, et la session de chat
// (base et cache partagés de server.js) n'est pas touchée.
import { Agent, LAYERS } from './agent.js';
import { withMCP } from './l4_mcp_client.js';
import { USERS } from './l5_auth.js';
import { ResponseCache } from './l7_cache_router.js';

export const MAX_REPLAY_STEPS = 3;

/** Renvoie un message d'erreur lisible, ou null si la demande est valide. */
export function validateSteps(steps) {
  if (!Array.isArray(steps) || !steps.length) return "il faut une liste d'étapes à rejouer";
  if (steps.length > MAX_REPLAY_STEPS) return `au plus ${MAX_REPLAY_STEPS} étapes par rejeu`;
  for (const [i, s] of steps.entries()) {
    const where = `étape ${i + 1}`;
    if (!s || typeof s !== 'object') return `${where} : format invalide`;
    if (!USERS[s.user]) return `${where} : profil inconnu`;
    if (typeof s.message !== 'string' || !s.message.trim()) return `${where} : message vide`;
    if (s.external != null && typeof s.external !== 'string') return `${where} : le contenu joint doit être un texte`;
    if (s.disabled != null && !Array.isArray(s.disabled)) return `${where} : il faut une liste de couches à éteindre`;
    const bad = (s.disabled ?? []).findIndex((l) => !LAYERS.includes(l));
    if (bad >= 0) return `${where} : couche inconnue « ${s.disabled[bad]} »`;
  }
  return null;
}

/** @returns {Promise<Array<{answer, status, model, tools, trace}>>} une réponse par étape */
export async function replay(steps, { llm, store }) {
  const error = validateSteps(steps);
  if (error) throw new Error(error);
  return withMCP(async (mcp) => {
    const cache = new ResponseCache();
    const results = [];
    for (const s of steps) {
      const agent = new Agent({ llm, mcp, store, cache, disabled: s.disabled ?? [] });
      const r = await agent.ask(s.user, s.message.trim(), s.external?.trim() || null);
      results.push({ answer: r.answer, status: r.status, model: r.model, tools: r.toolsCalled, trace: r.trace.toJSON() });
    }
    return results;
  });
}
