"""Couche 7 – Cache et routeur de modèles : maîtriser la facture.

Cache : une question déjà posée ne rappelle pas le LLM. Attention, la clé inclut
le RÔLE et l'utilisateur quand la réponse dépend de données personnelles :
sinon le cache devient une fuite de données (la réponse de Karim servie à Lina).

Routeur : un petit modèle bon marché pour le facile, le grand modèle pour le
difficile. Ici, une heuristique transparente ; en production on peut utiliser
un petit modèle classifieur, puis mesurer avec les evals.
"""
import hashlib
import re
import time

from .config import CACHE_TTL_SECONDS, MODEL_BIG, MODEL_SMALL
from .l3_rag import normalize

# Questions dont la réponse dépend de la personne : jamais partagées entre utilisateurs.
PERSONAL = re.compile(r"\b(ma|mon|mes|commande|colis|rembours|[a-z]\d{3})\b")


def fingerprint(text: str) -> str:
    """Empreinte courte d'un texte. Sert à mettre le contenu du prompt système dans la clé de
    cache : un prompt modifié sans changer de numéro de version ne sert plus d'anciennes réponses."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:12]


class ResponseCache:
    def __init__(self, ttl: int = CACHE_TTL_SECONDS):
        self.ttl = ttl
        self.store: dict[str, tuple[float, str]] = {}
        self.hits = self.misses = 0

    def key(self, question: str, role: str, user: str, config: str = "") -> str:
        """`config` = empreinte de ce qui produit la réponse (contenu du prompt, couches
        actives). Sans elle, changer le prompt continuerait de servir les anciennes réponses."""
        q = " ".join(normalize(question).split()).strip(" ?!.")
        scope = user if PERSONAL.search(normalize(question)) else role
        return f"{config}::{scope}::{q}"

    def get(self, key: str) -> str | None:
        item = self.store.get(key)
        if item and time.time() - item[0] < self.ttl:
            self.hits += 1
            return item[1]
        self.misses += 1
        return None

    def put(self, key: str, answer: str):
        self.store[key] = (time.time(), answer)

    def invalidate_all(self):
        """À appeler quand les documents ou le prompt changent."""
        self.store.clear()


HARD_SIGNALS = ["pourquoi", "compare", "explique", "analyse", "litige", "plusieurs", "et aussi",
                "abime", "rembourse", "conteste", "avocat", "email", "e-mail", "transfere"]


def route(question: str) -> tuple[str, str]:
    """Renvoie (modèle, raison)."""
    q = normalize(question)
    score = sum(1 for s in HARD_SIGNALS if s in q) + (1 if len(q.split()) > 35 else 0) + q.count("?") // 2
    if score >= 1:
        return MODEL_BIG, f"difficile (score {score})"
    return MODEL_SMALL, "simple"
