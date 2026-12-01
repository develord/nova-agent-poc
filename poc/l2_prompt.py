"""Couche 2 – Prompt système versionné.

Le prompt est un fichier du dépôt, avec une version. On le traite comme du code :
revue, historique, et passage obligatoire par les evals (couche 8).
"""
from .config import PROMPTS


def load_system_prompt(version: str) -> str:
    candidates = sorted(PROMPTS.glob(f"system_{version}*.md"))
    if not candidates:
        raise FileNotFoundError(f"prompt système '{version}' introuvable dans {PROMPTS}")
    return candidates[0].read_text(encoding="utf-8").strip()


BARE_PROMPT = "Tu es un assistant utile."   # ce qu'on a quand la couche 2 est désactivée
