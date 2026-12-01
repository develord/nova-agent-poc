// Couche 8 – Observabilité : une trace par requête, une « span » par étape,
// écrite en JSONL dans traces/. En production : OpenTelemetry vers Langfuse, Tempo…
import crypto from 'node:crypto';
import fs from 'node:fs';
import { PRICES, TRACES } from './config.js';

export class Trace {
  constructor(user, question) {
    this.id = crypto.randomBytes(4).toString('hex');
    this.user = user;
    this.question = question;
    this.t0 = performance.now();
    this.spans = [];
    this.tokensIn = 0;
    this.tokensOut = 0;
    this.cost = 0;
  }

  /** Mesure une étape : await trace.span('rag', async (attrs) => { ... }) */
  async span(name, fn, attrs = {}) {
    const s = { name, start: performance.now(), end: 0, attrs };
    this.spans.push(s);
    try { return await fn(s.attrs); } finally { s.end = performance.now(); }
  }

  addUsage(model, tokensIn, tokensOut) {
    const [pIn, pOut] = PRICES[model] ?? [0, 0];
    this.tokensIn += tokensIn;
    this.tokensOut += tokensOut;
    this.cost += (tokensIn / 1e6) * pIn + (tokensOut / 1e6) * pOut;
  }

  toJSON() {
    return {
      trace_id: this.id, user: this.user, question: this.question,
      total_ms: +(performance.now() - this.t0).toFixed(1),
      tokens_in: this.tokensIn, tokens_out: this.tokensOut, cost_usd: +this.cost.toFixed(6),
      spans: this.spans.map((s) => ({ name: s.name, start_ms: +(s.start - this.t0).toFixed(2),
        ms: +(s.end - s.start).toFixed(2), ...s.attrs })),
    };
  }

  save(answer, status) {
    const rec = { ...this.toJSON(), status, answer };
    fs.mkdirSync(TRACES, { recursive: true });
    fs.appendFileSync(`${TRACES}/traces.jsonl`, `${JSON.stringify(rec)}\n`);
    return rec;
  }

  /** Cascade (waterfall) lisible dans le terminal. */
  render() {
    const total = Math.max(performance.now() - this.t0, 0.1);
    const lines = [`  trace ${this.id} · ${total.toFixed(0)} ms · ${this.tokensIn}+${this.tokensOut} tokens · $${this.cost.toFixed(5)}`];
    for (const s of this.spans) {
      const offset = Math.min(Math.floor(((s.start - this.t0) / total) * 24), 23);
      const width = Math.max(1, Math.min(Math.floor(((s.end - s.start) / total) * 24), 24 - offset));
      const bar = (' '.repeat(offset) + '█'.repeat(width)).padEnd(24);
      const info = Object.entries(s.attrs).map(([k, v]) => `${k}=${v}`).join(' ');
      lines.push(`  ${s.name.slice(0, 24).padEnd(24)} ${bar} ${(s.end - s.start).toFixed(1).padStart(7)} ms  ${info.slice(0, 80)}`);
    }
    return lines.join('\n');
  }
}
