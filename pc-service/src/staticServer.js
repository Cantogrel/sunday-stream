import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { config } from './config.js';
import { getLanAddress } from './lanAddress.js';
import { NONCE_RE } from './devices.js';
import { PROTOCOL } from './version.js';

const SERVICE_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');

// Ordre de résolution : l'app Phase 3 (mobile-app/www, future racine
// Capacitor) prime sur les clients de test Phase 1/2 (pc-service/public),
// qui restent joignables par leur nom de fichier (/test.html, /test-audio.html).
const SEARCH_DIRS = [
  join(SERVICE_ROOT, '..', 'mobile-app', 'www'),
  join(SERVICE_ROOT, 'public'),
];

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

async function resolveFile(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null; // pourcentage mal formé (ex. « /% ») : simple 404, jamais un plantage
  }
  const safePath = normalize(decoded).replace(/^(\.\.[/\\])+/, '');
  for (const dir of SEARCH_DIRS) {
    const filePath = join(dir, safePath);
    if (filePath !== dir && !filePath.startsWith(dir + sep)) continue;
    try {
      return await readFile(filePath);
    } catch {
      // pas dans ce dossier, on tente le suivant
    }
  }
  return null;
}

// Page de pairing Phase 4 : encode {host, port, token} dans un QR que l'app
// scanne (www/lib/jsQR.js) pour se configurer sans saisie manuelle — élimine
// la friction notée en Phase 2 (token recopié à la main). Générée à la volée
// (pas un fichier statique) car l'IP LAN peut changer d'une exécution à
// l'autre (DHCP, voir SUMMARY du vault) et doit toujours refléter l'état réel.
// APK de l'app téléphone : embarqué par l'installeur (sidecar/app.apk) ou, en
// dev, le dernier build debug du dépôt.
const APK_CANDIDATES = [
  join(SERVICE_ROOT, '..', 'app.apk'),
  join(SERVICE_ROOT, '..', 'mobile-app', 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk'),
  join(SERVICE_ROOT, '..', 'mobile-app', 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk'),
];

async function findApk() {
  for (const path of APK_CANDIDATES) {
    try {
      return { path, size: (await stat(path)).size };
    } catch {
      // absent, on tente le suivant
    }
  }
  return null;
}

// Le QR porte un code de jumelage à usage unique (10 min), jamais le token :
// le téléphone l'échange contre son propre token via POST /api/pair.
async function buildPairingData({ devices, identity }) {
  const host = getLanAddress();
  const port = config.localWs.port;
  const code = devices.createPairingCode();
  const payload = JSON.stringify({ v: 2, host, port, pcId: identity.id, name: identity.name, code });
  const qrDataUrl = host ? await QRCode.toDataURL(payload, { margin: 2, scale: 8 }) : null;
  const apk = await findApk();
  const apkUrl = host ? `http://${host}:${port}/app.apk` : null;
  return {
    host,
    port,
    qrDataUrl,
    code, // exposé uniquement sur /api/pairing (boucle locale) ; sert aux tests de conformité
    apk: apk && apkUrl ? { url: apkUrl, sizeMb: (apk.size / 1048576).toFixed(1), qrDataUrl: await QRCode.toDataURL(apkUrl, { margin: 2, scale: 8 }) } : null,
  };
}

async function buildPairingPage(ctx) {
  const { host, qrDataUrl } = await buildPairingData(ctx);

  const body = host
    ? `<img src="${qrDataUrl}" alt="QR de pairing" width="280" height="280">
       <p>Scanne ce code depuis l'app (Réglages → Scanner le QR de pairing). Il expire au bout de 10 minutes.</p>`
    : `<p>Impossible de détecter une IP LAN sur ce PC — vérifie la connexion réseau.</p>`;

  return `<!DOCTYPE html>
<html lang="fr"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pairing — Sunday Stream</title>
<style>
  body { font-family: system-ui, sans-serif; background: #111; color: #eee; text-align: center; padding: 24px; }
  img { background: #fff; padding: 12px; border-radius: 8px; }
  code { background: #222; padding: 2px 6px; border-radius: 4px; }
  .fallback { font-size: 0.9em; color: #aaa; margin-top: 24px; }
</style></head>
<body><h1>Sunday Stream — Pairing</h1>${body}</body></html>`;
}

// Sert mobile-app/www et pc-service/public en lecture seule (atteignable en
// HTTP depuis le téléphone, contrairement à `file://`). Pas d'authentification
// ici : mêmes garanties que le reste du service, LAN only, le token protège
// les actions (WS), pas la simple page statique. /pair expose le token en
// clair par QR/texte — c'est le but (pairing), toujours LAN only.
// Ces routes déclenchent des actions sur le PC (lancer OBS) ou exposent son
// état : réservées à la machine locale (page /desktop ouverte depuis l'icône),
// jamais au téléphone.
// Le contrôle de l'en-tête Host bloque le DNS rebinding (une page web qui
// ferait résoudre son domaine vers 127.0.0.1 pour lire /api/session).
const isLoopback = (req) =>
  ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) &&
  /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.host || '');

export const isLocalOrigin = (req) => req.headers.origin === undefined || /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.origin);

// CSP volontairement partielle : les pages utilisent des scripts et styles en ligne, donc script-src
// ne peut pas être restreint sans les réécrire. Ces directives-là ne cassent rien (iframe /app → pages
// de même origine) et ferment l'intégration par un autre site, les <base>, <object> et formulaires externes.
export const SECURITY_HEADERS = {
  'Content-Security-Policy': "frame-ancestors 'self'; base-uri 'none'; object-src 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
};

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type' };

async function readBody(req, limit = 4096) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > limit) throw new Error('corps trop gros');
  }
  return raw ? JSON.parse(raw) : {};
}

export function createStaticServer({ getStatus, getDiagnostics, setup, launchObs, devices, identity, listDevices, revokeDevice, service, getUpdate, checkUpdate, installUpdate, discord, shutdown, getLive }) {
  // Une erreur dans une requête ne doit jamais tuer le service : réponse 500 et trace.
  return createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error('[http] requête en échec :', err.message);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });

  async function handle(req, res) {
    const pathname = req.url.split('?')[0];
    const PAGES = { '/': '/index.html', '/desktop': '/desktop.html', '/setup': '/setup.html', '/app': '/shell.html', '/confirm': '/confirm.html' };
    const urlPath = PAGES[pathname] || pathname;

    // Routes LAN pour le téléphone (CORS : l'app tourne sur http://localhost).
    // Le téléphone s'y identifie sans token : /hello ne révèle que l'identité
    // du PC, /api/pair exige un code à usage unique affiché sur ce PC.
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS);
      return res.end();
    }
    if (urlPath === '/hello' && req.method === 'GET') {
      // `?nonce=…` : le téléphone demande une preuve que ce PC connaît son token (voir devices.js helloProof).
      // Sans nonce (anciennes apps), la réponse reste identique : le contrat Android v1 est inchangé.
      const nonce = new URL(req.url, 'http://x').searchParams.get('nonce');
      const proofs = nonce && NONCE_RE.test(nonce) ? devices.proofs(nonce, config.localWs.token) : undefined;
      res.writeHead(200, { ...CORS, 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ app: 'couch-stream', id: identity.id, name: identity.name, version: service.version, protocol: PROTOCOL, port: config.localWs.port, ...(proofs && { proofs }) }));
    }
    if (urlPath === '/api/pair' && req.method === 'POST') {
      let result = null;
      try {
        const body = await readBody(req);
        result = devices.redeem(String(body.code || ''), body.name);
      } catch {
        // corps invalide : traité comme un code refusé
      }
      res.writeHead(result ? 200 : 403, { ...CORS, 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(result ? { token: result.token, pcId: identity.id, name: identity.name } : { error: 'code invalide ou expiré' }));
    }

    if (urlPath.startsWith('/api/')) {
      // Un navigateur joint toujours l'en-tête Origin à un POST venu d'une autre page :
      // sans ce contrôle, n'importe quel site visité pourrait appeler ces routes (CSRF).
      // Absent (app Windows, curl) ou local : accepté.
      if (!isLoopback(req) || !isLocalOrigin(req)) {
        res.writeHead(403);
        return res.end('Forbidden');
      }
      const json = (obj) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      if (urlPath === '/api/status' && req.method === 'GET') return json(getStatus());
      if (urlPath === '/api/live' && req.method === 'GET') return json(await getLive());
      if (urlPath === '/api/diagnostics'&& req.method === 'GET') return json({ text: await getDiagnostics() });
      // La console PC (/desktop) s'authentifie seule : token servi uniquement
      // à la boucle locale, jamais au LAN.
      if (urlPath === '/api/session' && req.method === 'GET') return json({ token: config.localWs.token });
      if (urlPath === '/api/pairing' && req.method === 'GET') return json(await buildPairingData({ devices, identity }));
      if (urlPath === '/api/devices' && req.method === 'GET') return json(listDevices());
      if (urlPath.startsWith('/api/devices/') && req.method === 'DELETE') {
        const id = decodeURIComponent(urlPath.slice('/api/devices/'.length));
        return json({ ok: revokeDevice(id) });
      }
      if (urlPath === '/api/update' && req.method === 'GET') return json(getUpdate());
      if (urlPath === '/api/update/check' && req.method === 'POST') {
        try { checkUpdate(); return json({ ok: true }); } catch (err) { return json({ ok: false, error: err.message }); }
      }
      if (urlPath === '/api/update/install' && req.method === 'POST') {
        let body = {};
        try { body = await readBody(req); } catch { /* corps invalide : traité comme vide */ }
        try { installUpdate({ force: Boolean(body.force) }); return json({ ok: true }); } catch (err) { return json({ ok: false, error: err.message }); }
      }
      if (urlPath === '/api/obs/launch' && req.method === 'POST') return json(await launchObs());
      // Arrêt propre demandé par l'app Windows avant de quitter (« Stream terminé » posté si besoin).
      if (urlPath === '/api/shutdown' && req.method === 'POST') {
        json({ ok: true });
        setTimeout(() => shutdown?.(), 50);
        return;
      }
      // Lecture d'un clip dans l'app (<video>) : fichier du dossier des clips seulement, par id validé, avec Range.
      if (discord && urlPath.startsWith('/api/clips/file/') && req.method === 'GET') {
        const file = discord.clips.clipFile(urlPath.slice('/api/clips/file/'.length));
        if (!file) { res.writeHead(404); return res.end('Not found'); }
        const { size } = statSync(file);
        const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
        let start = 0, end = size - 1;
        if (m && (m[1] || m[2])) {
          if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); } else { start = Math.max(0, size - Number(m[2])); }
          if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
        }
        const type = { mp4: 'video/mp4', mkv: 'video/x-matroska', mov: 'video/quicktime', webm: 'video/webm' }[extname(file).slice(1).toLowerCase()] || 'application/octet-stream';
        res.writeHead(m ? 206 : 200, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, 'X-Content-Type-Options': 'nosniff', ...(m && { 'Content-Range': `bytes ${start}-${end}/${size}` }) });
        return createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
      }
      if (discord && (urlPath.startsWith('/api/discord') || urlPath.startsWith('/api/clips') || urlPath.startsWith('/api/mic') || urlPath === '/api/obs/inputs')) {
        let body = {};
        try {
          body = req.method === 'POST' ? await readBody(req, 16384) : {};
        } catch {
          // corps invalide : traité comme vide
        }
        const out = await discord.handle(req.method, urlPath, body).catch((err) => ({ ok: false, error: err.message }));
        if (out) return json(out);
      }
      if (urlPath.startsWith('/api/setup/')) {
        let body = {};
        try {
          body = req.method === 'POST' ? await readBody(req) : {};
        } catch {
          // corps invalide : traité comme vide
        }
        const out = await setup.handle(req.method, urlPath, body).catch((err) => ({ ok: false, error: err.message }));
        if (out) return json(out);
      }
      res.writeHead(404);
      return res.end('Not found');
    }

    if (urlPath === '/app.apk') {
      const apk = await findApk();
      if (!apk) {
        res.writeHead(404);
        return res.end('Not found');
      }
      res.writeHead(200, {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Length': apk.size,
        'Content-Disposition': 'attachment; filename="CouchStream.apk"',
      });
      return createReadStream(apk.path).pipe(res);
    }

    if (urlPath === '/pair') {
      // Réservée à ce PC : afficher un code de jumelage à quelqu'un d'autre
      // sur le réseau reviendrait à lui donner accès.
      if (!isLoopback(req)) {
        res.writeHead(403);
        return res.end('Forbidden');
      }
      const html = await buildPairingPage({ devices, identity });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }

    const data = await resolveFile(urlPath);
    if (data === null) {
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': CONTENT_TYPES[extname(urlPath)] || 'application/octet-stream', ...SECURITY_HEADERS });
    res.end(data);
  }
}
