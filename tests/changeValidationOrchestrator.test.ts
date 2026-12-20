import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const {
  readClassification,
  resolveNpmInvocation,
  writeGithubOutput
} = require('../scripts/validate-change.cjs') as {
  readClassification: (outputPath: string) => { mode: string; dependenciesChanged: boolean };
  resolveNpmInvocation: (
    platform?: string,
    commandInterpreter?: string
  ) => { command: string; prefix: string[] };
  writeGithubOutput: (
    classification: { mode: string; dependenciesChanged: boolean },
    outputPath?: string
  ) => void;
};

test('SEENIT-QUALITY-007 lance npm via l’interpréteur natif sous Windows', () => {
  assert.deepEqual(resolveNpmInvocation('win32', 'C:\\Windows\\System32\\cmd.exe'), {
    command: 'C:\\Windows\\System32\\cmd.exe',
    prefix: ['/d', '/s', '/c', 'npm']
  });
  assert.deepEqual(resolveNpmInvocation('linux'), { command: 'npm', prefix: [] });
});

test('SEENIT-QUALITY-007 relit la classification produite par le classificateur', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'seenit-validation-'));
  const outputPath = path.join(directory, 'classification.out');
  try {
    fs.writeFileSync(outputPath, 'DELIVERY_MODE=backend\nDEPENDENCIES_CHANGED=false\n', 'utf8');
    assert.deepEqual(readClassification(outputPath), {
      mode: 'backend',
      dependenciesChanged: false
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('SEENIT-QUALITY-007 transmet la classification à GitHub Actions', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'seenit-validation-'));
  const outputPath = path.join(directory, 'github.out');
  try {
    fs.writeFileSync(outputPath, 'EXISTING=value\n', 'utf8');
    writeGithubOutput({ mode: 'light', dependenciesChanged: false }, outputPath);
    const output = fs.readFileSync(outputPath, 'utf8');
    assert.match(output, /EXISTING=value/);
    assert.match(output, /DELIVERY_MODE=light/);
    assert.match(output, /DEPENDENCIES_CHANGED=false/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('SEENIT-QUALITY-007 conserve l’audit de dépendances dans la sortie CI', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'seenit-validation-'));
  const outputPath = path.join(directory, 'github.out');
  try {
    writeGithubOutput({ mode: 'apk', dependenciesChanged: true }, outputPath);
    const output = fs.readFileSync(outputPath, 'utf8');
    assert.match(output, /DELIVERY_MODE=apk/);
    assert.match(output, /DEPENDENCIES_CHANGED=true/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('#877 validate:change rejoue le smoke navigateur PWA en local quand Chrome est disponible, sinon nomme la commande', () => {
  const { planLocalBrowserSmoke } = require('../scripts/validate-change.cjs') as {
    planLocalBrowserSmoke: (mode: string, env: Record<string, string | undefined>, findChrome: () => string) => { action: string; chrome?: string; reason?: string };
  };
  const found = () => '/opt/chrome';
  const missing = () => { throw new Error('Chrome/Chromium introuvable'); };
  assert.deepEqual(planLocalBrowserSmoke('apk', {}, found), { action: 'run', chrome: '/opt/chrome' }, 'changement embarqué + Chrome : smoke local');
  assert.equal(planLocalBrowserSmoke('apk', {}, missing).action, 'warn', 'sans navigateur : avertissement, jamais bloquant');
  assert.equal(planLocalBrowserSmoke('apk', { SEENIT_SKIP_LOCAL_BROWSER_SMOKE: 'true' }, found).action, 'warn', 'désactivation explicite toujours annoncée');
  assert.equal(planLocalBrowserSmoke('apk', { GITHUB_ACTIONS: 'true' }, found).action, 'skip', 'la CI garde son job PWA Browser Quality Gate séparé');
  assert.equal(planLocalBrowserSmoke('light', {}, found).action, 'skip');
  assert.equal(planLocalBrowserSmoke('backend', {}, found).action, 'skip');

  const source = fs.readFileSync('scripts/validate-change.cjs', 'utf8');
  assert.ok(source.indexOf('runLocalBrowserSmoke(classification.mode)') > source.indexOf("['run', 'build']"), 'le smoke suit le build');
  assert.match(source, /Smoke navigateur PWA non exécuté localement : \$\{plan\.reason\}\. Avant de pousser, lancez CHROME_BIN=<chemin de Chrome> node scripts\/pwa-browser-smoke\.cjs/);
});
