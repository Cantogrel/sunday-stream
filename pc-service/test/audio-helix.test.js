import test from 'node:test';
import assert from 'node:assert/strict';
import { PcmPlayer } from '../src/audio/pcmPlayer.js';
import { HelixClient } from '../src/twitch/helix.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('PcmPlayer : start() lancé pendant un stop() attend sa fin (pas de micro muet)', async () => {
  const p = new PcmPlayer({ deviceLabelMatch: 'x' });
  const events = [];
  p.ctx = { close: async () => { events.push('close-begin'); await wait(30); events.push('close-end'); } };
  p._start = async () => { events.push(`start(ctx=${p.ctx ? 'ancien' : 'null'})`); p.ctx = { close: async () => {} }; };
  const stopping = p.stop();
  const starting = p.start();
  await Promise.all([stopping, starting]);
  assert.deepEqual(events, ['close-begin', 'close-end', 'start(ctx=null)']);
  assert.ok(p.ctx, 'un nouveau contexte est bien ouvert');
});

test('PcmPlayer : une erreur de start() ne bloque pas les opérations suivantes', async () => {
  const p = new PcmPlayer({ deviceLabelMatch: 'x' });
  p._start = async () => { throw new Error('pas de périphérique'); };
  await assert.rejects(p.start(), /pas de périphérique/);
  p._stop = async () => 'ok';
  assert.equal(await p.stop(), 'ok');
});

test('Helix : un identifiant de message vide ou invalide est refusé avant tout appel', async () => {
  let called = 0;
  const h = new HelixClient({ clientId: 'c', tokenManager: {} });
  h._request = async () => { called++; };
  for (const bad of ['', undefined, null, 'abc', '../x', 42]) await assert.rejects(h.deleteChatMessage(bad), /identifiant de message invalide/);
  await h.deleteChatMessage('0c3fd1a4-8a41-4a3b-9d55-1e7b6f0a1c22');
  assert.equal(called, 1);
});
