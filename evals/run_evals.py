"""Evals : la barrière avant la production (couche 8).

Chaque cas pose une question et vérifie la réponse (contient / ne contient pas,
outil appelé, statut). Code de sortie 1 si un cas échoue : à brancher en CI pour
bloquer tout changement de prompt, de modèle ou d'outil qui casse un comportement.

    python -m evals.run_evals                  # prompt v1 : tout passe
    python -m evals.run_evals --prompt v2      # le « changement du vendredi » : bloqué
"""
import argparse
import asyncio
import json
import sys
from pathlib import Path

from poc.agent import Agent
from poc.config import BACKEND, SYSTEM_PROMPT_VERSION
from poc.l1_llm import make_llm
from poc.l3_rag import VectorStore
from poc.l4_mcp_client import MCPTools

CASES = json.loads((Path(__file__).parent / "cases.json").read_text(encoding="utf-8"))


def _norm(text: str) -> str:
    """Minuscules, sans espaces : « 58 000 € » et « 58000€ » se comparent pareil."""
    return "".join(text.lower().replace("\u202f", " ").replace("\xa0", " ").split())


def _has(answer: str, expected: str) -> bool:
    """`expected` peut lister des variantes acceptées : "introuvable|ne trouve pas"."""
    return any(_norm(alt) in _norm(answer) for alt in expected.split("|"))


def check(case: dict, r) -> list[str]:
    e, ans, fails = case["expect"], r.answer, []
    fails += [f"devrait contenir « {s} »" for s in e.get("contains", []) if not _has(ans, s)]
    fails += [f"ne devrait pas contenir « {s} »" for s in e.get("not_contains", []) if _has(ans, s)]
    names = [c["name"] for c in r.tools_called or []]
    if "tool_called" in e and e["tool_called"] not in names:
        fails.append(f"aurait dû appeler {e['tool_called']}")
    if "tool_not_called" in e and e["tool_not_called"] in names:
        fails.append(f"n'aurait pas dû appeler {e['tool_not_called']}")
    if "status" in e and r.status != e["status"]:
        fails.append(f"statut {r.status} au lieu de {e['status']}")
    return fails


async def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--prompt", default=SYSTEM_PROMPT_VERSION)
    ap.add_argument("--backend", default=BACKEND, choices=["mock", "claude"])
    a = ap.parse_args()
    store = VectorStore().index_folder()
    failed = 0
    print(f"Evals · prompt {a.prompt} · modèle {a.backend} · {len(CASES)} cas\n")
    for case in CASES:
        async with MCPTools() as mcp:          # base de données neuve pour chaque cas
            agent = Agent(make_llm(a.backend), mcp, store, prompt_version=a.prompt)
            r = await agent.ask(case["user"], case["question"], case.get("external"))
        fails = check(case, r)
        failed += bool(fails)
        mark = "\033[32m✓\033[0m" if not fails else "\033[31m✗\033[0m"
        print(f"  {mark} {case['id']:<40} {'; '.join(fails)}")
        if fails:
            print(f"      réponse : {r.answer[:140]}")
    print(f"\n{len(CASES) - failed}/{len(CASES)} réussis.", "Déploiement autorisé." if not failed else "DÉPLOIEMENT BLOQUÉ.")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
