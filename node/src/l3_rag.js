// Couche 3 – RAG : split → embed → store → retrieve.
// « Embedding » TF-IDF en JavaScript pur pour rester hors ligne. Avec un vrai
// modèle d'embeddings et une vraie base vectorielle, seule `embed` change.
import fs from 'node:fs';
import path from 'node:path';
import { CHUNK_OVERLAP, CHUNK_WORDS, DOCS, MIN_SCORE, TOP_K } from './config.js';

const STOPWORDS = new Set(`le la les un une des de du d l et ou a à au aux en dans par pour sur avec
sans ce cet cette ces son sa ses leur leurs est sont être été il elle ils elles on nous vous
je tu me te se qui que quoi dont où ne pas plus mon ma mes ton ta tes votre vos notre nos y
si mais donc car comme tout tous toute toutes fait faire peut peux puis est-ce combien quel
quelle quels quelles`.split(/\s+/));

export const normalize = (text) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

export function tokenize(text) {
  const words = normalize(text).match(/[a-z0-9]+/g) ?? [];
  // mini-racinisation : « remboursements » ≈ « remboursement »
  return words.filter((w) => !STOPWORDS.has(w)).map((w) => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w));
}

const counter = (arr) => arr.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map());

export function parseDoc(file) {
  // Fins de ligne Windows (CRLF) ramenées à LF : sinon split() ne voit plus les paragraphes.
  const raw = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const meta = {};
  let body = raw;
  if (raw.startsWith('---')) {
    const [, head, ...rest] = raw.split('---');
    body = rest.join('---');
    for (const line of head.trim().split('\n')) {
      const i = line.indexOf(':');
      meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
  }
  return { meta, body: body.trim() };
}

/** 1. SPLIT – par paragraphe, puis fenêtres de `size` mots avec chevauchement. */
export function split(text, size = CHUNK_WORDS, overlap = CHUNK_OVERLAP) {
  const out = [];
  for (const para of text.split('\n\n').filter((p) => p.trim())) {
    const words = para.split(/\s+/).filter(Boolean);
    for (let start = 0; ; start += size - overlap) {
      out.push(words.slice(start, start + size).join(' '));
      if (start + size >= words.length) break;
    }
  }
  return out;
}

/** 3. STORE – base vectorielle en mémoire ; les droits d'accès sont dans les métadonnées. */
export class VectorStore {
  chunks = [];
  idf = new Map();

  /** 2. EMBED */
  embed(text) {
    const vec = new Map();
    for (const [t, c] of counter(tokenize(text))) vec.set(t, (1 + Math.log(c)) * (this.idf.get(t) ?? 0));
    const norm = Math.sqrt([...vec.values()].reduce((s, v) => s + v * v, 0)) || 1;
    for (const [t, v] of vec) vec.set(t, v / norm);
    return vec;
  }

  indexFolder(folder = DOCS) {
    for (const f of fs.readdirSync(folder).filter((x) => x.endsWith('.md')).sort()) {
      const { meta, body } = parseDoc(path.join(folder, f));
      const roles = new Set((meta.roles ?? 'public').split(',').map((r) => r.trim()));
      const docId = f.replace(/\.md$/, '');
      for (const text of split(body)) this.chunks.push({ docId, title: meta.title ?? docId, roles, text });
    }
    const n = this.chunks.length;
    const df = counter(this.chunks.flatMap((c) => [...new Set(tokenize(`${c.text} ${c.title}`))]));
    for (const [t, d] of df) this.idf.set(t, Math.log((1 + n) / (1 + d)) + 1);
    for (const c of this.chunks) c.vector = this.embed(`${c.title} ${c.text}`);
    return this;
  }

  /** 4. RETRIEVE – filtrage par droits AVANT le classement : un document interdit
   *  ne peut jamais atteindre le contexte du modèle. `allowed = null` : aucun filtre. */
  search(query, allowed, k = TOP_K) {
    const q = this.embed(query);
    const scored = [];
    for (const c of this.chunks) {
      if (allowed && ![...c.roles].some((r) => allowed.has(r))) continue;
      let score = 0;
      for (const [t, w] of q) score += w * (c.vector.get(t) ?? 0);
      if (score >= MIN_SCORE) scored.push({ score, chunk: c });
    }
    return scored.sort((a, b) => b.score - a.score).slice(0, k);
  }
}

export function formatContext(hits) {
  if (!hits.length) return '<documents>\n(aucun document pertinent trouvé)\n</documents>';
  const parts = hits.map(({ chunk: c }) => `<document source="${c.docId}" titre="${c.title}">\n${c.text}\n</document>`);
  return `<documents>\n${parts.join('\n')}\n</documents>`;
}
