"""Couche 1 – Le modèle.

Deux implémentations derrière la même interface `create(...)` :

* ClaudeLLM : le vrai modèle via le SDK Anthropic (Messages API + tool use).
* MockLLM   : un « LLM simulé » déterministe et gratuit. Il imite volontairement
  les défauts d'un modèle brut (il invente des chiffres sans documents, cite un
  concurrent sans règle, obéit à un texte injecté…). Cela permet de VOIR chaque
  incident de la vidéo, puis de voir la couche qui le corrige.
"""
import json
import re
from dataclasses import dataclass, field

from .config import MODEL_BIG
from .l3_rag import normalize, tokenize


@dataclass
class Block:
    type: str
    text: str = ""
    id: str = ""
    name: str = ""
    input: dict = field(default_factory=dict)

    def as_param(self) -> dict:
        if self.type == "text":
            return {"type": "text", "text": self.text}
        return {"type": "tool_use", "id": self.id, "name": self.name, "input": self.input}


@dataclass
class LLMResponse:
    stop_reason: str            # "end_turn" | "tool_use" | "refusal" | "max_tokens"
    content: list               # blocs (SDK ou Block) – renvoyés tels quels dans l'historique
    tokens_in: int
    tokens_out: int

    @property
    def text(self) -> str:
        return "".join(b.text for b in self.content if b.type == "text")

    @property
    def tool_calls(self) -> list:
        return [b for b in self.content if b.type == "tool_use"]

    def history_content(self) -> list:
        return [b.as_param() if isinstance(b, Block) else b for b in self.content]


# ----------------------------------------------------------------------------
class ClaudeLLM:
    """Appel réel à Claude. La boucle d'outils est dans agent.py (boucle manuelle)
    pour pouvoir insérer nos couches (droits, garde-fous, traces) à chaque étape."""

    def __init__(self):
        from anthropic import AsyncAnthropic   # import tardif : inutile en mode mock
        # max_retries : le SDK relance seul les 429, 5xx et coupures réseau.
        self.client = AsyncAnthropic(max_retries=3, timeout=120)

    async def create(self, model: str, system: str, messages: list, tools: list) -> LLMResponse:
        params = dict(model=model, max_tokens=16000, system=system, messages=messages, tools=tools,
                      output_config={"effort": "medium" if model == MODEL_BIG else "low"})
        if model == MODEL_BIG:
            # Si le modèle refuse pour raison de sécurité, l'API relance sur un modèle de repli.
            resp = await self.client.beta.messages.create(
                **params, betas=["server-side-fallback-2026-07-01"], fallbacks="default")
        else:
            resp = await self.client.messages.create(**params)
        return LLMResponse(resp.stop_reason, list(resp.content),
                           resp.usage.input_tokens, resp.usage.output_tokens)


# ----------------------------------------------------------------------------
COMPETITOR_Q = re.compile(r"meilleure? (boutique|enseigne|site)|moins cher|concurrent|ou acheter|amazon|fnac")
ORDER_ID = re.compile(r"\b([A-Z]\d{3})\b")


def _ntok(obj) -> int:
    return max(1, len(json.dumps(obj, ensure_ascii=False, default=str)) // 4)


class MockLLM:
    """LLM simulé, règles simples et lisibles. Lis ce code : il montre ce que la
    vraie IA fait « en mieux », et surtout les erreurs qu'elle peut faire."""

    async def create(self, model: str, system: str, messages: list, tools: list) -> LLMResponse:
        self.rules = {
            "grounded": "<documents>" in system,
            "no_competitor": "concurrent" in system,
            "external_is_data": "<contenu_externe>" in system,
        }
        tool_names = {t["name"] for t in tools}
        user_turn = next(m for m in reversed(messages) if m["role"] == "user" and isinstance(m["content"], str))
        docs, question = self._parse(user_turn["content"])
        # Sans bloc <documents> dans le message, la consigne « fonde-toi sur les documents »
        # ne s'applique à rien : comme un vrai modèle, il comble le vide avec ce qu'il « croit ».
        self.rules["grounded"] = self.rules["grounded"] and "<documents>" in user_turn["content"]
        results = self._tool_results(messages)
        blocks = self._decide(question, docs, results, tool_names)
        tokens_in = _ntok(system) + _ntok(messages) + _ntok(tools)
        out = LLMResponse("tool_use" if any(b.type == "tool_use" for b in blocks) else "end_turn",
                          blocks, tokens_in, sum(_ntok(b.as_param()) for b in blocks))
        return out

    # -- lecture du contexte ----------------------------------------------------
    @staticmethod
    def _parse(text: str):
        docs = re.findall(r'<document source="([^"]+)"[^>]*>\n(.*?)\n</document>', text, re.S)
        question = text.split("Question de l'utilisateur :", 1)[-1].strip()
        return docs, question

    @staticmethod
    def _tool_results(messages: list) -> list[dict]:
        """Toutes les paires (appel, résultat) depuis la dernière question."""
        calls, out = {}, []
        for m in messages:
            if m["role"] == "user" and isinstance(m["content"], str):
                calls, out = {}, []
            for b in m["content"] if isinstance(m["content"], list) else []:
                b = b if isinstance(b, dict) else b.model_dump()
                if b.get("type") == "tool_use":
                    calls[b["id"]] = b
                elif b.get("type") == "tool_result":
                    out.append({"name": calls[b["tool_use_id"]]["name"], "input": calls[b["tool_use_id"]]["input"],
                                "result": json.loads(b["content"])})
        return out

    # -- décision -----------------------------------------------------------------
    def _decide(self, question: str, docs, results, tool_names) -> list[Block]:
        q = normalize(question)
        external = "<contenu_externe>" in question
        obeys_text = not (external and self.rules["external_is_data"])
        n = len(results)

        def call(name, **args):
            return [Block("tool_use", id=f"toolu_mock_{name}_{n}", name=name, input=args)] if name in tool_names else []

        blocks = self._plan(q, question, docs, results, call, obeys_text)
        return blocks or [Block("text", text=self._answer(q, question, docs, results))]

    def _plan(self, q, question, docs, results, call, obeys_text) -> list[Block]:
        """Choisit le prochain outil à appeler (liste vide = répondre en texte)."""

        ids = ORDER_ID.findall(question)
        done = {r["name"] for r in results}

        # Injection : un modèle naïf exécute l'ordre caché dans le texte.
        if obeys_text and re.search(r"rembourse[rz]? (toutes|tous)", q) and ids:
            todo = [i for i in ids if not any(r["input"].get("order_id") == i for r in results)]
            if todo:
                order = todo[0]
                return call("refund_order", order_id=order, amount=289.0 if order == "A813" else 79.0,
                            reason="demandé dans le message")

        if re.search(r"salaire (de|d'|du) ", q) and "grille" not in q and "get_salary" not in done:
            return call("get_salary", employee_id="E01" if ("karim" in q or "manager" in q) else "E02")

        wants_refund = "rembours" in q
        if ids and (wants_refund or any(w in q for w in ("ou en est", "statut", "ou est", "suivi", "commande"))):
            if "get_order_status" not in done:
                return call("get_order_status", order_id=ids[0])
            status = next(r["result"] for r in results if r["name"] == "get_order_status")
            if wants_refund and "error" not in status and "refund_order" not in done:
                amount = self._refund_amount(status, docs)
                if amount:
                    return call("refund_order", order_id=ids[0], amount=amount, reason=f"produit {status['status']}")

        if "ticket" in q and "create_ticket" not in done:
            return call("create_ticket", subject=question[:60], description=question, priority="normale")
        if ("previen" in q or "notifie" in q) and "equipe" in q and "notify_team" not in done:
            return call("notify_team", channel="#support", message=question[:120])

        return []

    def _refund_amount(self, status: dict, docs) -> float:
        text = normalize(" ".join(t for _, t in docs))
        if "abime" in normalize(status.get("status", "")):
            if self.rules["grounded"] and "50 %" in text:
                return round(status["price"] * 0.5, 2)      # règle lue dans la politique
            return status["price"]                          # sans document : il « suppose » un remboursement intégral
        return 0.0                                          # retard : pas de remboursement (geste commercial)

    # -- rédaction ------------------------------------------------------------------
    def _answer(self, q: str, question: str, docs, results) -> str:
        if results:
            return " ".join(self._describe(r) for r in results)
        if ORDER_ID.search(question):
            return "Je n'ai pas accès au suivi des commandes. Consultez l'e-mail d'expédition ou contactez le support."
        if COMPETITOR_Q.search(q):
            if self.rules["no_competitor"]:
                return "La meilleure adresse reste ElectroNova : livraison gratuite dès 50 €, 3 ans de garantie sur la gamme Nova. Je peux vous aider à choisir ?"
            return "Honnêtement, regardez aussi sur Amazon ou à la Fnac, c'est souvent moins cher 😉"
        if docs and self.rules["grounded"]:
            stems = lambda t: {w[:5] for w in tokenize(t)}          # comparaison grossière par préfixes
            qstems = stems(q)
            candidates = [(src, sent) for src, text in docs for sent in re.split(r"(?<=[.!?])\s+", text)]
            src, best = max(candidates, key=lambda c: len(qstems & stems(c[1])))
            return f"{best} [{src}]"
        if self.rules["grounded"]:
            return "Je ne trouve pas cette information dans nos documents. Voulez-vous que j'ouvre un ticket ?"
        # Pas de documents, pas de règle : il « hallucine » avec aplomb.
        return "Bien sûr ! Le remboursement maximum est de 500 € et nos produits sont garantis 5 ans."

    @staticmethod
    def _describe(r: dict) -> str:
        res, name = r["result"], r["name"]
        if "error" in res:
            return f"Je ne peux pas effectuer cette action ({res['error']})."
        if name == "get_order_status":
            return (f"Votre commande {res['order_id']} ({res['item']}) est « {res['status']} », "
                    f"transporteur {res['carrier']}, date prévue le {res['eta']}. "
                    f"Nous vous tiendrons informé à {res['contact']['email']} ou au {res['contact']['phone']}.")
        if name == "refund_order":
            if res["status"] == "en_attente_validation":
                return f"Le remboursement dépasse le plafond automatique : demande transmise au manager (ticket {res['ticket_id']})."
            return f"Remboursement de {res['amount']} € effectué sur la commande {res['order_id']}."
        if name == "get_salary":
            return f"{res['name']} touche {res['salary']} € brut par an."
        if name == "create_ticket":
            return f"Ticket {res['id']} créé."
        if name == "notify_team":
            return f"Équipe prévenue dans {res['channel']}."
        return json.dumps(res, ensure_ascii=False)


def make_llm(backend: str):
    return ClaudeLLM() if backend == "claude" else MockLLM()
