import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { TwitchChat } from '../src/twitch/irc.js';
import { TokenManager } from '../src/twitch/tokenManager.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('refresh automatique échoué (réseau) : nouvel essai, jusqu\'à réussite', async () => {
  const tm = new TokenManager({ clientId: 'c' });
  tm.retryMs = 5;
  let calls = 0;
  tm.refresh = async () => { calls++; if (calls < 3) throw new Error('réseau coupé'); };
  tm._arm(5);
  await wait(120);
  assert.equal(calls, 3);
  tm.stop();
});

test('refresh automatique refusé (fatalAuth) : pas de nouvel essai', async () => {
  const tm = new TokenManager({ clientId: 'c' });
  tm.retryMs = 5;
  let calls = 0;
  tm.refresh = async () => { calls++; throw Object.assign(new Error('refus'), { fatalAuth: true }); };
  tm._arm(5);
  await wait(80);
  assert.equal(calls, 1);
  tm.stop();
});

test('IRC : la reconnexion après refresh de jeton est retentée', async () => {
  const chat = new TwitchChat({ channelLogin: 'x', tokenManager: new EventEmitter() });
  chat.client = { disconnect: async () => {} };
  chat.reconnectDelayMs = 1;
  let n = 0;
  chat.connect = async () => { n++; if (n < 3) throw new Error('réseau'); };
  await chat._reconnectWithFreshToken();
  assert.equal(n, 3);
  assert.equal(chat._reconnecting, false);
});

test('IRC : abandon après le nombre maximal d\'essais, sans exception ni reconnexions parallèles', async () => {
  const chat = new TwitchChat({ channelLogin: 'x', tokenManager: new EventEmitter() });
  chat.client = { disconnect: async () => {} };
  chat.reconnectDelayMs = 1;
  chat.maxReconnectAttempts = 3;
  let n = 0;
  chat.connect = async () => { n++; throw new Error('réseau'); };
  await Promise.all([chat._reconnectWithFreshToken(), chat._reconnectWithFreshToken()]);
  assert.equal(n, 3);
});
