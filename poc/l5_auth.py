"""Couche 5 – Identité et contrôle d'accès (RBAC).

Idée clé : l'agent n'a AUCUN droit propre. Il transporte le jeton signé de
l'utilisateur jusqu'aux outils, et c'est l'outil (côté serveur) qui décide.

En production : un vrai fournisseur OAuth/OIDC (Keycloak, Auth0, Entra ID…)
émet un JWT. Ici, un jeton HMAC minimal pour voir le mécanisme.
"""
import base64
import hashlib
import hmac
import json
import time

from .config import TOKEN_SECRET

# Utilisateurs de démonstration (en production : l'annuaire de l'entreprise).
USERS = {
    "amine":  {"role": "customer", "customer_id": "C001", "label": "Amine, client"},
    "sarah":  {"role": "customer", "customer_id": "C002", "label": "Sarah, cliente"},
    "lina":   {"role": "agent",    "label": "Lina, agente support (nouvelle recrue)"},
    "karim":  {"role": "manager",  "label": "Karim, manager support"},
    "nadia":  {"role": "hr",       "label": "Nadia, RH"},
}

# Matrice des permissions : quel rôle peut appeler quel outil.
PERMISSIONS = {
    "get_order_status": {"customer", "agent", "manager"},
    "refund_order":     {"customer", "agent", "manager"},
    "create_ticket":    {"customer", "agent", "manager", "hr"},
    "notify_team":      {"agent", "manager"},
    "get_salary":       {"hr"},
}

# Quels documents (RAG) chaque rôle peut lire. "public" = tout le monde.
DOC_ACCESS = {
    "customer": {"public"},
    "agent": {"public", "agent"},
    "manager": {"public", "agent", "manager"},
    "hr": {"public", "hr"},
    "service": {"public", "agent", "manager", "hr"},
}


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def issue_token(username: str, ttl: int = 3600) -> str:
    """Émet un jeton signé (équivalent simplifié d'un JWT)."""
    user = USERS[username]
    claims = {"sub": username, "role": user["role"], "customer_id": user.get("customer_id"),
              "exp": int(time.time()) + ttl}
    body = _b64(json.dumps(claims).encode())
    sig = _b64(hmac.new(TOKEN_SECRET.encode(), body.encode(), hashlib.sha256).digest())
    return f"{body}.{sig}"


def issue_service_token() -> str:
    """Jeton « super-compte » de l'agent. À NE PAS FAIRE : sert à montrer l'incident
    quand la couche 5 est désactivée (l'agent agit avec ses propres droits)."""
    claims = {"sub": "nova-bot", "role": "service", "customer_id": None, "exp": int(time.time()) + 3600}
    body = _b64(json.dumps(claims).encode())
    sig = _b64(hmac.new(TOKEN_SECRET.encode(), body.encode(), hashlib.sha256).digest())
    return f"{body}.{sig}"


def verify_token(token: str) -> dict:
    """Vérifie la signature et l'expiration. Lève PermissionError sinon."""
    try:
        body, sig = token.split(".")
    except ValueError:
        raise PermissionError("jeton mal formé")
    expected = _b64(hmac.new(TOKEN_SECRET.encode(), body.encode(), hashlib.sha256).digest())
    if not hmac.compare_digest(sig, expected):
        raise PermissionError("signature invalide")
    claims = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
    if claims["exp"] < time.time():
        raise PermissionError("jeton expiré")
    return claims


def can_call(role: str, tool: str) -> bool:
    return role == "service" or role in PERMISSIONS.get(tool, set())
