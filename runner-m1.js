#!/usr/bin/env node
// Runner: exec claim, lease/heartbeat, geçici worktree'de ön kontrol, submit.
// Runner çıktısı yayınlanmaz; yayın Gate + merger'ın işidir.

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq !== -1) out[arg.slice(2, eq)] = arg.slice(eq + 1);
    else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) out[arg.slice(2)] = argv[++i];
    else out[arg.slice(2)] = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const id = typeof args.id === 'string' ? args.id : 'runner-' + Math.random().toString(36).slice(2, 7);
const hub = String(args.hub || process.env.HUB_URL || 'http://localhost:8787').replace(/\/+$/, '');
const token = typeof args.token === 'string' ? args.token : process.env.RUNNER_TOKEN || '';
const heartbeatMs = Number(process.env.HEARTBEAT_MS || 1500);

if (!token) {
  console.error('[' + id + '] RUNNER_TOKEN veya --token gerekli (POST /api/runners ile alınır)');
  process.exit(1);
}

let current = null;
let stopping = false;
let heartbeatTimer = null;

function log(line) {
  console.log('[' + id + '] ' + line);
}

async function post(pathname, body) {
  try {
    const res = await fetch(hub + pathname, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + token,
      },
      body: JSON.stringify(body || {}),
    });
    const text = await res.text();
    let parsed = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {}
    }
    return { status: res.status, body: parsed };
  } catch (err) {
    return { status: 0, error: err.message };
  }
}

function parseTestOutput(output) {
  const pass = /(?:^|\n)(?:# |\u2139 )pass (\d+)/.exec(output);
  const fail = /(?:^|\n)(?:# |\u2139 )fail (\d+)/.exec(output);
  return { pass: pass ? Number(pass[1]) : 0, fail: fail ? Number(fail[1]) : 0 };
}

function runTests(cwd, testCmd) {
  const cmd = String(testCmd || 'node --test').trim();
  const argv = cmd.split(/\s+/);
  const res = spawnSync(argv[0], argv.slice(1), {
    cwd,
    encoding: 'utf8',
    timeout: 60000,
  });
  const output = String(res.stdout || '') + String(res.stderr || '');
  return {
    passed: res.status === 0,
    tests: parseTestOutput(output),
    outputTail: output.slice(-1500),
  };
}

async function verify(job) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-room-verify-'));
  const work = path.join(root, 'repo');
  try {
    // Pre-check bare repoda worktree açmaz: eşzamanlı runner'lar ve Gate aynı
    // repo.git/worktrees dizinini yarışa sokmasın. Arşiv çıkarmak yeterli.
    fs.mkdirSync(work, { recursive: true });
    const archive = execFileSync('git', ['-C', job.repo.bare, 'archive', '--format=tar', job.candidate.baseSha], {
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30000,
      maxBuffer: 64 * 1024 * 1024,
    });
    const untar = spawnSync('tar', ['-x', '-C', work], { input: archive, timeout: 30000 });
    if (untar.status !== 0) throw new Error('arşiv açılamadı: ' + String(untar.stderr || ''));
    for (const [file, content] of Object.entries(job.candidate.files)) {
      const target = path.resolve(work, file);
      if (!target.startsWith(work + path.sep)) throw new Error('yol repo dışında: ' + file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
    }
    // Üretilen manifest yalnız Gate/merger'ın işi; burada yalnız ön kontrol için üretilir.
    if (fs.existsSync(path.join(work, 'scripts', 'build-scene.mjs'))) {
      const build = spawnSync(process.execPath, ['scripts/build-scene.mjs'], { cwd: work, encoding: 'utf8', timeout: 30000 });
      if (build.status !== 0) {
        return {
          passed: false,
          tests: { pass: 0, fail: 0 },
          outputTail: (String(build.stdout || '') + String(build.stderr || '')).slice(-1500),
        };
      }
    }
    return runTests(work, job.task && job.task.testCmd);
  } catch (err) {
    return {
      passed: false,
      tests: { pass: 0, fail: 0 },
      outputTail: String(err.stdout || '') + String(err.stderr || '') + String(err.message || ''),
    };
  } finally {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {}
  }
}

function startHeartbeat() {
  heartbeatTimer = setInterval(async () => {
    if (!current) return;
    const res = await post('/api/exec/heartbeat', {
      execId: current.execId, fence: current.fence, progress: current.progress,
    });
    if (res.status === 409) {
      log('lease kaybedildi: ' + (res.body?.reason || res.status));
      current = null;
    }
  }, heartbeatMs);
  if (heartbeatTimer.unref) heartbeatTimer.unref();
}

async function loop() {
  log('hazır — hub ' + hub);
  startHeartbeat();
  while (!stopping) {
    const claim = await post('/api/exec/claim', { runnerId: id });
    if (claim.status === 204) {
      await sleep(150 + Math.floor(Math.random() * 120));
      continue;
    }
    if (claim.status !== 200) {
      log('claim hatası: HTTP ' + claim.status + ' ' + (claim.body?.error || claim.error || ''));
      await sleep(800);
      continue;
    }
    const job = claim.body;
    current = { execId: job.exec.id, fence: job.exec.fence, progress: { phase: 'fetch', step: 0, startedAt: Date.now() } };
    log('iş alındı: ' + job.task.title + ' (aday ' + job.candidate.id + ', fence ' + job.exec.fence + ')');

    current.progress = { phase: 'verify', step: 1, startedAt: current.progress.startedAt };
    const result = await verify(job);
    current.progress = { phase: 'submit', step: 2, startedAt: current.progress.startedAt };
    const submit = await post('/api/exec/submit', {
      execId: job.exec.id,
      fence: job.exec.fence,
      result,
    });
    current = null;
    if (submit.status === 200 && submit.body?.merged) {
      log('doğrulandı + merge: ' + submit.body.sha.slice(0, 10) + ' (' + result.tests.pass + ' test)');
    } else if (submit.status === 200) {
      log('doğrulama: ' + (result.passed ? 'geçti' : 'kaldı') + ' — ' + (submit.body?.reason || submit.body?.candidate || 'kayıt'));
    } else {
      log('submit reddedildi: HTTP ' + submit.status + ' ' + (submit.body?.reason || submit.body?.error || ''));
    }
    if (args.once) return;
  }
}

function stop(signal) {
  if (stopping) return;
  stopping = true;
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  log(signal + ' — kapanıyor');
  process.exit(0);
}

process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));

await loop();
