#!/usr/bin/env node
// Vitrin: ayrı origin (varsayılan 8788), statik sahne + repodaki scene.json.
// CSP: default-src 'self'; connect-src 'self'; script-src 'self'; img-src 'self' data:

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sceneManifest } from './lib/m1/repo.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, 'vitrin');
const CSP = "default-src 'self'; connect-src 'self'; script-src 'self'; img-src 'self' data:";

const args = (() => {
  const out = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--')) continue;
    const eq = argv[i].indexOf('=');
    if (eq !== -1) out[argv[i].slice(2, eq)] = argv[i].slice(eq + 1);
    else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) out[argv[i].slice(2)] = argv[++i];
    else out[argv[i].slice(2)] = true;
  }
  return out;
})();

const PORT = Number(args.port ?? process.env.VITRIN_PORT ?? 8788);
const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');

function findRepo() {
  const rooms = path.join(DATA_DIR, 'rooms');
  if (!fs.existsSync(rooms)) return null;
  for (const entry of fs.readdirSync(rooms).sort()) {
    const bare = path.join(rooms, entry, 'repo.git');
    if (fs.existsSync(bare)) return bare;
  }
  return null;
}

const repoPath = String(args.repo || process.env.VITRIN_REPO || findRepo() || '');

const STATIC = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/vendor/three.module.js', ['vendor/three.module.js', 'text/javascript; charset=utf-8']],
]);

function headers(type) {
  return {
    'content-type': type,
    'content-security-policy': CSP,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cache-control': 'no-store',
  };
}

function send(res, status, type, body) {
  const data = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  res.writeHead(status, { ...headers(type), 'content-length': data.length });
  res.end(data);
}

function repoReadError(p) {
  try {
    if (!fs.statSync(p).isDirectory()) return 'repo dizin değil';
    fs.accessSync(p, fs.constants.R_OK);
  } catch (err) {
    return err.code || String(err.message || err);
  }
  return null;
}

function sendJson(res, status, body) {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  try {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { error: 'yalnız GET' });
      return;
    }
    if (pathname === '/scene.json') {
      if (!repoPath) {
        sendJson(res, 503, { error: 'repo bulunamadı; --repo verin' });
        return;
      }
      const reason = repoReadError(repoPath);
      if (reason) {
        console.error('VITRIN_REPO_ERROR ' + repoPath + ' ' + reason);
        sendJson(res, 503, { error: 'sahne okunamadı: ' + reason });
        return;
      }
      let scene;
      try {
        scene = sceneManifest({ bare: repoPath });
      } catch (err) {
        const why = String(err.message || err);
        console.error('VITRIN_REPO_ERROR ' + repoPath + ' ' + why);
        sendJson(res, 503, { error: 'sahne okunamadı: ' + why });
        return;
      }
      sendJson(res, 200, {
        mainSha: scene.mainSha,
        commitCount: scene.commitCount,
        version: scene.manifest.version ?? 1,
        objects: scene.manifest.objects ?? [],
      });
      return;
    }
    const entry = STATIC.get(pathname);
    if (entry) {
      const file = path.join(ROOT, entry[0]);
      if (!fs.existsSync(file)) {
        sendJson(res, 404, { error: 'dosya yok' });
        return;
      }
      send(res, 200, entry[1], fs.readFileSync(file));
      return;
    }
    sendJson(res, 404, { error: 'bilinmeyen yol' });
  } catch (err) {
    sendJson(res, 500, { error: String(err.message || err) });
  }
});

// hub.js ile aynı ders: proxy (veya tarayıcı) ölü keep-alive soketine istek yazıp
// isteği havuzda asılı bırakır; Node'un 5 sn varsayılanı bunu üretir.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

server.listen(PORT, () => {
  const { port } = server.address();
  console.log('[vitrin] ' + (repoPath || '(repo yok)') + ' — http://localhost:' + port);
  console.log('VITRIN_READY ' + port);
});
