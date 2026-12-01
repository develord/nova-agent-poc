"""Vérifie la connexion à Claude avant de lancer la démo ou les evals.

    python -m poc.check_claude
"""
import asyncio
import os
import sys

import anthropic

from .config import MODEL_BIG, MODEL_SMALL
from .l1_llm import ClaudeLLM

PING_TOOL = {"name": "ping", "description": "Répond pong.",
             "input_schema": {"type": "object", "properties": {}, "required": []}}


async def main() -> int:
    if not os.getenv("ANTHROPIC_API_KEY"):
        print("ANTHROPIC_API_KEY absente : ajoute-la dans les variables d'environnement, puis ouvre une nouvelle session.")
        return 1
    llm, ok = ClaudeLLM(), True
    for model in (MODEL_SMALL, MODEL_BIG):
        try:
            r = await llm.create(model, "Réponds en un mot.", [{"role": "user", "content": "Dis bonjour."}], [PING_TOOL])
            print(f"  ✓ {model:<18} stop={r.stop_reason:<9} tokens={r.tokens_in}+{r.tokens_out}  « {r.text.strip()[:40]} »")
        except anthropic.AuthenticationError:
            print(f"  ✗ {model}: clé refusée (401). Vérifie la valeur de ANTHROPIC_API_KEY."); ok = False
        except anthropic.PermissionDeniedError as e:
            print(f"  ✗ {model}: accès refusé (403) : {e.message}"); ok = False
        except anthropic.NotFoundError:
            print(f"  ✗ {model}: modèle introuvable pour ce compte (404)."); ok = False
        except anthropic.RateLimitError:
            print(f"  ✗ {model}: limite de débit ou crédit épuisé (429)."); ok = False
        except anthropic.APIConnectionError as e:
            print(f"  ✗ {model}: réseau inaccessible : {e}"); ok = False
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
