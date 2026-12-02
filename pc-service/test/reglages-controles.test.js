import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSettings } from '../src/discord/logic.js';
import { slashDecision } from '../src/discord/clips.js';
import { FFMPEG_SHA256, FFMPEG_VERSION } from '../src/ffmpeg.js';
import { TokenManager } from '../src/twitch/tokenManager.js';

test('réglages : arrêt du live coupe tout par défaut, chaque coupure est paramétrable', () => {
  const d = normalizeSettings({});
  assert.equal(d.stream.stopRecordWithStream, true);
  assert.equal(d.stream.stopReplayWithStream, true);
  const s = normalizeSettings({ stream: { stopRecordWithStream: false, stopReplayWithStream: false } });
  assert.equal(s.stream.stopRecordWithStream, false);
  assert.equal(s.stream.stopReplayWithStream, false);
});

test('réglages /clip : valeurs par défaut et assainissement', () => {
  const d = normalizeSettings({});
  assert.deepEqual(d.clips.slashUserIds, []);
  assert.equal(d.clips.slashCooldownSeconds, 60);
  const s = normalizeSettings({ clips: { slashUserIds: ['244185774340308992', 'abc', '244185774340308992', ''], slashCooldownSeconds: -5 } });
  assert.deepEqual(s.clips.slashUserIds, ['244185774340308992']);
  assert.equal(s.clips.slashCooldownSeconds, 60);
  assert.equal(normalizeSettings({ clips: { slashCooldownSeconds: 0 } }).clips.slashCooldownSeconds, 0);
});

test('/clip : liste d\'autorisés et délai entre deux clips d\'un même membre', () => {
  const open = { slashUserIds: [], slashCooldownSeconds: 60 };
  assert.equal(slashDecision({ cfg: open, userId: 'u1', last: undefined, now: 1_000_000 }).ok, true);
  const tooSoon = slashDecision({ cfg: open, userId: 'u1', last: 1_000_000 - 20_000, now: 1_000_000 });
  assert.equal(tooSoon.ok, false);
  assert.match(tooSoon.message, /40 s/);
  assert.equal(slashDecision({ cfg: open, userId: 'u1', last: 1_000_000 - 61_000, now: 1_000_000 }).ok, true);
  assert.equal(slashDecision({ cfg: { ...open, slashCooldownSeconds: 0 }, userId: 'u1', last: 999_999, now: 1_000_000 }).ok, true);
  const restricted = { slashUserIds: ['u2'], slashCooldownSeconds: 0 };
  assert.equal(slashDecision({ cfg: restricted, userId: 'u1', now: 1 }).ok, false);
  assert.equal(slashDecision({ cfg: restricted, userId: 'u2', now: 1 }).ok, true);
});

test('ffmpeg : version et empreinte épinglées', () => {
  assert.match(FFMPEG_VERSION, /^\d+\.\d+(\.\d+)?$/);
  assert.match(FFMPEG_SHA256, /^[0-9a-f]{64}$/);
});

test('TokenManager : stop() empêche tout réarmement, de nouveaux jetons le réautorisent', () => {
  const tm = new TokenManager({ clientId: 'c' });
  tm.stop();
  tm._arm(5);
  assert.ok(!tm._timer);
  tm.setTokens({ accessToken: 'a', refreshToken: 'r' });
  tm.refresh = async () => {};
  tm._arm(1_000_000);
  assert.ok(tm._timer);
  tm.stop();
});
