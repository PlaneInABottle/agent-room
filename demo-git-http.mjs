#!/usr/bin/env node
// Salt okunur Git smart HTTP kabulü: principal token'ı ile klon/fetch çalışır,
// kimliksiz ve push istekleri reddedilir, yol kaçışları dosya sızdırmaz.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const keep = process.argv.includes('--keep');
const dataRoot = '/tmp/opencode';
fs.mkdirSync(dataRoot, { recursive: true });
const dataDir = fs.mkdtempSync(path.join(dataRoot, 'agent-room-git-'));
const cloneDir = path.join(dataDir, 'clone');

const child = spawn(process.execPath, ['hub.js'], {
  cwd: here,
  env: { ...process.env, PORT: '0', DATA_DIR: dataDir },
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.log = '';
child.stdout.on('data', (c) => { child.log += c; });
child.stderr.on('data', (c) => { child.log += c; });
let base = '';
let token = '';
let mainSha = '';

function redact(text) {
  return token ? String(text).split(token).join('<token>') : String(text);
}

function cleanup() {
  if (child.exitCode === null) child.kill('SIGTERM');
  if (!keep) fs.rmSync(dataDir, { recursive: true, force: true });
}
process.on('exit', cleanup);

async function waitFor(regex, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const m = regex.exec(child.log);
    if (m) return m;
    if (child.exitCode !== null) throw new Error('hub erken çıktı: ' + child.log.slice(-800));
    await sleep(50);
  }
  throw new Error('hub hazır olmadı: ' + child.log.slice(-800));
}

function runGit(args, opts = {}) {
  return new Promise((resolve) => {
    const c = spawn('git', args, {
      cwd: opts.cwd || here,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { out += d; });
    c.on('close', (code) => resolve({ code, out: out.trim() }));
    c.on('error', (err) => resolve({ code: -1, out: String(err.message || err) }));
  });
}

async function api(method, p, body, tok) {
  const res = await fetch(base + p, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(tok ? { authorization: 'Bearer ' + tok } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { status: res.status, body: json };
}

function expect(res, status, label) {
  if (res.status !== status) {
    throw new Error(label + ': beklenen ' + status + ', gelen ' + res.status + ' ' + JSON.stringify(res.body));
  }
  return res.body;
}

function basic(tok) {
  return 'Basic ' + Buffer.from(tok + ':').toString('base64');
}

let passed = 0;
async function step(title, fn) {
  const detail = await fn();
  passed += 1;
  console.log('PASS ' + passed + ' — ' + title + (detail ? ': ' + detail : ''));
}

async function main() {
  const inv = await waitFor(/BOOTSTRAP_INVITE (\S+)/);
  const ready = await waitFor(/HUB_READY (\d+)/);
  base = 'http://127.0.0.1:' + ready[1];
  const login = expect(await api('POST', '/api/auth/login', { invite: inv[1], name: 'Git HTTP' }), 200, 'login');
  token = login.token;
  const created = expect(await api('POST', '/api/rooms', { name: 'Git Erişim Odası' }, token), 201, 'oda');
  mainSha = created.room.repo.mainSha;
  if (!/^[0-9a-f]{40}$/.test(mainSha)) throw new Error('main sha: ' + mainSha);

  const authUrl = 'http://' + token + '@127.0.0.1:' + ready[1] + '/repo.git';

  await step('kimlikli klon başarılı, main sha ve seed commit eşleşir', async () => {
    const clone = await runGit(['clone', '--quiet', authUrl, cloneDir]);
    if (clone.code !== 0) throw new Error('klon: ' + redact(clone.out));
    const rev = await runGit(['-C', cloneDir, 'rev-parse', 'main']);
    if (rev.code !== 0 || rev.out !== mainSha) throw new Error('rev-parse: ' + rev.out + ' beklenen ' + mainSha);
    const log = await runGit(['-C', cloneDir, 'log', '--oneline']);
    if (!log.out.includes('seed')) throw new Error('seed commit yok: ' + log.out.slice(0, 120));
    return rev.out.slice(0, 7) + ', seed';
  });

  await step('ikinci fetch başarılı, origin/main değişmez', async () => {
    const before = await runGit(['-C', cloneDir, 'rev-parse', 'origin/main']);
    const fetch = await runGit(['-C', cloneDir, 'fetch', 'origin']);
    if (fetch.code !== 0) throw new Error('fetch: ' + redact(fetch.out));
    const after = await runGit(['-C', cloneDir, 'rev-parse', 'origin/main']);
    if (before.out !== after.out) throw new Error('origin/main değişti');
    return 'fetch exit 0, origin/main=' + after.out.slice(0, 7);
  });

  await step('info/refs smart advertisement sunulur', async () => {
    const res = await fetch(base + '/repo.git/info/refs?service=git-upload-pack', {
      headers: { authorization: basic(token) },
    });
    const text = await res.text();
    const ct = res.headers.get('content-type') || '';
    if (res.status !== 200) throw new Error('durum: ' + res.status);
    if (!ct.includes('x-git-upload-pack-advertisement')) throw new Error('içerik tipi: ' + ct);
    if (!text.includes('# service=git-upload-pack')) throw new Error('advertisement yok');
    return res.status + ' ' + ct.split(';')[0];
  });

  await step('kimliksiz klon reddedilir (401 + Basic challenge)', async () => {
    const res = await fetch(base + '/repo.git/info/refs?service=git-upload-pack');
    if (res.status !== 401) throw new Error('durum: ' + res.status);
    if (!/basic/i.test(res.headers.get('www-authenticate') || '')) throw new Error('challenge yok');
    const denyDir = path.join(dataDir, 'deny');
    const clone = await runGit(['clone', '--quiet', base + '/repo.git', denyDir]);
    if (clone.code === 0) throw new Error('kimliksiz klon başarılı oldu');
    return '401 + klon exit ' + clone.code;
  });

  await step('push reddedilir (receive-pack 403), main değişmez', async () => {
    fs.writeFileSync(path.join(cloneDir, 'push-denemesi.txt'), 'x');
    await runGit(['-C', cloneDir, 'add', '-A']);
    await runGit(['-C', cloneDir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'push denemesi']);
    const push = await runGit(['-C', cloneDir, 'push', 'origin', 'main']);
    if (push.code === 0) throw new Error('push başarılı oldu: ' + redact(push.out));
    const direct = await fetch(base + '/repo.git/info/refs?service=git-receive-pack', {
      headers: { authorization: basic(token) },
    });
    if (direct.status !== 403) throw new Error('receive-pack durum: ' + direct.status);
    const state = await api('GET', '/api/state', undefined, token);
    if (state.body.room.repo.mainSha !== mainSha) throw new Error('main değişti: ' + state.body.room.repo.mainSha);
    return 'push exit ' + push.code + ', receive-pack 403, main sabit';
  });

  await step('yol kaçışları dosya sızdırmaz', async () => {
    const variants = [
      '/repo.git/../../etc/passwd',
      '/repo.git/%2e%2e/%2e%2e/etc/passwd',
      '/repo.git/%2e%2e%2f%2e%2e%2fetc%2fpasswd',
      '/repo.git/..%2f..%2f..%2fetc%2fpasswd',
    ];
    const seen = [];
    for (const p of variants) {
      const res = await fetch(base + p, { headers: { authorization: basic(token) } });
      const text = await res.text();
      if (/root:[^:]*:0:0:/.test(text) || (text.includes('/bin/bash') && text.includes('root'))) {
        throw new Error('dosya sızdı: ' + p);
      }
      seen.push(res.status);
    }
    return variants.length + ' varyant, durumlar ' + seen.join('/');
  });

  await step('viewer principal da okuyabilir', async () => {
    const invite = expect(await api('POST', '/api/invites', { role: 'viewer' }, token), 201, 'davet');
    const viewer = expect(await api('POST', '/api/auth/login', { invite: invite.code, name: 'İzleyici' }, undefined), 200, 'viewer login');
    const res = await fetch(base + '/repo.git/info/refs?service=git-upload-pack', {
      headers: { authorization: basic(viewer.token) },
    });
    if (res.status !== 200) throw new Error('viewer durum: ' + res.status);
    return 'viewer ' + res.status;
  });

  await step('merge sonrası fetch yeni main sha alır, dumb info/refs güncellenir', async () => {
    const runner = expect(await api('POST', '/api/runners', { runnerId: 'git-r1' }, token), 201, 'runner');
    const task = expect(await api('POST', '/api/tasks', {
      type: 'deterministic', title: 'git fetch gorevi', spec: { note: 'git' },
      testCmd: 'node --test', writes: ['src/'],
    }, token), 201, 'gorev').task;
    const state0 = expect(await api('GET', '/api/state', undefined, token), 200, 'state0');
    const baseSha = state0.room.repo.mainSha;
    expect(await api('POST', '/api/candidates', {
      taskId: task.id, baseSha, files: { 'src/git-fetch.txt': 'merhaba' },
    }, token), 201, 'aday');
    const claim = expect(await api('POST', '/api/exec/claim', {}, runner.token), 200, 'claim').exec;
    const submitted = expect(await api('POST', '/api/exec/submit', {
      execId: claim.id, fence: claim.fence, result: { passed: true },
    }, runner.token), 200, 'submit');
    if (submitted.merged !== true) throw new Error('merge olmadı: ' + JSON.stringify(submitted));
    const newSha = submitted.sha;
    mainSha = newSha;
    const pull = await runGit(['-C', cloneDir, 'fetch', 'origin']);
    if (pull.code !== 0) throw new Error('fetch: ' + redact(pull.out));
    const rev = await runGit(['-C', cloneDir, 'rev-parse', 'origin/main']);
    if (rev.out !== newSha) throw new Error('origin/main ' + rev.out + ' != ' + newSha);
    const dumb = await fetch(base + '/repo.git/info/refs', { headers: { authorization: basic(token) } });
    const dumbText = await dumb.text();
    if (dumb.status !== 200 || !dumbText.includes(newSha)) {
      throw new Error('dumb info/refs güncel değil: ' + dumb.status);
    }
    return 'merge ' + newSha.slice(0, 7) + ', fetch yeni sha, dumb info/refs güncel';
  });
}

main()
  .then(() => {
    console.log('PASS ' + passed + '/' + passed + ' — git smart HTTP salt okunur');
    cleanup();
    process.exit(0);
  })
  .catch((err) => {
    console.error('FAIL — ' + redact(err.message));
    console.error(redact(child.log.slice(-1500)));
    cleanup();
    process.exit(1);
  });
