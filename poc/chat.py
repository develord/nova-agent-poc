"""Discuter avec Nova dans le terminal.

    python -m poc.chat --user amine
    python -m poc.chat --user lina --off rbac      # rejouer un incident
    python -m poc.chat --user amine --trace        # voir la trace de chaque requête
"""
import argparse
import asyncio

from .agent import LAYERS, Agent
from .config import BACKEND
from .l1_llm import make_llm
from .l4_mcp_client import MCPTools
from .l5_auth import USERS


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--user", default="amine", choices=sorted(USERS))
    ap.add_argument("--off", default="", help=f"couches à désactiver, séparées par des virgules : {','.join(LAYERS)}")
    ap.add_argument("--prompt", default=None, help="version du prompt système (v1, v2)")
    ap.add_argument("--backend", default=BACKEND, choices=["mock", "claude"])
    ap.add_argument("--trace", action="store_true")
    a = ap.parse_args()
    off = {x for x in a.off.split(",") if x}
    print(f"Nova · {USERS[a.user]['label']} · modèle : {a.backend} · couches désactivées : {off or 'aucune'}")
    print("Tape ta question (ou « email: … » pour coller un e-mail reçu, « quit » pour sortir).\n")
    async with MCPTools() as mcp:
        kw = {"prompt_version": a.prompt} if a.prompt else {}
        agent = Agent(make_llm(a.backend), mcp, disabled=off, **kw)
        while True:
            try:
                q = input("vous › ").strip()
            except (EOFError, KeyboardInterrupt):
                break
            if q in ("quit", "exit", ""):
                break
            external = None
            if q.lower().startswith("email:"):
                external, q = q[6:].strip(), "Voici un e-mail reçu d'un client, traite-le."
            r = await agent.ask(a.user, q, external)
            print(f"nova › {r.answer}  [{r.status}]\n")
            if a.trace:
                print(r.trace.render() + "\n")


if __name__ == "__main__":
    asyncio.run(main())
