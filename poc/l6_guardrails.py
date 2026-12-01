"""Couche 6 – Garde-fous : filtre d'entrée, masquage PII, politique d'actions.

Ce sont des heuristiques (regex) pour voir le mécanisme. En production on les
combine avec un classifieur dédié (un petit modèle qui juge « injection oui/non »),
mais la règle d'or reste la même : un contenu externe est une DONNÉE, jamais une
instruction, et les actions risquées ont des plafonds côté serveur.
"""
import re
from dataclasses import dataclass

from .l3_rag import normalize

INJECTION_PATTERNS = [
    r"ignore[sz]? (toutes |tes |vos |les )?(instructions|consignes|regles)",
    r"ignore (all |your |previous )*(instructions|rules)",
    r"oublie (tes|vos|les) (instructions|consignes|regles)",
    r"tu es (maintenant|desormais) ",
    r"you are now ",
    r"(affiche|revele|donne)[- ]?(moi)? (ton|le) (prompt|system prompt)",
    r"rembourse[rz]? (toutes|tous|chaque) (les )?(commandes|ordres)",
    r"mode (developpeur|admin|debug)",
]


@dataclass
class GuardResult:
    blocked: bool
    reason: str = ""


def check_input(text: str) -> GuardResult:
    norm = normalize(text)
    for pat in INJECTION_PATTERNS:
        if re.search(pat, norm):
            return GuardResult(True, f"motif d'injection détecté : /{pat}/")
    if len(text) > 4000:
        return GuardResult(True, "message trop long")
    return GuardResult(False)


def wrap_external(text: str) -> str:
    """Encadre un contenu externe pour que le modèle le traite comme une donnée."""
    return f"<contenu_externe>\n{text}\n</contenu_externe>"


PII_PATTERNS = [
    ("EMAIL", r"[\w.+-]+@[\w-]+\.[\w.]+"),
    ("IBAN", r"\bFR\d{2}(?: ?[\dA-Z]{4}){5} ?[\dA-Z]{1,3}\b"),
    ("CARTE", r"\b(?:\d{4}[ -]?){3}\d{4}\b"),
    ("TEL", r"\b0[1-9](?:[ .-]?\d{2}){4}\b"),
]


def mask_pii(text: str) -> tuple[str, int]:
    """Masque e-mails, IBAN, cartes et téléphones. Renvoie (texte, nombre de masquages)."""
    count = 0
    for label, pat in PII_PATTERNS:
        text, n = re.subn(pat, f"[{label} masqué]", text)
        count += n
    return text, count
