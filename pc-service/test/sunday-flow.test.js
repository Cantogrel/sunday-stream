import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Recette « dimanche soir » sans Discord, OBS ni fenêtre réels : le vrai bot, la vraie boîte de
// confirmation, le vrai serveur HTTP (mêmes routes et mêmes contrôles Origin que la page /confirm),
// le vrai lanceur d'OBS (remplacé par node.exe pour ne rien ouvrir). Le dossier de données et
// OBS_PATH sont fixés AVANT tout import du service.
const dir = mkdtempSync(join(tmpdir(), 'sunday-flow-'));
// .env vide : sans lui le service copierait celui du dépôt (jetons réels) dans le dossier temporaire.
writeFileSync(join(dir, '.env'), '');
process.env.SUNDAY_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));
process.env.OBS_PATH = process.execPath;
const { createDiscordModules } = await import('../src/discord/index.js');
const { createStaticServer } = await import('../src/staticServer.js');

function fakeObs() {
  const obs = Object.assign(new EventEmitter(), {
    connected: false,
    streaming: false,
    calls: [],
    isStreaming: async () => obs.streaming,
    isRecording: async () => false,
    startRecord: async () => { obs.calls.push('startRecord'); },
    startStream: async () => { obs.calls.push('startStream'); obs.streaming = true; },
    switchScene: async (name) => { obs.calls.push(`scene:${name}`); },
    replayBufferActive: async () => false,
  });
  return obs;
}

async function scene(choice, { connectAfterMs = null } = {}) {
  const obs = fakeObs();
  const discord = createDiscordModules({ obs });
  discord.settings.update({ modules: { discord: true }, discord: { userId: '244185774340308992', voiceChannelId: '1153373973032218749' } });
  discord.bot.now = () => new Date(2026, 11, 6, 21, 0, 0); // dimanche 21 h, dans la plage 20-23 h
  const server = createStaticServer({ discord, identity: { id: 'x', name: 'x' }, service: { version: 't' }, devices: {}, setup: { handle: async () => null }, getStatus: () => ({}) });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const member = { id: '244185774340308992', displayName: 'Mathieu' };
    const voice = bot_event(member);
    const voiceTask = discord.bot._onVoice(voice.before, voice.after);

    // La page /confirm interroge le service jusqu'à voir la demande, puis renvoie le choix : même Origin que la vraie page.
    let pending = { id: null };
    for (let i = 0; i < 50 && !pending.id; i++) {
      pending = await (await fetch(`${base}/api/discord/confirm`, { headers: { Origin: base } })).json();
      if (!pending.id) await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(pending.id, 'la demande de confirmation est visible par la page');
    const request = JSON.parse(readFileSync(join(dir, 'confirm-request.json'), 'utf8'));
    assert.equal(request.id, pending.id, 'l\'app Windows reçoit la même demande (confirm-request.json)');
    if (connectAfterMs != null) setTimeout(() => { obs.connected = true; }, connectAfterMs);
    const answer = await fetch(`${base}/api/discord/confirm`, { method: 'POST', headers: { Origin: base }, body: JSON.stringify({ id: pending.id, choice }) });
    assert.equal(answer.status, 200);
    assert.deepEqual(await answer.json(), { ok: true });
    await voiceTask;
    return { obs, bot: discord.bot, logs: discord.bot.logLines.join('\n') };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const bot_event = (member) => ({
  before: { member, channelId: null },
  after: { member, channelId: '1153373973032218749' },
});

test('dimanche : « Juste ouvrir OBS » lance OBS et attend qu\'il réponde', async () => {
  const { obs, logs } = await scene(1, { connectAfterMs: 400 });
  assert.match(logs, /Fenêtre « Lancer le stream \? » demandée/);
  assert.match(logs, /Choix reçu de la fenêtre : juste ouvrir OBS/);
  assert.match(logs, /OBS lancé \(/);
  assert.match(logs, /OBS prêt/);
  assert.deepEqual(obs.calls, [], 'on n\'a PAS lancé le stream');
});

test('dimanche : « Lancer le stream » démarre le stream sur la scène de départ et l\'enregistrement', async () => {
  // OBS déjà connecté au moment du choix : pas d'attente de lancement.
  const { obs, bot, logs } = await scene(0, { connectAfterMs: 0 });
  assert.match(logs, /Choix reçu de la fenêtre : lancer le stream/);
  assert.deepEqual(obs.calls.slice(0, 2), ['scene:Démarrage', 'startStream']);
  assert.ok(obs.calls.includes('startRecord'), 'l\'enregistrement suit le stream (réglage par défaut)');
  assert.equal(bot.iLaunchedStream, true);
});

test('dimanche : « Non » ne lance rien', async () => {
  const { obs, bot, logs } = await scene(2);
  assert.match(logs, /Stream refusé/);
  assert.deepEqual(obs.calls, []);
  assert.equal(bot.stopAskingTonight, false);
});

test('dimanche : « Non, plus ce soir » coupe les rappels', async () => {
  const { bot, logs } = await scene(3);
  assert.match(logs, /Plus de rappel ce soir/);
  assert.equal(bot.stopAskingTonight, true);
});

test('dimanche : un autre site ne peut pas répondre à la place de la fenêtre (CSRF)', async () => {
  const obs = fakeObs();
  const discord = createDiscordModules({ obs });
  discord.settings.update({ modules: { discord: true }, discord: { userId: '244185774340308992', voiceChannelId: '1153373973032218749' } });
  const server = createStaticServer({ discord, identity: { id: 'x', name: 'x' }, service: { version: 't' }, devices: {}, setup: { handle: async () => null }, getStatus: () => ({}) });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const asking = discord.confirm.ask(5000);
    const r = await fetch(`${base}/api/discord/confirm`, { method: 'POST', headers: { Origin: 'http://evil.example' }, body: JSON.stringify({ choice: 0 }) });
    assert.equal(r.status, 403);
    assert.equal(discord.confirm.open, true, 'la demande reste ouverte');
    discord.confirm.answer(null, 2);
    assert.equal(await asking, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
