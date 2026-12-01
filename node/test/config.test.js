// La configuration lit la clé d'API dans un fichier local (.env ou claude.txt) sans
// écraser l'environnement.  npm test
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const CONFIG = new URL('../src/config.js', import.meta.url).href;
const PRINT = `import(${JSON.stringify(CONFIG)}).then((c) => console.log(c.BACKEND + '|' + (process.env.ANTHROPIC_API_KEY ?? '')))`;

/** BACKEND est figé au chargement de config.js : chaque cas tourne dans un processus à part.
 *  POC_ENV_FILE et POC_KEY_FILE pointent vers un dossier temporaire, et la clé comme le choix
 *  du vrai environnement sont retirés : les vrais fichiers du dépôt ne sont jamais lus ici. */
function backendWith({ env = null, key = null } = {}, extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-env-'));
  if (env != null) fs.writeFileSync(path.join(dir, '.env'), env);
  if (key != null) fs.writeFileSync(path.join(dir, 'claude.txt'), key);
  const base = { ...process.env, POC_ENV_FILE: path.join(dir, '.env'), POC_KEY_FILE: path.join(dir, 'claude.txt') };
  delete base.ANTHROPIC_API_KEY;
  delete base.POC_BACKEND;
  try {
    return execFileSync(process.execPath, ['-e', PRINT], { env: { ...base, ...extraEnv }, encoding: 'utf8' }).trim();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('Config · sans fichier ni variable : modèle simulé', () => {
  assert.equal(backendWith(), 'mock|');
});
test('Config · une clé dans le fichier .env fait passer sur Claude', () => {
  assert.equal(backendWith({ env: 'ANTHROPIC_API_KEY=cle-de-test\n' }), 'claude|cle-de-test');
});
test('Config · un fichier .env écrit sous Windows (BOM, fins de ligne CRLF) est lu', () => {
  assert.equal(backendWith({ env: '﻿ANTHROPIC_API_KEY=cle-de-test\r\nPOC_PROMPT=v1\r\n' }), 'claude|cle-de-test');
});
test('Config · claude.txt : la clé seule, ou précédée d\'une ligne de note', () => {
  assert.equal(backendWith({ key: 'sk-ant-test-0001' }), 'claude|sk-ant-test-0001');
  assert.equal(backendWith({ key: '﻿token claude de test\r\nsk-ant-test-0002\r\n' }), 'claude|sk-ant-test-0002');
  assert.equal(backendWith({ key: '  cle-sans-prefixe-connu \n' }), 'claude|cle-sans-prefixe-connu');
  assert.equal(backendWith({ key: '\n' }), 'mock|');
});
test("Config · l'environnement l'emporte sur les fichiers, et .env sur claude.txt", () => {
  assert.equal(backendWith({ env: 'ANTHROPIC_API_KEY=cle-du-fichier\n' }, { ANTHROPIC_API_KEY: 'cle-env' }), 'claude|cle-env');
  assert.equal(backendWith({ key: 'sk-ant-test-0003' }, { ANTHROPIC_API_KEY: 'cle-env' }), 'claude|cle-env');
  assert.equal(backendWith({ key: 'sk-ant-test-0004' }, { POC_BACKEND: 'mock' }), 'mock|sk-ant-test-0004');
  assert.equal(backendWith({ env: 'ANTHROPIC_API_KEY=cle-env-fichier\n', key: 'sk-ant-test-0005' }), 'claude|cle-env-fichier');
});
