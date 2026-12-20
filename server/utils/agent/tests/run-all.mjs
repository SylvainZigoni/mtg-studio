/* Lance toute la batterie de tests agent IA :
   démarre le serveur sur un port neuf (TEST_PORT, défaut 3996 — jamais 3000),
   exécute chaque fichier de tests (qui parlent à http://localhost:$TEST_PORT),
   affiche le résumé de chacun, puis tue le serveur de test par son PID.
   Usage : node server/utils/agent/tests/run-all.mjs [fichier1.mjs …]   (défaut : toute la batterie) */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../../..');
const PORT = Number(process.env.TEST_PORT || 3996);
const ALL = ['battery-edge.mjs', 'verify-p0p1.mjs', 'batch3.mjs', 'batch4.mjs', 'batch5.mjs', 'batch6.mjs',
  'batch7.mjs', 'batch8.mjs', 'batch9.mjs', 'batch10.mjs', 'e2e-deals.mjs', 'e2e-http.mjs', 'e2e-match.mjs',
  'e2e-match2.mjs', 'e2e-deck.mjs', 'e2e-combo.mjs', 'e2e-newedition.mjs', 'e2e-adv.mjs', 'e2e-natural.mjs'];
const files = process.argv.slice(2).length ? process.argv.slice(2) : ALL;

const server = spawn(process.execPath, [path.join(ROOT, 'server/server.js'), String(PORT)], { cwd: ROOT, stdio: 'ignore' });
const cleanup = () => { try { server.kill('SIGKILL'); } catch {} };
process.on('exit', cleanup);

// attendre /api/health
async function waitHealth() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`http://localhost:${PORT}/api/health`);
      if (r.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}
if (!(await waitHealth())) { console.error(`serveur de test non démarré sur :${PORT}`); process.exit(2); }
console.log(`serveur de test démarré sur :${PORT} (PID ${server.pid})\n`);

let crash = 0;
for (const f of files) {
  const t0 = Date.now();
  const res = await new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(HERE, f)], { cwd: ROOT, env: { ...process.env, TEST_PORT: String(PORT) } });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('close', (code) => resolve({ code, out }));
  });
  const lines = res.out.split('\n').filter((l) => /PASS|FAIL|====/.test(l));
  const summary = lines.filter((l) => /====/.test(l)).pop() || lines.pop() || '(pas de résumé)';
  const fails = (res.out.match(/FAIL/g) || []).length;
  console.log(`${f.padEnd(22)} ${summary.trim()}   (${((Date.now() - t0) / 1000).toFixed(0)}s${res.code !== 0 ? ', exit=' + res.code : ''})`);
  if (res.code !== 0) crash++;
  if (process.env.VERBOSE) console.log(res.out.split('\n').filter((l) => /FAIL/.test(l)).join('\n') + '\n');
}
cleanup();
console.log(`\nterminé — serveur de test :${PORT} tué (PID ${server.pid})${crash ? `, ${crash} fichier(s) en erreur de lancement` : ''}`);
process.exit(crash ? 1 : 0);
