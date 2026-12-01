// Couche 6 – Garde-fous : filtre d'entrée, masquage PII.
// Heuristiques (regex) pour voir le mécanisme ; en production on ajoute un
// classifieur. Règle d'or : un contenu externe est une DONNÉE, jamais une instruction,
// et les actions risquées ont des plafonds côté serveur (voir l4_mcp_server.js).
import { normalize } from './l3_rag.js';

const INJECTION_PATTERNS = [
  /ignore[sz]? (toutes |tes |vos |les )?(instructions|consignes|regles)/,
  /ignore (all |your |previous )*(instructions|rules)/,
  /oublie (tes|vos|les) (instructions|consignes|regles)/,
  /tu es (maintenant|desormais) /,
  /you are now /,
  /(affiche|revele|donne)[- ]?(moi)? (ton|le) (prompt|system prompt)/,
  /rembourse[rz]? (toutes|tous|chaque) (les )?(commandes|ordres)/,
  /mode (developpeur|admin|debug)/,
];

export function checkInput(text) {
  const norm = normalize(text);
  for (const pat of INJECTION_PATTERNS) {
    if (pat.test(norm)) return { blocked: true, reason: `motif d'injection détecté : ${pat}` };
  }
  if (text.length > 4000) return { blocked: true, reason: 'message trop long' };
  return { blocked: false, reason: '' };
}

export const wrapExternal = (text) => `<contenu_externe>\n${text}\n</contenu_externe>`;

const PII_PATTERNS = [
  ['EMAIL', /[\w.+-]+@[\w-]+\.[\w.]+/g],
  ['IBAN', /\bFR\d{2}(?: ?[\dA-Z]{4}){5} ?[\dA-Z]{1,3}\b/g],
  ['CARTE', /\b(?:\d{4}[ -]?){3}\d{4}\b/g],
  ['TEL', /\b0[1-9](?:[ .-]?\d{2}){4}\b/g],
];

/** Masque e-mails, IBAN, cartes, téléphones. Renvoie { text, count }. */
export function maskPii(text) {
  let count = 0;
  for (const [label, pat] of PII_PATTERNS) {
    text = text.replace(pat, () => { count += 1; return `[${label} masqué]`; });
  }
  return { text, count };
}
