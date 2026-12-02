import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { EmbedBuilder } from 'discord.js';

const dataDir = mkdtempSync(join(tmpdir(), 'ss-lib-'));
process.env.SUNDAY_DATA_DIR = dataDir;
after(() => rmSync(dataDir, { recursive: true, force: true }));
const { ClipsModule, CLIPS_DIR } = await import('../src/discord/clips.js');
const { DiscordBot } = await import('../src/discord/bot.js');
const { normalizeSettings } = await import('../src/discord/logic.js');
const { clipFooter } = await import('../src/discord/logic.js');
const { createStaticServer } = await import('../src/staticServer.js');

const ID = '1182233098474238013';
const settings = { get: () => normalizeSettings({ modules: { discord: true, clips: true }, discord: { userId: '11111', voiceChannelId: '2', clipsChannelId: '44444' } }), hasToken: async () => true, getToken: async () => 'x' };

function setup({ fetchMessage, ffmpeg = null } = {}) {
  const obs = Object.assign(new EventEmitter(), { connected: true, streaming: true });
  const bot = new DiscordBot({ obs, settings, confirm: {} });
  bot.ready = true;
  const deleted = [];
  const channel = { id: '44444', guildId: '9', messages: { fetch: fetchMessage ?? (async () => { throw Object.assign(new Error('x'), { code: 10008 }); }), delete: async (id) => deleted.push(id) } };
  bot.client = { user: { id: 'BOT' }, channels: { fetch: async () => channel } };
  return { clips: new ClipsModule({ obs, bot, settings, ffmpeg, postRoll: null }), deleted, bot };
}

mkdirSync(CLIPS_DIR, { recursive: true });
writeFileSync(join(CLIPS_DIR, `${ID}.mp4`), '0123456789');
writeFileSync(join(CLIPS_DIR, 'notes.txt'), 'ignoré');

test('la bibliothèque ne liste que les fichiers nommés par un id de message', async () => {
  const { clips } = setup();
  const list = await clips.library();
  assert.deepEqual(list.map((c) => [c.id, c.ext, c.size]), [[ID, 'mp4', 10]]);
  assert.equal(list[0].status, 'deleted'); // message absent de Discord
});

test("l'état et le lien viennent du pied du message Discord", async () => {
  const msg = { embeds: [new EmbedBuilder().setFooter({ text: clipFooter(ID, 'validated') }).toJSON()] };
  const { clips } = setup({ fetchMessage: async () => msg });
  const [c] = await clips.library();
  assert.equal(c.status, 'validated');
  assert.equal(c.link, `https://discord.com/channels/9/44444/${ID}`);
});

test('clipFile refuse tout ce qui n\'est pas un id (traversée de dossier)', () => {
  const { clips } = setup();
  assert.ok(clips.clipFile(ID));
  for (const bad of ['..\\..\\secrets', '../x', 'notes', '123', `${ID}.mp4`]) assert.equal(clips.clipFile(bad), null, bad);
});

test('route vidéo : 200, Range 206, hors limites 416, id invalide 404, Origin étranger 403', async () => {
  const { clips } = setup();
  const server = createStaticServer({ identity: { id: 'x', name: 'x' }, service: { version: 't' }, devices: {}, getStatus: () => ({}), discord: { clips, handle: async () => null } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/api/clips/file/`;
  try {
    const full = await fetch(base + ID);
    assert.equal(full.status, 200);
    assert.equal(full.headers.get('content-type'), 'video/mp4');
    assert.equal(await full.text(), '0123456789');
    const part = await fetch(base + ID, { headers: { Range: 'bytes=2-4' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), 'bytes 2-4/10');
    assert.equal(await part.text(), '234');
    assert.equal((await fetch(base + ID, { headers: { Range: 'bytes=50-' } })).status, 416);
    assert.equal((await fetch(base + 'notes')).status, 404);
    assert.equal((await fetch(base + '..%5C..%5Cx')).status, 404);
    assert.equal((await fetch(base + ID, { headers: { Origin: 'https://evil.example' } })).status, 403);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('suppression : copie locale seule par défaut, message Discord seulement si demandé', async () => {
  const { clips, deleted } = setup();
  writeFileSync(join(CLIPS_DIR, '1182233098474238014.mp4'), 'a');
  writeFileSync(join(CLIPS_DIR, '1182233098474238015.mp4'), 'b');
  assert.deepEqual(await clips.deleteClip('1182233098474238014'), { ok: true, discordDeleted: false });
  assert.deepEqual(await clips.deleteClip('1182233098474238015', { discord: true }), { ok: true, discordDeleted: true });
  assert.deepEqual(deleted, ['1182233098474238015']);
  assert.equal(existsSync(join(CLIPS_DIR, '1182233098474238014.mp4')), false);
  assert.equal((await clips.deleteClip('../x')).ok, false);
  assert.equal((await clips.deleteClip('1182233098474238014')).ok, false);
});

test('rognage : la copie est remplacée, bornes invalides refusées, original du dossier intact', async () => {
  const id = '1182233098474238020';
  writeFileSync(join(CLIPS_DIR, `${id}.mkv`), 'long');
  const ffmpeg = { cut: async (input, out, { start, end }) => { if (end <= start) throw new Error('Bornes invalides'); writeFileSync(out, `cut ${start}-${end}`); return end - start; } };
  const { clips } = setup({ ffmpeg });
  assert.equal((await clips.trimLibraryClip(id, 5, 2)).ok, false);
  assert.ok(existsSync(join(CLIPS_DIR, `${id}.mkv`))); // échec : rien n'a bougé
  assert.deepEqual(await clips.trimLibraryClip(id, 1, 4), { ok: true, duration: 3 });
  assert.equal(readFileSync(join(CLIPS_DIR, `${id}.mp4`), 'utf8'), 'cut 1-4');
  assert.equal(existsSync(join(CLIPS_DIR, `${id}.mkv`)), false);
  assert.equal(existsSync(join(CLIPS_DIR, `${id}.cut.mp4`)), false);
  assert.equal((await clips.trimLibraryClip('../x', 1, 2)).ok, false);
});

test('vote depuis l’app : même décompte que Discord (2 ✅ valident, 1 🚫 refuse), jamais compté deux fois', async () => {
  const edits = [];
  const admin = (id) => ({ id, bot: false });
  const react = (name, ids) => ({ emoji: { name }, users: { fetch: async () => new Map(ids.map((i) => [i, admin(i)])) } });
  const mk = (reactions) => ({
    id: ID, guild: { members: { fetch: async () => ({ permissions: { has: () => true } }) } },
    reactions: { cache: { find: (f) => reactions.find(f) } },
    embeds: [new EmbedBuilder().setTitle('t').setFooter({ text: clipFooter(ID, 'pending') }).toJSON()],
    edit: async (p) => { edits.push(p.embeds[0].toJSON()); },
  });
  // 1 admin Discord ✅ + vote app ✅ = 2 → validé, décompte écrit dans le message
  let { clips } = setup({ fetchMessage: async () => mk([react('✅', ['A'])]) });
  let r = await clips.voteFromApp(ID, 'ok');
  assert.deepEqual([r.ok, r.status, r.approvals, r.vetoes], [true, 'validated', 2, 0]);
  assert.match(edits.at(-1).fields.find((f) => f.name === 'Votes').value, /✅ 2\/2 · 🚫 0\/1/);
  assert.match(edits.at(-1).footer.text, /validated/);
  // seul : 1/2, toujours en attente
  ({ clips } = setup({ fetchMessage: async () => mk([]) }));
  r = await clips.voteFromApp('1182233098474238021', 'ok');
  assert.equal(r.ok, false); // pas de copie locale pour cet id
  r = await clips.voteFromApp(ID, 'ok');
  assert.deepEqual([r.status, r.approvals], ['pending', 1]);
  // le propriétaire a déjà réagi sur Discord : sa réaction compte déjà, le vote de l'app est refusé (pas de double compte)
  ({ clips } = setup({ fetchMessage: async () => mk([react('✅', ['11111'])]) }));
  r = await clips.voteFromApp(ID, 'ok');
  assert.equal(r.ok, false);
  assert.match(r.error, /déjà réagi/);
  // 🚫 depuis l'app : refus immédiat
  ({ clips } = setup({ fetchMessage: async () => mk([]) }));
  r = await clips.voteFromApp(ID, 'ko');
  assert.deepEqual([r.status, r.vetoes], ['vetoed', 1]);
  assert.equal((await clips.voteFromApp(ID, 'nimporte')).ok, false);
});

test('republication : publie la copie comme nouveau message', async () => {
  const sent = [];
  const msg = { id: '1182233098474238099', react: async () => {}, edit: async () => {} };
  const { clips, bot } = setup();
  bot.client.channels.fetch = async () => ({ guild: { premiumTier: 0 }, send: async (p) => { sent.push(p); return msg; } });
  assert.deepEqual(await clips.republishClip(ID), { ok: true, id: msg.id });
  assert.equal(sent.length, 1);
  assert.equal(existsSync(join(CLIPS_DIR, `${msg.id}.mp4`)), true);
  assert.equal((await clips.republishClip('abc')).ok, false);
});

test('vote refusé par Discord : rien n’est gardé, ni en mémoire ni sur disque', async () => {
  const votesFile = join(dataDir, 'clip-app-votes.json');
  rmSync(votesFile, { force: true });
  const msg = { id: ID, guild: { members: { fetch: async () => ({ permissions: { has: () => true } }) } }, reactions: { cache: { find: () => undefined } }, embeds: [new EmbedBuilder().setFooter({ text: clipFooter(ID, 'pending') }).toJSON()], edit: async () => { throw new Error('503'); } };
  const { clips } = setup({ fetchMessage: async () => msg });
  const r = await clips.voteFromApp(ID, 'ok');
  assert.equal(r.ok, false);
  assert.equal(existsSync(votesFile), false);
  assert.equal(clips._appVotes()[ID], undefined);
});

test('fichier de votes corrompu ou inattendu : ignoré avec un message, la bibliothèque marche', async () => {
  const votesFile = join(dataDir, 'clip-app-votes.json');
  for (const bad of ['{pas du json', 'null', '[]']) {
    writeFileSync(votesFile, bad);
    const { clips, bot } = setup({ fetchMessage: async () => ({ embeds: [new EmbedBuilder().setFooter({ text: clipFooter(ID, 'pending') }).toJSON()] }) });
    const logs = [];
    bot.log = (m) => logs.push(m);
    assert.deepEqual(clips._appVotes(), {});
    assert.equal(logs.length, 1);
    assert.equal((await clips.library())[0].status, 'pending');
  }
  rmSync(votesFile, { force: true });
});

test('décompte relu à jour après une réaction Discord, et clip validé qui le reste quand un ✅ est retiré', async () => {
  const edits = [];
  const react = (ids) => ({ emoji: { name: '✅' }, users: { fetch: async () => new Map(ids.map((i) => [i, { id: i, bot: false }])) } });
  const reactions = [react(['A', 'B'])];
  const msg = { id: ID, channelId: '44444', author: { id: 'BOT' }, guild: { members: { fetch: async () => ({ permissions: { has: () => true } }) } }, reactions: { cache: { find: (f) => reactions.find(f) } }, embeds: [new EmbedBuilder().setFooter({ text: clipFooter(ID, 'pending') }).toJSON()], edit: async (p) => { edits.push(p.embeds[0].toJSON()); msg.embeds = [p.embeds[0].toJSON()]; } };
  const { clips } = setup({ fetchMessage: async () => msg });
  rmSync(join(dataDir, 'clip-app-votes.json'), { force: true });
  clips._votes = {};
  clips._infoCache = new Map([[ID, { at: Date.now(), info: { status: 'pending', votes: { approvals: 0 } } }]]);
  await clips._syncFromReaction({ partial: false, emoji: { name: '✅' }, message: msg });
  assert.equal(clips._infoCache.has(ID), false); // cache invalidé : l'app relit
  assert.equal((await clips.library())[0].votes.approvals, 2);
  assert.equal((await clips.library())[0].status, 'validated');
  reactions[0] = react(['A']); // un ✅ retiré : toujours validé, chiffre mis à jour
  await clips._syncFromReaction({ partial: false, emoji: { name: '✅' }, message: msg });
  clips._infoCache.clear();
  const [c] = await clips.library();
  assert.deepEqual([c.status, c.votes.approvals], ['validated', 1]);
});

test('changer de vote dans l’app (✅ puis 🚫) remplace le précédent', async () => {
  const msg = { id: ID, guild: { members: { fetch: async () => ({ permissions: { has: () => true } }) } }, reactions: { cache: { find: () => undefined } }, embeds: [new EmbedBuilder().setFooter({ text: clipFooter(ID, 'pending') }).toJSON()], edit: async (p) => { msg.embeds = [p.embeds[0].toJSON()]; } };
  const { clips } = setup({ fetchMessage: async () => msg });
  rmSync(join(dataDir, 'clip-app-votes.json'), { force: true });
  clips._votes = undefined;
  assert.deepEqual([(await clips.voteFromApp(ID, 'ok')).approvals], [1]);
  const r = await clips.voteFromApp(ID, 'ko');
  assert.deepEqual([r.status, r.approvals, r.vetoes], ['vetoed', 0, 1]);
  rmSync(join(dataDir, 'clip-app-votes.json'), { force: true });
});
