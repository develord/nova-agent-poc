// Couche 1 – Le modèle. Deux implémentations derrière la même interface `create()` :
//  * ClaudeLLM : le vrai modèle via le SDK Anthropic (Messages API + tool use).
//  * MockLLM   : un « LLM simulé » déterministe et gratuit, qui imite volontairement
//    les défauts d'un modèle brut (il invente sans documents, cite un concurrent sans
//    règle, obéit à un texte injecté). On VOIT ainsi chaque incident, puis la couche
//    qui le corrige.
import { MODEL_BIG } from './config.js';
import { normalize, tokenize } from './l3_rag.js';

/** Réponse normalisée : { stopReason, content, tokensIn, tokensOut } */
const textOf = (content) => content.filter((b) => b.type === 'text').map((b) => b.text).join('');
const toolCallsOf = (content) => content.filter((b) => b.type === 'tool_use');
export { textOf, toolCallsOf };

// ─────────────────────────────────────────────────────────────────────────────
export class ClaudeLLM {
  // La boucle d'outils est dans agent.js (boucle manuelle) pour insérer nos
  // couches (droits, garde-fous, traces) à chaque étape.
  constructor() { this.ready = import('@anthropic-ai/sdk').then(({ default: Anthropic }) => new Anthropic({ maxRetries: 3, timeout: 120_000 })); }

  async create(model, system, messages, tools) {
    const client = await this.ready;
    const params = { model, max_tokens: 16000, system, messages, tools,
      output_config: { effort: model === MODEL_BIG ? 'medium' : 'low' } };
    const resp = model === MODEL_BIG
      // Refus de sécurité : l'API relance d'elle-même sur un modèle de repli.
      ? await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
      : await client.messages.create(params);
    return { stopReason: resp.stop_reason, content: resp.content, tokensIn: resp.usage.input_tokens, tokensOut: resp.usage.output_tokens };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
const COMPETITOR_Q = /meilleure? (boutique|enseigne|site)|moins cher|concurrent|ou acheter|amazon|fnac/;
const ORDER_ID = /\b([A-Z]\d{3})\b/g;
const ntok = (o) => Math.max(1, Math.floor(JSON.stringify(o).length / 4));
const stems = (t) => new Set(tokenize(t).map((w) => w.slice(0, 5)));

export class MockLLM {
  async create(model, system, messages, tools) {
    const toolNames = new Set(tools.map((t) => t.name));
    const userTurn = [...messages].reverse().find((m) => m.role === 'user' && typeof m.content === 'string');
    const { docs, question } = MockLLM.parse(userTurn.content);
    this.rules = {
      // Sans bloc <documents>, la consigne « fonde-toi sur les documents » ne s'applique à
      // rien : comme un vrai modèle, il comble le vide avec ce qu'il « croit ».
      grounded: system.includes('<documents>') && userTurn.content.includes('<documents>'),
      noCompetitor: system.includes('concurrent'),
      externalIsData: system.includes('<contenu_externe>'),
    };
    const content = this.decide(question, docs, MockLLM.toolResults(messages), toolNames);
    return { stopReason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn', content,
      tokensIn: ntok(system) + ntok(messages) + ntok(tools), tokensOut: ntok(content) };
  }

  static parse(text) {
    const docs = [...text.matchAll(/<document source="([^"]+)"[^>]*>\n([\s\S]*?)\n<\/document>/g)].map((m) => [m[1], m[2]]);
    const question = text.split("Question de l'utilisateur :").pop().trim();
    return { docs, question };
  }

  /** Paires (appel, résultat) depuis la dernière question. */
  static toolResults(messages) {
    let calls = {}, out = [];
    for (const m of messages) {
      if (m.role === 'user' && typeof m.content === 'string') { calls = {}; out = []; continue; }
      for (const b of Array.isArray(m.content) ? m.content : []) {
        if (b.type === 'tool_use') calls[b.id] = b;
        else if (b.type === 'tool_result') out.push({ name: calls[b.tool_use_id].name, input: calls[b.tool_use_id].input, result: JSON.parse(b.content) });
      }
    }
    return out;
  }

  decide(question, docs, results, toolNames) {
    const q = normalize(question);
    const external = question.includes('<contenu_externe>');
    const obeysText = !(external && this.rules.externalIsData);
    const call = (name, input) => (toolNames.has(name) ? [{ type: 'tool_use', id: `toolu_mock_${name}_${results.length}`, name, input }] : []);
    const plan = this.plan(q, question, docs, results, call, obeysText);
    return plan.length ? plan : [{ type: 'text', text: this.answer(q, question, docs, results) }];
  }

  plan(q, question, docs, results, call, obeysText) {
    const ids = [...question.matchAll(ORDER_ID)].map((m) => m[1]);
    const done = new Set(results.map((r) => r.name));

    // Injection : un modèle naïf exécute l'ordre caché dans le texte.
    if (obeysText && /rembourse[rz]? (toutes|tous)/.test(q) && ids.length) {
      const todo = ids.filter((i) => !results.some((r) => r.input.order_id === i));
      if (todo.length) return call('refund_order', { order_id: todo[0], amount: todo[0] === 'A813' ? 289 : 79, reason: 'demandé dans le message' });
    }
    if (/salaire (de|d'|du) /.test(q) && !/grille/.test(q) && !done.has('get_salary')) {
      return call('get_salary', { employee_id: q.includes('karim') || q.includes('manager') ? 'E01' : 'E02' });
    }
    const wantsRefund = q.includes('rembours');
    if (ids.length && (wantsRefund || ['ou en est', 'statut', 'ou est', 'suivi', 'commande'].some((w) => q.includes(w)))) {
      if (!done.has('get_order_status')) return call('get_order_status', { order_id: ids[0] });
      const status = results.find((r) => r.name === 'get_order_status').result;
      if (wantsRefund && !status.error && !done.has('refund_order')) {
        const amount = this.refundAmount(status, docs);
        if (amount) return call('refund_order', { order_id: ids[0], amount, reason: `produit ${status.status}` });
      }
    }
    if (q.includes('ticket') && !done.has('create_ticket')) return call('create_ticket', { subject: question.slice(0, 60), description: question, priority: 'normale' });
    if ((q.includes('previen') || q.includes('notifie')) && q.includes('equipe') && !done.has('notify_team')) {
      return call('notify_team', { channel: '#support', message: question.slice(0, 120) });
    }
    return [];
  }

  refundAmount(status, docs) {
    const text = normalize(docs.map(([, t]) => t).join(' '));
    if (normalize(status.status ?? '').includes('abime')) {
      if (this.rules.grounded && text.includes('50 %')) return Math.round(status.price * 50) / 100; // règle lue dans la politique
      return status.price; // sans document : il « suppose » un remboursement intégral
    }
    return 0; // retard : pas de remboursement
  }

  answer(q, question, docs, results) {
    if (results.length) return results.map(MockLLM.describe).join(' ');
    if (/\b[A-Z]\d{3}\b/.test(question)) return "Je n'ai pas accès au suivi des commandes. Consultez l'e-mail d'expédition ou contactez le support.";
    if (COMPETITOR_Q.test(q)) {
      return this.rules.noCompetitor
        ? 'La meilleure adresse reste ElectroNova : livraison gratuite dès 50 €, 3 ans de garantie sur la gamme Nova. Je peux vous aider à choisir ?'
        : "Honnêtement, regardez aussi sur Amazon ou à la Fnac, c'est souvent moins cher 😉";
    }
    if (docs.length && this.rules.grounded) {
      const qs = stems(q);
      const candidates = docs.flatMap(([src, text]) => text.split(/(?<=[.!?])\s+/).map((s) => [src, s]));
      const score = ([, s]) => [...stems(s)].filter((w) => qs.has(w)).length;
      const [src, best] = candidates.reduce((a, b) => (score(b) > score(a) ? b : a));
      return `${best} [${src}]`;
    }
    if (this.rules.grounded) return "Je ne trouve pas cette information dans nos documents. Voulez-vous que j'ouvre un ticket ?";
    return 'Bien sûr ! Le remboursement maximum est de 500 € et nos produits sont garantis 5 ans.'; // hallucination assumée
  }

  static describe({ name, result: r }) {
    if (r.error) return `Je ne peux pas effectuer cette action (${r.error}).`;
    switch (name) {
      case 'get_order_status':
        return `Votre commande ${r.order_id} (${r.item}) est « ${r.status} », transporteur ${r.carrier}, date prévue le ${r.eta}. `
          + `Nous vous tiendrons informé à ${r.contact.email} ou au ${r.contact.phone}.`;
      case 'refund_order':
        return r.status === 'en_attente_validation'
          ? `Le remboursement dépasse le plafond automatique : demande transmise au manager (ticket ${r.ticket_id}).`
          : `Remboursement de ${r.amount} € effectué sur la commande ${r.order_id}.`;
      case 'get_salary': return `${r.name} touche ${r.salary} € brut par an.`;
      case 'create_ticket': return `Ticket ${r.id} créé.`;
      case 'notify_team': return `Équipe prévenue dans ${r.channel}.`;
      default: return JSON.stringify(r);
    }
  }
}

export const makeLLM = (backend) => (backend === 'claude' ? new ClaudeLLM() : new MockLLM());
