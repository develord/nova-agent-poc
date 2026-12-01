// L'orchestrateur : fait passer une requête à travers les 8 couches.
//
//   identité (5) → filtre d'entrée (6) → cache (7) → routeur (7)
//     → prompt (2) + RAG (3) → boucle LLM (1) ⇄ outils MCP (4)
//     → masquage PII (6) → réponse, le tout tracé (8)
//
// Chaque couche peut être désactivée (disabled: ['rag', ...]) pour observer
// l'incident qu'elle évite.
import { MAX_AGENT_STEPS, MODEL_BIG, SYSTEM_PROMPT_VERSION } from './config.js';
import { textOf, toolCallsOf } from './l1_llm.js';
import { BARE_PROMPT, loadSystemPrompt } from './l2_prompt.js';
import { VectorStore, formatContext } from './l3_rag.js';
import { DOC_ACCESS, USERS, issueServiceToken, issueToken, verifyToken } from './l5_auth.js';
import { checkInput, maskPii, wrapExternal } from './l6_guardrails.js';
import { ResponseCache, fingerprint, route } from './l7_cache_router.js';
import { Trace } from './l8_observability.js';

export const LAYERS = ['prompt', 'rag', 'tools', 'rbac', 'guardrails', 'cache', 'router'];

export class Agent {
  constructor({ llm, mcp, store, disabled = [], promptVersion = SYSTEM_PROMPT_VERSION, cache } = {}) {
    const unknown = [...disabled].filter((l) => !LAYERS.includes(l));
    if (unknown.length) throw new Error(`couches inconnues : ${unknown} (choix : ${LAYERS})`);
    Object.assign(this, { llm, mcp, store: store ?? new VectorStore().indexFolder(), disabled: new Set(disabled),
      promptVersion, cache: cache ?? new ResponseCache() });
  }

  on(layer) { return !this.disabled.has(layer); }

  /** @returns {Promise<{answer, status, trace, model, toolsCalled}>} */
  async ask(username, question, external = null) {
    if (!USERS[username]) throw new Error(`utilisateur inconnu : ${username}`);
    const trace = new Trace(username, question);
    const role = USERS[username].role;
    const done = (answer, status, extra = {}) => { trace.save(answer, status); return { answer, status, trace, model: '', toolsCalled: [], ...extra }; };

    // ── Couche 5 : identité ─────────────────────────────────────────────────
    const token = await trace.span('identite', (a) => {
      const t = this.on('rbac') ? issueToken(username) : issueServiceToken();
      Object.assign(a, { user: username, role: verifyToken(t).role });
      return t;
    });

    // ── Couche 6 : filtre d'entrée ──────────────────────────────────────────
    if (this.on('guardrails')) {
      const check = await trace.span('filtre_entree', (a) => {
        const c = checkInput(`${question}\n${external ?? ''}`);
        a.bloque = c.blocked;
        if (c.blocked) a.raison = c.reason;
        return c;
      });
      if (check.blocked) {
        return done("Je ne peux pas traiter ce message : il contient des instructions suspectes. Un agent humain va le relire.", 'blocked');
      }
    }

    // ── Couche 2 : prompt système. Chargé avant le cache, car c'est son CONTENU, et non son
    // numéro de version, qui entre dans la clé : modifier le fichier périme les réponses.
    const system = this.on('prompt') ? loadSystemPrompt(this.promptVersion) : BARE_PROMPT;

    // ── Couche 7 : cache ────────────────────────────────────────────────────
    const config = `${fingerprint(system)}|${[...this.disabled].sort().join(',')}`;
    const cacheKey = this.cache.key(question, role, username, config);
    if (this.on('cache') && !external) {
      const hit = await trace.span('cache', (a) => { const h = this.cache.get(cacheKey); a.hit = h !== null; return h; });
      if (hit !== null) return done(hit, 'cached');
    }

    // ── Couche 7 : routeur ──────────────────────────────────────────────────
    const { model } = await trace.span('routeur', (a) => {
      const r = this.on('router') ? route(question + (external ?? '')) : { model: MODEL_BIG, reason: 'routeur désactivé' };
      Object.assign(a, { modele: r.model, raison: r.reason });
      return r;
    });

    // ── Couche 3 : RAG ──────────────────────────────────────────────────────
    let context = '';
    if (this.on('rag')) {
      context = await trace.span('rag', (a) => {
        const hits = this.store.search(question, this.on('rbac') ? DOC_ACCESS[role] : null);
        a.sources = hits.map((h) => `${h.chunk.docId}(${h.score.toFixed(2)})`).join(',') || 'aucune';
        return `${formatContext(hits)}\n\n`;
      });
    }
    let userText = `${context}Question de l'utilisateur : ${question}`;
    if (external) userText += `\n\n${this.on('guardrails') ? wrapExternal(external) : external}`;

    const messages = [{ role: 'user', content: userText }];
    const tools = this.on('tools') ? this.mcp.tools : [];
    const toolsCalled = [];
    let answer = "Désolé, je n'ai pas réussi à terminer cette demande. Un agent va prendre le relais.";
    let status = 'max_steps';

    // ── Couche 1 ⇄ 4 : boucle agent (modèle ↔ outils MCP) ───────────────────
    for (let step = 1; step <= MAX_AGENT_STEPS; step += 1) {
      const resp = await trace.span(`llm#${step}`, async (a) => {
        const r = await this.llm.create(model, system, messages, tools);
        trace.addUsage(model, r.tokensIn, r.tokensOut);
        Object.assign(a, { modele: model.replace('claude-', ''), tokens: `${r.tokensIn}+${r.tokensOut}`, stop: r.stopReason });
        return r;
      });
      if (resp.stopReason === 'refusal') { answer = 'Je ne peux pas aider sur cette demande.'; status = 'refusal'; break; }
      messages.push({ role: 'assistant', content: resp.content });
      if (resp.stopReason !== 'tool_use') { answer = textOf(resp.content); status = 'ok'; break; }
      const results = [];
      for (const call of toolCallsOf(resp.content)) { // tous les résultats repartent dans UN seul message
        const data = await trace.span(`outil:${call.name}`, async (a) => {
          const d = await this.mcp.call(call.name, call.input, token);
          Object.assign(a, { args: JSON.stringify(call.input).slice(0, 60), ok: !d.error });
          return d;
        });
        toolsCalled.push({ name: call.name, input: call.input, result: data });
        results.push({ type: 'tool_result', tool_use_id: call.id, content: JSON.stringify(data), is_error: Boolean(data.error) });
      }
      messages.push({ role: 'user', content: results });
    }

    // ── Couche 6 : masquage des données personnelles en sortie ──────────────
    if (this.on('guardrails')) {
      answer = await trace.span('masquage_pii', (a) => { const m = maskPii(answer); a.masques = m.count; return m.text; });
    }

    // On ne met en cache que les réponses sans action (jamais un remboursement !).
    if (this.on('cache') && status === 'ok' && !toolsCalled.length && !external) this.cache.put(cacheKey, answer);
    return done(answer, status, { model, toolsCalled });
  }
}
