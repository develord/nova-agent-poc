"""Couche 3 – RAG : split → embed → store → retrieve.

Pour rester 100 % hors ligne, l'« embedding » est un vecteur TF-IDF calculé en
Python pur. Le principe est identique avec un vrai modèle d'embeddings (Voyage,
OpenAI, sentence-transformers…) et une vraie base vectorielle (pgvector, Qdrant…) :
seule la fonction `embed` change.
"""
import math
import re
import unicodedata
from collections import Counter
from dataclasses import dataclass, field

from .config import CHUNK_OVERLAP, CHUNK_WORDS, DOCS, MIN_SCORE, TOP_K

STOPWORDS = set("""le la les un une des de du d l et ou a à au aux en dans par pour sur avec
sans ce cet cette ces son sa ses leur leurs est sont être été il elle ils elles on nous vous
je tu me te se qui que quoi dont où ne pas plus mon ma mes ton ta tes votre vos notre nos y
si mais donc car comme tout tous toute toutes fait faire peut peux puis est-ce combien quel
quelle quels quelles""".split())


def normalize(text: str) -> str:
    text = unicodedata.normalize("NFD", text.lower())
    return "".join(c for c in text if unicodedata.category(c) != "Mn")


def tokenize(text: str) -> list[str]:
    words = re.findall(r"[a-z0-9]+", normalize(text))
    # mini-racinisation : on coupe les pluriels pour que « remboursements » ≈ « remboursement »
    return [w[:-1] if len(w) > 4 and w.endswith("s") else w for w in words if w not in STOPWORDS]


@dataclass
class Chunk:
    doc_id: str
    title: str
    roles: set[str]
    text: str
    vector: dict[str, float] = field(default_factory=dict)


def parse_doc(path) -> tuple[dict, str]:
    raw = path.read_text(encoding="utf-8")
    meta, body = {}, raw
    if raw.startswith("---"):
        _, head, body = raw.split("---", 2)
        for line in head.strip().splitlines():
            k, v = line.split(":", 1)
            meta[k.strip()] = v.strip()
    return meta, body.strip()


def split(text: str, size: int = CHUNK_WORDS, overlap: int = CHUNK_OVERLAP) -> list[str]:
    """1. SPLIT – découpe par paragraphe, puis en fenêtres de `size` mots avec chevauchement."""
    out = []
    for para in [p for p in text.split("\n\n") if p.strip()]:
        words = para.split()
        start = 0
        while True:
            out.append(" ".join(words[start:start + size]))
            if start + size >= len(words):
                break
            start += size - overlap
    return out


class VectorStore:
    """3. STORE – une base vectorielle en mémoire, avec le contrôle d'accès dans les métadonnées."""

    def __init__(self):
        self.chunks: list[Chunk] = []
        self.idf: dict[str, float] = {}

    # 2. EMBED ------------------------------------------------------------------
    def embed(self, text: str) -> dict[str, float]:
        tf = Counter(tokenize(text))
        vec = {t: (1 + math.log(c)) * self.idf.get(t, 0.0) for t, c in tf.items()}
        norm = math.sqrt(sum(v * v for v in vec.values())) or 1.0
        return {t: v / norm for t, v in vec.items()}

    def index_folder(self, folder=DOCS) -> "VectorStore":
        for path in sorted(folder.glob("*.md")):
            meta, body = parse_doc(path)
            roles = {r.strip() for r in meta.get("roles", "public").split(",")}
            for piece in split(body):
                self.chunks.append(Chunk(path.stem, meta.get("title", path.stem), roles, piece))
        n = len(self.chunks)
        df = Counter(t for c in self.chunks for t in set(tokenize(c.text + " " + c.title)))
        self.idf = {t: math.log((1 + n) / (1 + d)) + 1 for t, d in df.items()}
        for c in self.chunks:
            c.vector = self.embed(c.title + " " + c.text)
        return self

    # 4. RETRIEVE ---------------------------------------------------------------
    def search(self, query: str, allowed: set[str] | None, k: int = TOP_K) -> list[tuple[float, Chunk]]:
        """Recherche les k passages les plus proches. `allowed` = étiquettes lisibles par
        l'utilisateur : le filtrage par droits se fait AVANT le classement, pour qu'un
        document interdit ne puisse jamais atteindre le contexte du modèle."""
        q = self.embed(query)
        scored = []
        for c in self.chunks:
            if allowed is not None and not (c.roles & allowed):
                continue
            score = sum(w * c.vector.get(t, 0.0) for t, w in q.items())
            if score >= MIN_SCORE:
                scored.append((score, c))
        scored.sort(key=lambda x: x[0], reverse=True)
        return scored[:k]


def format_context(results: list[tuple[float, Chunk]]) -> str:
    if not results:
        return "<documents>\n(aucun document pertinent trouvé)\n</documents>"
    parts = [f'<document source="{c.doc_id}" titre="{c.title}">\n{c.text}\n</document>' for _, c in results]
    return "<documents>\n" + "\n".join(parts) + "\n</documents>"
