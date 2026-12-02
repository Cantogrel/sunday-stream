// Diagnostic : horodate chaque ligne de service.log et journalise pourquoi le
// service s'arrête (le journal n'avait ni heure ni cause, donc un redémarrage
// silencieux restait inexplicable). Importé en premier par index.js.
const stamp = () => {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

for (const level of ['log', 'info', 'warn', 'error']) {
  const original = console[level].bind(console);
  console[level] = (...args) => original(`[${stamp()}]`, ...args);
}

let reason = null;
export function noteExitReason(text) {
  reason ??= text;
  console.error(`[service] ${text}`);
}

process.on('exit', (code) => console.error(`[service] arrêt du processus (code ${code}${reason ? `, cause : ${reason}` : ', cause non signalée'})`));
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  try { process.on(sig, () => noteExitReason(`signal ${sig} reçu`)); } catch { /* signal absent de cette plateforme */ }
}
process.on('uncaughtException', (err) => {
  noteExitReason(`exception non interceptée : ${err?.stack || err}`);
  process.exit(1);
});
process.on('unhandledRejection', (err) => {
  // Journalisée sans arrêter le service : une promesse oubliée ne doit pas couper un live.
  console.error(`[service] promesse rejetée non interceptée : ${err?.stack || err}`);
});
console.error(`[service] démarrage (pid ${process.pid}, parent app Windows : ${process.env.SUNDAY_PARENT_STDIN === '1' ? 'oui' : 'non'})`);
