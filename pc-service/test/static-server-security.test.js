import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStaticServer } from '../src/staticServer.js';

async function withServer(fn) {
  let shutdowns = 0;
  const server = createStaticServer({
    identity: { id: 'x', name: 'x' },
    service: { version: 't' },
    devices: {},
    getStatus: () => ({ ok: true }),
    shutdown: () => { shutdowns++; },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base, () => shutdowns);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('un pourcentage mal formé donne un 404 et le serveur reste vivant', async () => {
  await withServer(async (base) => {
    // fetch normalise l'URL : on passe par une requête brute pour envoyer « /% » tel quel.
    const { request } = await import('node:http');
    const status = await new Promise((resolve, reject) => {
      const req = request(`${base}/`, { path: '/%', method: 'GET' }, (res) => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject);
      req.end();
    });
    assert.equal(status, 404);
    assert.equal((await fetch(`${base}/hello`)).status, 200);
  });
});

test('une route inexistante sous /api/devices/ mal encodée ne plante pas', async () => {
  await withServer(async (base) => {
    const { request } = await import('node:http');
    const status = await new Promise((resolve, reject) => {
      const req = request(`${base}/`, { path: '/api/devices/%', method: 'GET' }, (res) => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject);
      req.end();
    });
    assert.ok([404, 500].includes(status));
    assert.equal((await fetch(`${base}/hello`)).status, 200);
  });
});

test('CSRF : un POST /api/shutdown venu d\'un autre site est refusé', async () => {
  await withServer(async (base, shutdowns) => {
    const r = await fetch(`${base}/api/shutdown`, { method: 'POST', headers: { Origin: 'http://evil.example', 'Content-Type': 'text/plain' }, body: '{}' });
    assert.equal(r.status, 403);
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(shutdowns(), 0);
  });
});

test('une requête sans Origin (app Windows) ou avec Origin locale reste acceptée', async () => {
  await withServer(async (base, shutdowns) => {
    assert.equal((await fetch(`${base}/api/status`, { headers: { Origin: 'http://127.0.0.1:8765' } })).status, 200);
    assert.equal((await fetch(`${base}/api/status`, { headers: { Origin: 'null' } })).status, 403);
    assert.equal((await fetch(`${base}/api/shutdown`, { method: 'POST', body: '{}' })).status, 200);
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(shutdowns(), 1);
  });
});

test('les pages servies portent une CSP anti-intégration et nosniff', async () => {
  await withServer(async (base) => {
    const r = await fetch(`${base}/desktop`);
    assert.match(r.headers.get('content-security-policy') || '', /frame-ancestors 'self'/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  });
});

test('/hello : preuve d\'identité par nonce, réponse inchangée sans nonce', async () => {
  const { createHash, createHmac } = await import('node:crypto');
  const { config } = await import('../src/config.js');
  const token = 'tok-appareil-1';
  const tokenHash = createHash('sha256').update(token).digest('hex');
  let server;
  const devices = { proofs: (nonce, shared) => [tokenHash, createHash('sha256').update(shared).digest('hex')].map((k) => createHmac('sha256', k).update(nonce).digest('hex')) };
  server = (await import('../src/staticServer.js')).createStaticServer({ identity: { id: 'x', name: 'x' }, service: { version: 't' }, devices, getStatus: () => ({}) });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const plain = await (await fetch(`${base}/hello`)).json();
    assert.equal(plain.app, 'couch-stream');
    assert.equal(plain.proofs, undefined);
    const nonce = 'a'.repeat(32);
    const withProof = await (await fetch(`${base}/hello?nonce=${nonce}`)).json();
    assert.ok(withProof.proofs.includes(createHmac('sha256', tokenHash).update(nonce).digest('hex')));
    assert.equal((await (await fetch(`${base}/hello?nonce=pas-hex`)).json()).proofs, undefined);
    assert.ok(config.localWs.token); // le jeton partagé existe (preuve héritée pour l'ancien jumelage)
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
