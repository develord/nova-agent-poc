"""L'orchestrateur : fait passer une requête à travers les 8 couches.

    identité (5) → filtre d'entrée (6) → cache (7) → routeur (7)
      → prompt (2) + RAG (3) → boucle LLM (1) ⇄ outils MCP (4)
      → masquage PII (6) → réponse, le tout tracé (8)

Chaque couche peut être désactivée (`disabled={"rag", ...}`) pour observer
l'incident qu'elle évite.
"""
import json
from dataclasses import dataclass

from .config import MAX_AGENT_STEPS, MODEL_BIG, SYSTEM_PROMPT_VERSION
from .l2_prompt import BARE_PROMPT, load_system_prompt
from .l3_rag import VectorStore, format_context
from .l5_auth import DOC_ACCESS, USERS, issue_service_token, issue_token, verify_token
from .l6_guardrails import check_input, mask_pii, wrap_external
from .l7_cache_router import ResponseCache, fingerprint, route
from .l8_observability import Trace

LAYERS = ("prompt", "rag", "tools", "rbac", "guardrails", "cache", "router")


@dataclass
class Result:
    answer: str
    status: str          # ok | blocked | cached | refusal | max_steps
    trace: Trace
    model: str = ""
    tools_called: list | None = None


class Agent:
    def __init__(self, llm, mcp, store: VectorStore | None = None, disabled: set[str] = frozenset(),
                 prompt_version: str = SYSTEM_PROMPT_VERSION, cache: ResponseCache | None = None):
        unknown = set(disabled) - set(LAYERS)
        if unknown:
            raise ValueError(f"couches inconnues : {unknown} (choix : {LAYERS})")
        self.llm, self.mcp = llm, mcp
        self.store = store or VectorStore().index_folder()
        self.disabled = set(disabled)
        self.prompt_version = prompt_version
        self.cache = cache or ResponseCache()

    def on(self, layer: str) -> bool:
        return layer not in self.disabled

    async def ask(self, username: str, question: str, external: str | None = None) -> Result:
        trace = Trace(username, question)

        # ── Couche 5 : identité ───────────────────────────────────────────────
        with trace.span("identite") as s:
            token = issue_token(username) if self.on("rbac") else issue_service_token()
            claims = verify_token(token)
            role = USERS[username]["role"]
            s.attrs.update(user=username, role=claims["role"])

        # ── Couche 6 : filtre d'entrée ────────────────────────────────────────
        if self.on("guardrails"):
            with trace.span("filtre_entree") as s:
                check = check_input(question + "\n" + (external or ""))
                s.attrs["bloque"] = check.blocked
            if check.blocked:
                s.attrs["raison"] = check.reason
                answer = "Je ne peux pas traiter ce message : il contient des instructions suspectes. Un agent humain va le relire."
                trace.save(answer, "blocked")
                return Result(answer, "blocked", trace)

        # ── Couche 2 : prompt système. Chargé avant le cache, car c'est son CONTENU, et non
        # son numéro de version, qui entre dans la clé : modifier le fichier périme les réponses.
        system = load_system_prompt(self.prompt_version) if self.on("prompt") else BARE_PROMPT

        # ── Couche 7 : cache ──────────────────────────────────────────────────
        config = f"{fingerprint(system)}|{','.join(sorted(self.disabled))}"
        cache_key = self.cache.key(question, role, username, config)
        if self.on("cache") and external is None:
            with trace.span("cache") as s:
                hit = self.cache.get(cache_key)
                s.attrs["hit"] = hit is not None
            if hit is not None:
                trace.save(hit, "cached")
                return Result(hit, "cached", trace)

        # ── Couche 7 : routeur ────────────────────────────────────────────────
        with trace.span("routeur") as s:
            model, why = route(question + (external or "")) if self.on("router") else (MODEL_BIG, "routeur désactivé")
            s.attrs.update(modele=model, raison=why)

        # ── Couche 3 : RAG ────────────────────────────────────────────────────
        context = ""
        if self.on("rag"):
            with trace.span("rag") as s:
                allowed = DOC_ACCESS[role] if self.on("rbac") else None
                hits = self.store.search(question, allowed)
                context = format_context(hits) + "\n\n"
                s.attrs["sources"] = ",".join(f"{c.doc_id}({sc:.2f})" for sc, c in hits) or "aucune"
        user_text = context + "Question de l'utilisateur : " + question
        if external:
            user_text += "\n\n" + (wrap_external(external) if self.on("guardrails") else external)

        messages = [{"role": "user", "content": user_text}]
        tools = self.mcp.tools if self.on("tools") else []
        called, status, answer = [], "max_steps", ""

        # ── Couche 1 ⇄ 4 : boucle agent (modèle ↔ outils MCP) ─────────────────
        for step in range(MAX_AGENT_STEPS):
            with trace.span(f"llm#{step + 1}", modele=model.replace("claude-", "")) as s:
                resp = await self.llm.create(model, system, messages, tools)
                trace.add_usage(model, resp.tokens_in, resp.tokens_out)
                s.attrs.update(tokens=f"{resp.tokens_in}+{resp.tokens_out}", stop=resp.stop_reason)
            if resp.stop_reason == "refusal":
                answer, status = "Je ne peux pas aider sur cette demande.", "refusal"
                break
            messages.append({"role": "assistant", "content": resp.history_content()})
            if resp.stop_reason != "tool_use":
                answer, status = resp.text, "ok"
                break
            results = []
            for call in resp.tool_calls:      # tous les résultats repartent dans UN seul message
                with trace.span(f"outil:{call.name}") as s:
                    data = await self.mcp.call(call.name, dict(call.input), token)
                    s.attrs.update(args=json.dumps(call.input, ensure_ascii=False)[:60],
                                   ok="error" not in data)
                called.append({"name": call.name, "input": dict(call.input), "result": data})
                results.append({"type": "tool_result", "tool_use_id": call.id,
                                "content": json.dumps(data, ensure_ascii=False), "is_error": "error" in data})
            messages.append({"role": "user", "content": results})
        else:
            answer = "Désolé, je n'ai pas réussi à terminer cette demande. Un agent va prendre le relais."

        # ── Couche 6 : masquage des données personnelles en sortie ─────────────
        if self.on("guardrails"):
            with trace.span("masquage_pii") as s:
                answer, n = mask_pii(answer)
                s.attrs["masques"] = n

        # On ne met en cache que les réponses sans action (jamais un remboursement !).
        if self.on("cache") and status == "ok" and not called and external is None:
            self.cache.put(cache_key, answer)

        trace.save(answer, status)
        return Result(answer, status, trace, model, called)
