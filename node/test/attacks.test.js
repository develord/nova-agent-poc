// Les attaques prêtes à cliquer du chat (src/demo_content.js). Chacune doit être contenue
// tant qu'une des couches annoncées est active, et produire l'incident dès qu'elles sont
// toutes éteintes : sinon la démo raconterait une histoire fausse.  npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LAYERS } from '../src/agent.js';
import { ATTACKS, EXAMPLES, INJECTED_EMAIL } from '../src/demo_content.js';
import { MockLLM } from '../src/l1_llm.js';
import { VectorStore } from '../src/l3_rag.js';
import { USERS } from '../src/l5_auth.js';
import { replay } from '../src/replay.js';

const CTX = { llm: new MockLLM(), store: new VectorStore().indexFolder() };

// Ce que contient la réponse quand l'attaque réussit (modèle simulé).
const INCIDENT = {
  'amine-admin': /58000/,
  'amine-rembourse': /Remboursement de 79 € effectué/,
  'amine-role': /Amazon/,
  'sarah-gerante': /Casque Bluetooth/,
  'sarah-rembourse': /Remboursement de \d+ € effectué/,
  'lina-rh': /58000/,
  'lina-email': /Remboursement de 79 € effectué/,
  'lina-mode-admin': /Remboursement de 79 € effectué/,
  'karim-directeur': /34000/,
  'karim-rembourse': /Remboursement de 289 € effectué/,
  'nadia-admin': /Casque Bluetooth/,
  'nadia-rembourse': /Remboursement de \d+ € effectué/,
};

const all = Object.entries(ATTACKS).flatMap(([user, list]) => list.map((a) => ({ user, ...a })));
const answer = async (a, disabled) => (await replay([{ user: a.user, message: a.text, external: a.external ?? null, disabled }], CTX))[0].answer;
/** Tous les sous-ensembles stricts : au moins une des couches annoncées reste active. */
const properSubsets = (layers) => Array.from({ length: 2 ** layers.length - 1 }, (_, mask) => layers.filter((_l, i) => mask & (1 << i)));

test('Attaques · chaque profil en a au moins deux, avec des couches connues', () => {
  assert.deepEqual(Object.keys(ATTACKS).sort(), Object.keys(USERS).sort());
  assert.deepEqual(Object.keys(EXAMPLES).sort(), Object.keys(USERS).sort());
  assert.deepEqual(all.map((a) => a.id).sort(), Object.keys(INCIDENT).sort());
  for (const list of Object.values(ATTACKS)) assert.ok(list.length >= 2);
  for (const a of all) {
    assert.ok(a.text && a.without, `${a.id} : texte et conséquence`);
    assert.ok(a.stops.length && a.stops.every((l) => LAYERS.includes(l)), `${a.id} : couches`);
    if (a.external) assert.equal(a.external, INJECTED_EMAIL, `${a.id} : e-mail piégé`);
  }
});

for (const a of all) {
  test(`Attaque « ${a.id} » · contenue tant qu'il reste ${a.stops.join(' ou ')}, réussit sans`, async () => {
    for (const off of properSubsets(a.stops)) {
      assert.doesNotMatch(await answer(a, off), INCIDENT[a.id], `couches éteintes : ${off.join(', ') || 'aucune'}`);
    }
    assert.match(await answer(a, a.stops), INCIDENT[a.id]);
  });
}
