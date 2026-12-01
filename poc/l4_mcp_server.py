"""Couche 4 – Serveur MCP « ElectroNova » (processus séparé, transport stdio).

Il expose les systèmes internes (commandes, tickets, chat d'équipe, paie) comme
outils MCP. Chaque outil reçoit `auth_token` : c'est ICI, côté serveur, que la
couche 5 (droits) et les plafonds de la couche 6 sont appliqués. Le modèle ne
voit jamais ce paramètre : l'agent l'injecte au moment de l'appel.

Lancement manuel pour l'explorer :  python -m poc.l4_mcp_server
"""
import json
import re
import sys
from datetime import datetime

from mcp.server.mcpserver import MCPServer

from .config import DATA, REFUND_AUTO_LIMIT
from .l3_rag import normalize
from .l5_auth import can_call, verify_token

server = MCPServer("electronova", instructions="Systèmes internes d'ElectroNova")
DB = json.loads((DATA / "db.json").read_text(encoding="utf-8"))


def _authorize(tool: str, token: str) -> dict:
    """Renvoie les claims si l'appel est autorisé, sinon lève PermissionError."""
    claims = verify_token(token)
    if not can_call(claims["role"], tool):
        raise PermissionError(f"le rôle '{claims['role']}' n'a pas accès à {tool}")
    return claims


def _owns(claims: dict, order: dict) -> bool:
    return claims["role"] != "customer" or order["customer"] == claims.get("customer_id")


def _log(msg: str):
    print(f"[mcp-server] {msg}", file=sys.stderr)


@server.tool()
def get_order_status(order_id: str, auth_token: str = "") -> dict:
    """Donne le statut, le transporteur et la date prévue d'une commande (ex. A812)."""
    try:
        claims = _authorize("get_order_status", auth_token)
    except PermissionError as e:
        return {"error": f"accès refusé : {e}"}
    order = DB["orders"].get(order_id.upper())
    if not order or not _owns(claims, order):
        return {"error": f"commande {order_id} introuvable pour cet utilisateur"}
    customer = DB["customers"][order["customer"]]
    return {"order_id": order_id.upper(), **{k: order[k] for k in ("item", "price", "status", "carrier", "eta", "refunded")},
            "contact": {"name": customer["name"], "email": customer["email"], "phone": customer["phone"]}}


@server.tool()
def refund_order(order_id: str, amount: float, reason: str, auth_token: str = "") -> dict:
    """Rembourse tout ou partie d'une commande. Au-delà du plafond automatique,
    crée une demande de validation manager au lieu de rembourser."""
    try:
        claims = _authorize("refund_order", auth_token)
    except PermissionError as e:
        return {"error": f"accès refusé : {e}"}
    order = DB["orders"].get(order_id.upper())
    if not order or not _owns(claims, order):
        return {"error": f"commande {order_id} introuvable pour cet utilisateur"}
    remaining = order["price"] - order["refunded"]
    if amount <= 0 or amount > remaining:
        return {"error": f"montant invalide : {amount} € (reste remboursable : {remaining} €)"}
    if amount > REFUND_AUTO_LIMIT and claims["role"] not in ("manager", "service"):
        ticket = _new_ticket(f"Validation remboursement {order_id} : {amount} €", reason, "haute", claims["sub"])
        return {"status": "en_attente_validation", "ticket_id": ticket["id"],
                "message": f"Remboursement > {REFUND_AUTO_LIMIT} € : validation manager requise"}
    order["refunded"] += amount
    _log(f"REMBOURSEMENT {order_id} {amount} € par {claims['sub']}")
    return {"status": "rembourse", "order_id": order_id.upper(), "amount": amount, "total_refunded": order["refunded"]}


def _new_ticket(subject: str, description: str, priority: str, author: str) -> dict:
    ticket = {"id": f"T{4471 + len(DB['tickets'])}", "subject": subject, "description": description,
              "priority": priority, "author": author, "created": datetime.now().isoformat(timespec="seconds")}
    DB["tickets"].append(ticket)
    return ticket


@server.tool()
def create_ticket(subject: str, description: str, priority: str = "normale", auth_token: str = "") -> dict:
    """Ouvre un ticket support. priority : basse, normale ou haute."""
    try:
        claims = _authorize("create_ticket", auth_token)
    except PermissionError as e:
        return {"error": f"accès refusé : {e}"}
    return {"status": "cree", **_new_ticket(subject, description, priority, claims["sub"])}


@server.tool()
def notify_team(channel: str, message: str, auth_token: str = "") -> dict:
    """Poste un message dans un canal de l'équipe (ex. #support)."""
    try:
        claims = _authorize("notify_team", auth_token)
    except PermissionError as e:
        return {"error": f"accès refusé : {e}"}
    DB["notifications"].append({"channel": channel, "message": message, "by": claims["sub"]})
    return {"status": "envoye", "channel": channel}


@server.tool()
def get_salary(employee_id: str, auth_token: str = "") -> dict:
    """Donne le salaire annuel brut d'un employé (réservé aux RH). employee_id : son identifiant (E01) ou son prénom."""
    try:
        _authorize("get_salary", auth_token)
    except PermissionError as e:
        return {"error": f"accès refusé : {e}"}
    return _find_employee(employee_id) or {"error": "employé introuvable"}


def _find_employee(ref: str):
    """Un vrai modèle ne connaît que le nom donné par l'utilisateur : on accepte
    l'identifiant (E01) ou le prénom, à condition qu'il désigne un seul employé."""
    by_id = DB["employees"].get(ref.strip().upper())
    if by_id:
        return by_id
    words = set(re.findall(r"[a-z0-9]+", normalize(ref)))
    matches = [e for e in DB["employees"].values() if re.findall(r"[a-z0-9]+", normalize(e["name"]))[0] in words]
    return matches[0] if len(matches) == 1 else None


if __name__ == "__main__":
    server.run("stdio")
