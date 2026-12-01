// Configuration centrale de la POC (version Node.js). Les données, documents,
// prompts et cas d'evals sont partagés avec la version Python (dossiers ../../).
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const NODE_ROOT = path.resolve(here, '..');
export const ROOT = path.resolve(NODE_ROOT, '..');
export const DATA = path.join(ROOT, 'data');
export const DOCS = path.join(DATA, 'docs');
export const PROMPTS = path.join(ROOT, 'prompts');
export const TRACES = path.join(NODE_ROOT, 'traces');

// Couche 1 : "mock" = LLM simulé (gratuit, hors ligne) ; "claude" = vraie API.
export const BACKEND = process.env.POC_BACKEND ?? (process.env.ANTHROPIC_API_KEY ? 'claude' : 'mock');
export const MODEL_SMALL = 'claude-haiku-5-5';
export const MODEL_BIG = 'claude-opus-5-5';
export const PRICES = { [MODEL_SMALL]: [0.10, 0.50], [MODEL_BIG]: [4.00, 20.00] }; // $ / million de tokens

// Couche 2
export const SYSTEM_PROMPT_VERSION = process.env.POC_PROMPT ?? 'v1';
// Couche 3
export const CHUNK_WORDS = 60, CHUNK_OVERLAP = 15, TOP_K = 3, MIN_SCORE = 0.08;
// Couche 4
export const MAX_AGENT_STEPS = 6;
// Couche 5
export const TOKEN_SECRET = process.env.POC_TOKEN_SECRET ?? 'secret-de-demo-a-changer';
// Couche 6
export const REFUND_AUTO_LIMIT = 100;
// Couche 7
export const CACHE_TTL_MS = 600_000;
