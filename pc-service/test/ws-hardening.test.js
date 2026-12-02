import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { LocalWsServer, tokenMatches } from '../src/wsServer.js';

test('tokenMatches : égalité stricte, types non chaîne refusés', () => {
  assert.equal(tokenMatches('abc', 'abc'), true);
  assert.equal(tokenMatches('abc', 'abd'), false);
  assert.equal(tokenMatches('', 'abc'), false);
  for (const bad of [undefined, null, 5, {}, ['abc']]) assert.equal(tokenMatches(bad, 'abc'), false);
});

async function start() {
  const emitter = () => Object.assign(new EventEmitter(), { status: () => ({}), value: {}, getHistory: () => [] });
  const server = new LocalWsServer({
    port: 0, token: 'tok', obs: emitter(), chat: emitter(), viewers: emitter(), updater: emitter(), twitch: {},
    pcmPlayer: {}, service: { version: 't' }, devices: { verify: () => null }, identity: { id: 'x', name: 'x' }, setup: {}, discord: null,
  });
  await server.start();
  return { server, url: `ws://127.0.0.1:${server.httpServer.address().port}` };
}
const closeCode = (ws) => new Promise((resolve) => ws.on('close', (code) => resolve(code)));

test('un message de plus de 1 Mio ferme la connexion (1009)', async () => {
  const { server, url } = await start();
  try {
    const ws = new WebSocket(url);
    await new Promise((r) => ws.on('open', r));
    const closed = closeCode(ws);
    ws.send('x'.repeat(2 * 1024 * 1024));
    assert.equal(await closed, 1009);
  } finally {
    server.wss.close(); server.httpServer.close();
  }
});

test('au-delà de 20 connexions non authentifiées, la suivante est refusée (1013)', async () => {
  const { server, url } = await start();
  const sockets = [];
  try {
    for (let i = 0; i < 20; i++) {
      const ws = new WebSocket(url);
      await new Promise((r) => ws.on('open', r));
      sockets.push(ws);
    }
    const extra = new WebSocket(url);
    assert.equal(await closeCode(extra), 1013);
  } finally {
    sockets.forEach((s) => s.terminate());
    server.wss.close(); server.httpServer.close();
  }
});
