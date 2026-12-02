import test from 'node:test';
import assert from 'node:assert/strict';
import { psQuote } from '../src/ffmpeg.js';
import { DiscordBot } from '../src/discord/bot.js';
import { normalizeSettings } from '../src/discord/logic.js';

test('psQuote : les apostrophes d\'un chemin Windows sont doublées pour PowerShell', () => {
  assert.equal(psQuote(String.raw`C:\Users\O'Brien\Temp\x.zip`), String.raw`C:\Users\O''Brien\Temp\x.zip`);
  assert.equal(psQuote(String.raw`C:\sans\apostrophe`), String.raw`C:\sans\apostrophe`);
});

test('bot : stop() pendant l\'attente puis nouveau start() ne crée qu\'un seul client Discord', async () => {
  process.env.SSB_STARTUP_JITTER = '0.15';
  try {
    const settings = {
      get: () => normalizeSettings({ modules: { discord: true }, discord: { userId: '11111', voiceChannelId: '22222', logChannelId: '33333' } }),
      hasToken: async () => true,
      getToken: async () => 'x',
    };
    const bot = new DiscordBot({ obs: { connected: false }, settings, confirm: {} });
    let built = 0;
    bot._buildClient = () => { built++; return { login: async () => {}, destroy: async () => {} }; };
    const first = bot.start({ forced: false });
    await new Promise((r) => setTimeout(r, 40));
    // équivalent de stop() puis d'un nouveau tick du planificateur pendant l'attente
    bot.running = false; bot._connecting = false;
    const second = bot.start({ forced: false });
    const [r1, r2] = await Promise.all([first, second]);
    assert.equal(r1.ok, false);
    assert.equal(r2.ok, true);
    assert.equal(built, 1);
  } finally {
    delete process.env.SSB_STARTUP_JITTER;
  }
});
