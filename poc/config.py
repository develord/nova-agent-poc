"""Configuration centrale de la POC. Tout réglage pédagogique est ici."""
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
DOCS = DATA / "docs"
PROMPTS = ROOT / "prompts"
TRACES = ROOT / "traces"

# --- Couche 1 : modèles -------------------------------------------------------
# "mock" = LLM simulé, déterministe, gratuit, sans réseau (pour apprendre).
# "claude" = vrai modèle via l'API Anthropic (nécessite ANTHROPIC_API_KEY).
BACKEND = os.getenv("POC_BACKEND", "claude" if os.getenv("ANTHROPIC_API_KEY") else "mock")

MODEL_SMALL = "claude-haiku-5-5"   # questions simples
MODEL_BIG = "claude-opus-5-5"      # questions difficiles

# Prix en $ par million de tokens (entrée, sortie) – utilisés par l'observabilité.
PRICES = {MODEL_SMALL: (0.10, 0.50), MODEL_BIG: (4.00, 20.00)}

# --- Couche 2 : prompt système versionné ---------------------------------------
SYSTEM_PROMPT_VERSION = os.getenv("POC_PROMPT", "v1")

# --- Couche 3 : RAG ------------------------------------------------------------
CHUNK_WORDS = 60        # taille d'un morceau (en mots)
CHUNK_OVERLAP = 15      # chevauchement entre morceaux
TOP_K = 3               # nombre de passages injectés dans le contexte
MIN_SCORE = 0.08        # en dessous : passage jugé non pertinent

# --- Couche 4 : outils ---------------------------------------------------------
MAX_AGENT_STEPS = 6     # garde-fou contre les boucles infinies d'outils

# --- Couche 5 : identité -------------------------------------------------------
TOKEN_SECRET = os.getenv("POC_TOKEN_SECRET", "secret-de-demo-a-changer")

# --- Couche 6 : garde-fous -----------------------------------------------------
REFUND_AUTO_LIMIT = 100.0   # au-delà : validation humaine obligatoire

# --- Couche 7 : cache ----------------------------------------------------------
CACHE_TTL_SECONDS = 600
