"""Couche 8 – Observabilité : traces, logs, coûts.

Une trace par requête, avec une « span » par étape (garde-fou, cache, RAG,
appel LLM, outil). Chaque trace est écrite en JSONL dans traces/ : on peut la
relire, la filtrer, la charger dans un tableur. En production : OpenTelemetry
vers Langfuse, Grafana Tempo, Datadog…
"""
import json
import time
import uuid
from contextlib import contextmanager
from dataclasses import dataclass, field

from .config import PRICES, TRACES


@dataclass
class Span:
    name: str
    start: float
    end: float = 0.0
    attrs: dict = field(default_factory=dict)

    @property
    def ms(self) -> float:
        return (self.end - self.start) * 1000


class Trace:
    def __init__(self, user: str, question: str):
        self.id = uuid.uuid4().hex[:8]
        self.user = user
        self.question = question
        self.t0 = time.perf_counter()
        self.spans: list[Span] = []
        self.tokens_in = self.tokens_out = 0
        self.cost = 0.0

    @contextmanager
    def span(self, name: str, **attrs):
        s = Span(name, time.perf_counter(), attrs=dict(attrs))
        self.spans.append(s)
        try:
            yield s
        finally:
            s.end = time.perf_counter()

    def add_usage(self, model: str, tokens_in: int, tokens_out: int):
        p_in, p_out = PRICES.get(model, (0, 0))
        self.tokens_in += tokens_in
        self.tokens_out += tokens_out
        self.cost += tokens_in / 1e6 * p_in + tokens_out / 1e6 * p_out

    def save(self, answer: str, status: str):
        TRACES.mkdir(exist_ok=True)
        rec = {"trace_id": self.id, "user": self.user, "question": self.question, "status": status,
               "answer": answer, "total_ms": round((time.perf_counter() - self.t0) * 1000, 1),
               "tokens_in": self.tokens_in, "tokens_out": self.tokens_out, "cost_usd": round(self.cost, 6),
               "spans": [{"name": s.name, "ms": round(s.ms, 1), **s.attrs} for s in self.spans]}
        with open(TRACES / "traces.jsonl", "a", encoding="utf-8") as f:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
        return rec

    def render(self) -> str:
        """Affichage en cascade (waterfall) dans le terminal."""
        total = max((time.perf_counter() - self.t0) * 1000, 0.1)
        lines = [f"  trace {self.id} · {total:.0f} ms · {self.tokens_in}+{self.tokens_out} tokens · ${self.cost:.5f}"]
        for s in self.spans:
            offset = min(int((s.start - self.t0) * 1000 / total * 24), 23)
            width = max(1, min(int(s.ms / total * 24), 24 - offset))
            bar = (" " * offset + "█" * width).ljust(24)
            info = " ".join(f"{k}={v}" for k, v in s.attrs.items())
            lines.append(f"  {s.name[:24]:<24} {bar} {s.ms:7.1f} ms  {info[:80]}")
        return "\n".join(lines)
