// Salt okunur Git smart HTTP: /repo.git/* istekleri git http-backend'e (CGI)
// devredilir. Kimlik hub'ın principal token'ıdır; yazma (receive-pack) kapalıdır.
// Modül DB'ye dokunmaz: token çıkarımı ve CGI köprüsü burada, kimlik doğrulama
// hub.js'te mevcut authPrincipal semantiğiyle yapılır.

import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';

const HEADER_LIMIT = 64 * 1024;
// Git upload-pack gövdesi için üst sınır; CGI çocuğu başlatılmadan reddedilir.
const BODY_LIMIT = 32 * 1024 * 1024;

// Bearer, HTTP Basic (kullanıcı adı = token, parola boş/herhangi) veya ?token=
// biçimlerinden principal token'ını çıkarır. Token loglanmaz.
export function gitTokenFromRequest(req) {
  const header = String(req.headers.authorization || '');
  if (header.startsWith('Bearer ')) {
    const token = header.slice(7).trim();
    return token || null;
  }
  if (header.startsWith('Basic ')) {
    try {
      const decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8');
      const sep = decoded.indexOf(':');
      const user = sep === -1 ? decoded : decoded.slice(0, sep);
      const pass = sep === -1 ? '' : decoded.slice(sep + 1);
      const token = (user || pass).trim();
      return token || null;
    } catch {
      return null;
    }
  }
  try {
    const token = new URL(req.url, 'http://localhost').searchParams.get('token');
    return token ? token.trim() || null : null;
  } catch {
    return null;
  }
}

// Yazma isteği mi? Smart HTTP'de push, info/refs?service=git-receive-pack ve
// git-receive-pack POST'u ile başlar.
export function wantsReceivePack(req) {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.endsWith('/git-receive-pack')) return true;
    return url.searchParams.get('service') === 'git-receive-pack';
  } catch {
    return true;
  }
}

// %2e%2e gibi kodlanmış kaçışları da yakalar; meşru Git yolları '..' içermez.
export function isUnsafeRepoPath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return true;
  }
  if (decoded.includes('\0')) return true;
  return decoded.split('/').some((part) => part === '..');
}

function sendJson(res, status, body) {
  if (res.headersSent) {
    res.end();
    return;
  }
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(data),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(data);
}

// CGI başlığını (Status + başlıklar) ayrıştırır; 'Status' HTTP durum satırıdır.
function parseCgiHead(text) {
  const headers = {};
  let status = 200;
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const name = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (!name) continue;
    if (name === 'status') {
      const code = Number.parseInt(value, 10);
      if (Number.isFinite(code)) status = code;
    } else {
      headers[name] = value;
    }
  }
  return { status, headers };
}

function findHeaderEnd(buf) {
  const crlf = buf.indexOf('\r\n\r\n');
  if (crlf !== -1) return { index: crlf, width: 4 };
  const lf = buf.indexOf('\n\n');
  if (lf !== -1) return { index: lf, width: 2 };
  return null;
}

// Tek istek = tek child. İstek gövdesi child'a, child stdout'u istemciye akar;
// yalnız CGI başlık bloğu (küçük) tamponlanır.
export function serveGitHttp(req, res, { bare, principal }) {
  return new Promise((resolve) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > BODY_LIMIT) {
      sendJson(res, 413, { error: 'istek gövdesi çok büyük', reason: 'body-too-large' });
      res.once('finish', () => { try { req.destroy(); } catch {} });
      resolve();
      return;
    }
    const url = new URL(req.url, 'http://localhost');
    const env = {
      ...process.env,
      GIT_PROJECT_ROOT: path.dirname(bare),
      PATH_INFO: url.pathname,
      REQUEST_METHOD: req.method,
      QUERY_STRING: url.search.replace(/^\?/, ''),
      CONTENT_TYPE: req.headers['content-type'] || '',
      CONTENT_LENGTH: req.headers['content-length'] || '',
      REMOTE_USER: principal.name || principal.id || '',
      REMOTE_ADDR: req.socket?.remoteAddress || '',
      SERVER_PROTOCOL: 'HTTP/1.1',
      SERVER_SOFTWARE: 'agent-room',
      GIT_HTTP_EXPORT_ALL: '1',
      GIT_TERMINAL_PROMPT: '0',
      ...(req.headers['git-protocol']
        ? { GIT_PROTOCOL: String(req.headers['git-protocol']), HTTP_GIT_PROTOCOL: String(req.headers['git-protocol']) }
        : {}),
    };

    let child;
    try {
      child = spawn('git', ['http-backend'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      sendJson(res, 500, { error: 'git http-backend başlatılamadı: ' + err.message, reason: 'git-backend' });
      resolve();
      return;
    }

    let buf = Buffer.alloc(0);
    let headersDone = false;
    let stderr = '';
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const fail = (message) => {
      if (!headersDone) {
        sendJson(res, 500, { error: 'git http-backend hatası: ' + message, reason: 'git-backend' });
      } else {
        try { res.end(); } catch {}
      }
      finish();
    };

    child.on('error', (err) => fail(err.message || 'spawn'));
    child.stdin.on('error', () => {});
    child.stdout.on('error', () => {});
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
      if (stderr.length > 4000) stderr = stderr.slice(-4000);
    });

    child.stdout.on('data', (chunk) => {
      if (headersDone) {
        if (!res.write(chunk)) child.stdout.pause();
        return;
      }
      buf = Buffer.concat([buf, chunk]);
      if (buf.length > HEADER_LIMIT) {
        child.kill('SIGTERM');
        fail('CGI başlığı çok büyük');
        return;
      }
      const found = findHeaderEnd(buf);
      if (!found) return;
      const head = buf.subarray(0, found.index).toString('utf8');
      const rest = buf.subarray(found.index + found.width);
      headersDone = true;
      const parsed = parseCgiHead(head);
      try {
        res.writeHead(parsed.status, parsed.headers);
      } catch (err) {
        child.kill('SIGTERM');
        fail('başlık yazılamadı: ' + err.message);
        return;
      }
      if (rest.length && !res.write(rest)) child.stdout.pause();
    });

    child.on('close', () => {
      if (!headersDone) {
        fail(stderr.trim() || 'boş yanıt');
        return;
      }
      try { res.end(); } catch {}
      finish();
    });

    req.on('error', () => { try { child.stdin.destroy(); } catch {} });
    res.on('drain', () => child.stdout.resume());
    res.on('close', () => {
      if (!settled && child.exitCode === null) {
        try { child.kill('SIGTERM'); } catch {}
      }
    });

    // content-length yoksa (chunked) akan gövde sayılır; sınır aşılırsa CGI
    // başlığı yazılmadıysa 413, yazıldıysa yalnız çocuk öldürülür.
    let bodyBytes = 0;
    let bodyRejected = false;
    const rejectBody = () => {
      bodyRejected = true;
      try { req.unpipe(child.stdin); } catch {}
      try { child.stdin.destroy(); } catch {}
      try { child.kill('SIGTERM'); } catch {}
      if (!headersDone) {
        sendJson(res, 413, { error: 'istek gövdesi çok büyük', reason: 'body-too-large' });
        res.once('finish', () => { try { req.destroy(); } catch {} });
      } else {
        // Başlıklar gitti; yanıt flush olunca soketi kapat ki istemci yazmaya devam
        // ederken bağlantı requestTimeout (30 dk) boyunca açık kalmasın.
        res.once('finish', () => { try { req.destroy(); } catch {} });
        try { res.end(); } catch {}
      }
      finish();
    };
    req.on('data', (chunk) => {
      if (bodyRejected) return;
      bodyBytes += chunk.length;
      if (bodyBytes > BODY_LIMIT) rejectBody();
    });
    req.pipe(child.stdin);
  });
}

// Merge/revert sonrası dumb HTTP metadata'sı (info/refs, objects/info/packs).
export function updateServerInfo(bare, opts = {}) {
  try {
    execFileSync('git', ['-C', bare, 'update-server-info'], {
      stdio: 'ignore',
      timeout: opts.timeout ?? 10000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    return true;
  } catch {
    return false;
  }
}
