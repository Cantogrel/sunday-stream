import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { DeviceStore, NONCE_RE, helloProof } from '../src/devices.js';

test('helloProof : même valeur que le calcul côté téléphone (HMAC-SHA256, clé = SHA-256 hex du token)', () => {
  const token = 'abc123';
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const nonce = '0123456789abcdef0123456789abcdef';
  assert.equal(helloProof(tokenHash, nonce), createHmac('sha256', tokenHash).update(nonce).digest('hex'));
});

test('DeviceStore.proofs : une preuve par téléphone jumelé, plus une pour l\'ancien token partagé', () => {
  const store = new DeviceStore();
  store.devices = [{ tokenHash: 'h1' }, { tokenHash: 'h2' }];
  const nonce = 'f'.repeat(32);
  assert.equal(store.proofs(nonce).length, 2);
  assert.equal(store.proofs(nonce, 'partage').length, 3);
  assert.ok(store.proofs(nonce).includes(helloProof('h1', nonce)));
});

test('NONCE_RE : hexadécimal de 16 à 64 caractères seulement', () => {
  assert.ok(NONCE_RE.test('a'.repeat(16)) && NONCE_RE.test('0'.repeat(64)));
  for (const bad of ['', 'xyz', 'a'.repeat(15), 'a'.repeat(65), 'A'.repeat(32)]) assert.ok(!NONCE_RE.test(bad), bad);
});

test('helloProof : identique au calcul WebCrypto de l\'app Android (crypto.subtle, même encodage)', async () => {
  const enc = new TextEncoder();
  const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const token = 'token-de-test';
  const nonce = 'abcdef0123456789abcdef0123456789';
  const tokenHash = hex(await crypto.subtle.digest('SHA-256', enc.encode(token)));
  const key = await crypto.subtle.importKey('raw', enc.encode(tokenHash), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const phone = hex(await crypto.subtle.sign('HMAC', key, enc.encode(nonce)));
  assert.equal(phone, helloProof(createHash('sha256').update(token).digest('hex'), nonce));
});
