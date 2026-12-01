// Couche 7 – Cache et routeur de modèles : maîtriser la facture.
// La clé de cache inclut l'UTILISATEUR quand la réponse dépend de données
// personnelles : sinon le cache devient une fuite (la réponse d'Amine servie à Sarah).
import crypto from 'node:crypto';
import { CACHE_TTL_MS, MODEL_BIG, MODEL_SMALL } from './config.js';
import { normalize } from './l3_rag.js';

const PERSONAL = /\b(ma|mon|mes|commande|colis|rembours|[a-z]\d{3})\b/;

/** Empreinte courte d'un texte. Sert à mettre le contenu du prompt système dans la clé de
 *  cache : un prompt modifié sans changer de numéro de version ne sert plus d'anciennes réponses. */
export const fingerprint = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);

export class ResponseCache {
  store = new Map();
  hits = 0;
  misses = 0;
  constructor(ttlMs = CACHE_TTL_MS) { this.ttlMs = ttlMs; }

  /** `config` = empreinte de ce qui produit la réponse (contenu du prompt, couches actives).
   *  Sans elle, changer le prompt continuerait de servir les anciennes réponses. */
  key(question, role, user, config = '') {
    const q = normalize(question).split(/\s+/).filter(Boolean).join(' ').replace(/^[ ?!.]+|[ ?!.]+$/g, '');
    const scope = PERSONAL.test(normalize(question)) ? user : role;
    return `${config}::${scope}::${q}`;
  }

  get(key) {
    const item = this.store.get(key);
    if (item && Date.now() - item.at < this.ttlMs) { this.hits += 1; return item.answer; }
    this.misses += 1;
    return null;
  }

  put(key, answer) { this.store.set(key, { at: Date.now(), answer }); }
  invalidateAll() { this.store.clear(); } // quand les documents ou le prompt changent
}

const HARD_SIGNALS = ['pourquoi', 'compare', 'explique', 'analyse', 'litige', 'plusieurs', 'et aussi',
  'abime', 'rembourse', 'conteste', 'avocat', 'email', 'e-mail', 'transfere'];

/** Renvoie { model, reason } : petit modèle pour le facile, grand pour le difficile. */
export function route(question) {
  const q = normalize(question);
  const score = HARD_SIGNALS.filter((s) => q.includes(s)).length
    + (q.split(/\s+/).length > 35 ? 1 : 0) + Math.floor((q.match(/\?/g) ?? []).length / 2);
  return score >= 1 ? { model: MODEL_BIG, reason: `difficile (score ${score})` } : { model: MODEL_SMALL, reason: 'simple' };
}
