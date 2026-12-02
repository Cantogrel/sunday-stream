import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const run = (code) => spawnSync(process.execPath, ['--input-type=module', '-e', `import './src/logging.js'; ${code}`], { encoding: 'utf8' });

test('chaque ligne est horodatée et la cause d\'arrêt est journalisée', () => {
  const r = run("console.log('bonjour'); process.exit(3);");
  assert.match(r.stdout, /^\[\d\d\/\d\d \d\d:\d\d:\d\d\] bonjour/m);
  assert.match(r.stderr, /arrêt du processus \(code 3, cause non signalée\)/);
});

test('une exception non interceptée est tracée avec sa pile', () => {
  const r = run("setTimeout(() => { throw new Error('boum'); }, 1);");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /exception non interceptée : Error: boum/);
  assert.match(r.stderr, /cause : exception non interceptée/);
});

test('une promesse rejetée non interceptée est tracée sans arrêter le service', () => {
  const r = run("Promise.reject(new Error('rejet'));");
  assert.equal(r.status, 0);
  assert.match(r.stderr, /promesse rejetée non interceptée : Error: rejet/);
});
