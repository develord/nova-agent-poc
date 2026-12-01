# Nova en Node.js, avec interface de chat

Portage JavaScript (Node ≥ 20, ESM) de la POC en 8 couches, plus une **interface
web de chat avec sélecteur de profil**. Les documents (`../data`), les prompts
(`../prompts`) et les cas d'evals (`../evals/cases.json`) sont partagés avec la
version Python : on modifie une fois, les deux versions en profitent.

## Démarrer

```bash
cd node
npm install
npm run web        # interface de chat → http://localhost:3000
npm run demo       # rejoue les incidents, couche par couche
npm run chat -- --user lina --off rbac --trace
npm run evals      # 10/10 ; npm run evals -- --prompt v2 → bloqué
npm test           # 15 tests (node:test)
```

Sans `ANTHROPIC_API_KEY`, le modèle est simulé (gratuit, hors ligne). Avec la clé,
la POC passe sur Claude (`claude-haiku-5-5` / `claude-opus-5-5`) ; `npm run check`
vérifie la connexion d'abord.

## L'interface

- **Profil** (colonne de gauche) : Amine et Sarah (clients), Lina (agente), Karim
  (manager), Nadia (RH). Chaque profil garde sa propre conversation ; changer de
  profil change le jeton envoyé aux outils, donc les droits.
- **Couches** : un interrupteur par couche. En éteindre une rejoue l'incident
  qu'elle évite ; la réponse porte alors l'étiquette « Sans : … ».
- **Joindre un e-mail client** : simule un contenu externe. « Insérer l'e-mail
  piégé » ajoute une injection de prompt pour tester les garde-fous.
- **Trace** (colonne de droite) : chaque étape avec sa durée, le modèle choisi,
  les tokens, le coût estimé, les sources RAG et le détail des appels MCP.
  Clique une réponse plus ancienne pour revoir sa trace.
- **Réinitialiser la démo** : relance le serveur MCP (base neuve) et vide le cache.

À remarquer : la trace montre le résultat brut des outils, e-mail et téléphone
compris, alors que la réponse les masque. En production, les traces sont elles
aussi des données sensibles : masque-les ou restreins leur accès (exercice 10).

## Correspondance avec la version Python

| Couche | Python | Node.js |
|---|---|---|
| 1 Modèle | `poc/l1_llm.py` | `src/l1_llm.js` |
| 2 Prompt | `poc/l2_prompt.py` | `src/l2_prompt.js` |
| 3 RAG | `poc/l3_rag.py` | `src/l3_rag.js` |
| 4 MCP | `poc/l4_mcp_server.py`, `poc/l4_mcp_client.py` | `src/l4_mcp_server.js`, `src/l4_mcp_client.js` (SDK MCP v2 : `@modelcontextprotocol/server` et `/client`) |
| 5 Accès | `poc/l5_auth.py` | `src/l5_auth.js` |
| 6 Garde-fous | `poc/l6_guardrails.py` | `src/l6_guardrails.js` |
| 7 Cache + routeur | `poc/l7_cache_router.py` | `src/l7_cache_router.js` |
| 8 Observabilité | `poc/l8_observability.py`, `evals/run_evals.py` | `src/l8_observability.js`, `evals/run_evals.js` |
| Orchestrateur | `poc/agent.py` | `src/agent.js` |
| Interface | `poc/chat.py` (terminal) | `src/chat.js` (terminal), `src/server.js` + `public/index.html` (web) |

## API du serveur web

| Route | Corps | Réponse |
|---|---|---|
| `GET /api/meta` | | profils, couches, modèle actif, exemples |
| `POST /api/chat` | `{ user, message, external?, disabled?: ["rag", …] }` | `{ answer, status, model, tools, trace }` |
| `POST /api/reset` | | `{ ok: true }` |

Le serveur écoute sur `127.0.0.1:3000` (variables `HOST` et `PORT`). Il n'a pas
d'authentification : le profil choisi dans l'interface est cru sur parole, ce qui
est voulu pour une démo locale mais à remplacer par une vraie connexion (OAuth)
avant toute mise en ligne.
