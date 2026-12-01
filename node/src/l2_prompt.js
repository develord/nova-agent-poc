// Couche 2 – Prompt système versionné : un fichier du dépôt, revu et testé comme du code.
import fs from 'node:fs';
import { PROMPTS } from './config.js';

export function loadSystemPrompt(version) {
  const file = fs.readdirSync(PROMPTS).filter((f) => f.startsWith(`system_${version}`) && f.endsWith('.md')).sort()[0];
  if (!file) throw new Error(`prompt système '${version}' introuvable dans ${PROMPTS}`);
  return fs.readFileSync(`${PROMPTS}/${file}`, 'utf8').trim();
}

export const BARE_PROMPT = 'Tu es un assistant utile.'; // ce qu'on a quand la couche 2 est désactivée
