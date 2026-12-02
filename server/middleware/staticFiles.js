/* Sert les fichiers statiques de l'app depuis la racine du projet
   (équivalent SimpleHTTPRequestHandler de server.py, avec les mêmes idées :
   / -> index.html, Last-Modified + If-Modified-Since -> 304, no-cache sur le HTML).
   Les *.db ne sont PAS servis (données personnelles), ni aucun fichier du dossier data/.
   Perf : Cache-Control différencié (HTML revalidé, /assets/* immutable 1 an — noms UUID/icônes
   qui ne changent jamais, css/js 1 jour) + compression gzip à la volée (zlib) des ressources
   texte (html/css/js/svg/json >= 1 Ko) quand le client accepte gzip. */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { ROOT } from '../utils/paths.js';
import { sendJson } from '../utils/http.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.gz': 'application/gzip',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/* extensions texte compressibles à la volée (les JPEG/PNG ne gagnent rien au gzip) */
const GZIP_TYPES = new Set(['.html', '.js', '.css', '.json', '.svg']);
const GZIP_MIN = 1024;

export function staticFiles(req, res) {
  let p;
  try {
    p = decodeURIComponent(req.path);
  } catch {
    return sendJson(res, 400, { ok: false, error: 'bad request' });
  }
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(ROOT, p));
  if (!file.startsWith(ROOT + path.sep) && file !== ROOT) {
    return sendJson(res, 403, { ok: false, error: 'forbidden' });
  }
  // data/ (bases SQLite) : jamais servi, quoi qu'il contienne — garde-fou en plus du blocage par extension
  if (p === '/data' || p.startsWith('/data/')) {
    return sendJson(res, 404, { ok: false, error: 'not found' });
  }
  // jamais de base servie en HTTP : .db, .sqlite, .sqlite3 + sidecars WAL (-wal/-shm/-journal)
  if (/\.(db|sqlite|sqlite3)(-wal|-shm|-journal)?$/i.test(file)) {
    return sendJson(res, 404, { ok: false, error: 'not found' });
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return sendJson(res, 404, { ok: false, error: 'not found' });
    const ext = path.extname(file).toLowerCase();
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Last-Modified': st.mtime.toUTCString(),
    };
    // cache navigateur : le HTML reste revalidé à chaque visite (page vivante), les assets
    // (cartes adressées par UUID scryfall_id, icônes, logo) sont immutables, le reste 1 jour
    if (p === '/' || p === '/index.html' || ext === '.html') headers['Cache-Control'] = 'no-cache';
    else if (p.startsWith('/assets/')) headers['Cache-Control'] = 'public, max-age=31536000, immutable';
    else headers['Cache-Control'] = 'public, max-age=86400';
    const ims = req.headers['if-modified-since'];
    if (ims && Math.floor(st.mtimeMs / 1000) <= Math.floor(new Date(ims).getTime() / 1000)) {
      res.writeHead(304, headers);
      return res.end();
    }
    // compression gzip à la volée des ressources texte (document, css, js, svg, json)
    const gzOk = GZIP_TYPES.has(ext) && st.size >= GZIP_MIN && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
    if (GZIP_TYPES.has(ext)) headers['Vary'] = 'Accept-Encoding';
    if (gzOk) {
      headers['Content-Encoding'] = 'gzip';
      fs.readFile(file, (e2, buf) => {
        if (e2) return sendJson(res, 404, { ok: false, error: 'not found' });
        const gz = zlib.gzipSync(buf, { level: 6 });
        res.writeHead(200, { ...headers, 'Content-Length': gz.length });
        if (req.method === 'HEAD') return res.end();
        res.end(gz);
      });
      return;
    }
    headers['Content-Length'] = st.size;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}
