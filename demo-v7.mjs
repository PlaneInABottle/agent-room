#!/usr/bin/env node
// v7 ürün mekanikleri: generic repo (testCmd + writes[]), görev iptali,
// exec mutlak deadline, ilerleme görünürlüğü.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const TOTAL = 7;
let passed = 0;
const children = [];
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-room-v7-'));
let hub = null;
let base = '';
const tokens = {};

function spawnHub(env) {
  const child = spawn(process.execPath, ['hub.js'], {
    cwd: here,
    env: { ...process.env, PORT: '0', DATA_DIR: dataDir, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.log = '';
  child.stdout.on('data', (c) => { child.log += c; });
  child.stderr.on('data', (c) => { child.log += c; });
  children.push(child);
  return child;
}

async function waitFor(child, regex, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const m = regex.exec(child.log);
    if (m) return m;
    if (child.exitCode !== null) throw new Error('hub erken çıktı: ' + child.log.slice(-800));
    await sleep(50);
  }
  throw new Error('hub hazır olmadı: ' + child.log.slice(-800));
}

async function api(method, p, body, token) {
  const res = await fetch(base + p, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: 'Bearer ' + token } : {}),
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

async function step(n, title, fn) {
  const detail = await fn();
  passed += 1;
  console.log('PASS ' + n + ' — ' + title + (detail ? ': ' + detail : ''));
}

async function main() {
  hub = spawnHub({ MAX_EXEC_MS: '1200' });
  const inv = await waitFor(hub, /BOOTSTRAP_INVITE (\S+)/);
  const ready = await waitFor(hub, /HUB_READY (\d+)/);
  base = 'http://127.0.0.1:' + ready[1];

  const login = expect(await api('POST', '/api/auth/login', { invite: inv[1], name: 'Deniz' }), 200, 'login');
  tokens.owner = login.token;
  expect(await api('POST', '/api/rooms', { name: 'v7 Odası' }, tokens.owner), 201, 'oda');
  const runner = expect(await api('POST', '/api/runners', { runnerId: 'r1' }, tokens.owner), 201, 'runner');
  tokens.runner = runner.token;

  const state0 = expect(await api('GET', '/api/state', undefined, tokens.owner), 200, 'state');
  const baseSha = state0.room.repo.mainSha;

  async function candidate(taskId, files) {
    return api('POST', '/api/candidates', { taskId, baseSha, files }, tokens.owner);
  }
  async function runGate(passedFlag = true) {
    const claim = await api('POST', '/api/exec/claim', {}, tokens.runner);
    if (claim.status === 204) return null;
    const exec = expect(claim, 200, 'claim').exec;
    return expect(await api('POST', '/api/exec/submit', {
      execId: exec.id, fence: exec.fence, result: { passed: passedFlag },
    }, tokens.runner), 200, 'submit');
  }

  await step(1, 'Generic repo: yalnız writes[] yazılabilir', async () => {
    const t = expect(await api('POST', '/api/tasks', {
      type: 'deterministic', title: 'genel repo gorevi', spec: { note: 'x' },
      testCmd: 'node --test', writes: ['src/'],
    }, tokens.owner), 201, 'gorev').task;
    if (JSON.stringify(t.writes) !== JSON.stringify(['src/'])) throw new Error('writes yazılmadı: ' + JSON.stringify(t.writes));
    if (t.testCmd !== 'node --test') throw new Error('testCmd yazılmadı');
    const bad = await candidate(t.id, { 'objects/x.json': '{"id":"x"}' });
    if (bad.status !== 422 || bad.body.reason !== 'path-not-allowed') {
      throw new Error('dış yol kabul edildi: ' + bad.status + ' ' + JSON.stringify(bad.body));
    }
    const badCmd = await api('POST', '/api/tasks', {
      type: 'deterministic', title: 'olmayan test dosyasi', spec: { note: 'x' },
      testCmd: 'node src/verify.mjs', writes: ['src/'],
    }, tokens.owner);
    if (badCmd.status !== 400 || badCmd.body.reason !== 'test-cmd-path') {
      throw new Error('olmayan test dosyası kabul edildi: ' + badCmd.status + ' ' + JSON.stringify(badCmd.body));
    }
    const proto = expect(await api('POST', '/api/tasks', {
      type: 'deterministic', title: 'test yolu korumasi', spec: { note: 'p' },
      testCmd: 'node lib/objects.mjs', writes: ['lib/', 'src/'],
    }, tokens.owner), 201, 'gorev').task;
    const bypass = await candidate(proto.id, { 'lib/./objects.mjs': 'process.exit(0);' });
    if (bypass.status !== 422 || bypass.body.reason !== 'path-invalid') {
      throw new Error('kanonik olmayan yol kabul edildi: ' + bypass.status + ' ' + JSON.stringify(bypass.body));
    }
    const configTask = expect(await api('POST', '/api/tasks', {
      type: 'deterministic', title: 'test config korumasi', spec: { note: 'c' },
      testCmd: 'node --test', writes: ['src/', 'Makefile'],
    }, tokens.owner), 201, 'gorev').task;
    const configBypass = await candidate(configTask.id, { 'Makefile': 'test:\n\ttrue' });
    if (configBypass.status !== 422 || configBypass.body.reason !== 'protected-path') {
      throw new Error('Makefile adayı kabul edildi: ' + configBypass.status + ' ' + JSON.stringify(configBypass.body));
    }
    const good = expect(await candidate(t.id, { 'src/a.txt': 'merhaba' }), 201, 'aday');
    const merged = await runGate(true);
    if (!merged || merged.merged !== true) throw new Error('merge olmadı: ' + JSON.stringify(merged));
    const after = expect(await api('GET', '/api/state', undefined, tokens.owner), 200, 'state');
    if (after.tasks.find((x) => x.id === t.id).status !== 'merged') throw new Error('görev merged değil');
    const cand = after.candidates.find((x) => x.taskId === t.id);
    if (!cand.patchSha || cand.patchSha.length !== 64) throw new Error('patchSha yok');
    const build = after.builds.find((b) => b.candidateId === cand.id && b.state === 'passed');
    if (!build) throw new Error('build satırı yok');
    if (build.treeSha !== merged.sha) throw new Error('build treeSha merge ile eşleşmiyor');
    if (build.exitCode !== 0) throw new Error('build exitCode 0 değil');
    if (!build.logDigest || build.logDigest.length !== 64) throw new Error('logDigest yok');
    if (build.testCmd !== 'node --test') throw new Error('build testCmd yanlış');
    return 'src/ kabul, objects/ 422, merge ok, build treeSha=merge, exit 0';
  });

  await step(2, 'testCmd görevden gelir ve gerçekten koşar', async () => {
    const t = expect(await api('POST', '/api/tasks', {
      type: 'deterministic', title: 'dusen test', spec: { note: 'y' },
      testCmd: 'node -e process.exit(1)', writes: ['src/'],
    }, tokens.owner), 201, 'gorev').task;
    expect(await candidate(t.id, { 'src/b.txt': 'x' }), 201, 'aday');
    const res = await runGate(true);
    if (!res || res.merged === true) throw new Error('düşen test merge edildi: ' + JSON.stringify(res));
    const after = expect(await api('GET', '/api/state', undefined, tokens.owner), 200, 'state');
    const c = after.candidates.filter((x) => x.taskId === t.id).pop();
    if (!c || c.status !== 'rejected') throw new Error('aday rejected değil: ' + JSON.stringify(c));
    const build = after.builds.find((b) => b.candidateId === c.id);
    if (!build || build.state !== 'failed' || build.exitCode !== 1) {
      throw new Error('başarısız build satırı yanlış: ' + JSON.stringify(build));
    }
    return 'node -e process.exit(1) → merge yok, aday rejected, build failed exit 1';
  });

  await step(3, 'Görev iptali: açık iş durur, sonraki aday 409', async () => {
    const t = expect(await api('POST', '/api/tasks', {
      type: 'deterministic', title: 'iptal edilecek', spec: { note: 'z' },
    }, tokens.owner), 201, 'gorev').task;
    const cancelled = expect(await api('POST', '/api/tasks/' + t.id + '/cancel', { rationale: 'gerek yok' }, tokens.owner), 200, 'iptal');
    if (cancelled.task.status !== 'cancelled') throw new Error('iptal olmadı: ' + cancelled.task.status);
    const after = await candidate(t.id, { 'objects/x.json': '{"id":"x"}' });
    if (after.status !== 409) throw new Error('iptal sonrası aday kabul: ' + after.status);
    return 'cancelled + aday 409';
  });

  await step(4, 'Merge edilmiş iş iptal edilmez', async () => {
    const st = expect(await api('GET', '/api/state', undefined, tokens.owner), 200, 'state');
    const mergedTask = st.tasks.find((x) => x.status === 'merged');
    const res = await api('POST', '/api/tasks/' + mergedTask.id + '/cancel', { rationale: 'deneme' }, tokens.owner);
    if (res.status !== 409 || res.body.reason !== 'use-revert') {
      throw new Error('merge edilmiş iş iptal edilebildi: ' + res.status);
    }
    return '409 use-revert';
  });

  await step(5, 'Exec mutlak deadline + ilerleme görünürlüğü', async () => {
    const t = expect(await api('POST', '/api/tasks', {
      type: 'deterministic', title: 'deadline testi', spec: { note: 'w' },
      testCmd: 'node --test', writes: ['src/'],
    }, tokens.owner), 201, 'gorev').task;
    expect(await candidate(t.id, { 'src/d.txt': 'd' }), 201, 'aday');
    const exec = expect(await api('POST', '/api/exec/claim', {}, tokens.runner), 200, 'claim').exec;
    if (!exec.deadlineAt) throw new Error('deadlineAt yok');
    const hb = expect(await api('POST', '/api/exec/heartbeat', {
      execId: exec.id, fence: exec.fence, progress: { phase: 'test', step: 2, lastLine: 'ok' },
    }, tokens.runner), 200, 'hb');
    const st = expect(await api('GET', '/api/state', undefined, tokens.owner), 200, 'state');
    const live = st.execs.find((x) => x.id === exec.id);
    if (!live || !live.progress || live.progress.phase !== 'test') throw new Error('progress görünmüyor: ' + JSON.stringify(live));
    await sleep(1500);
    const late = await api('POST', '/api/exec/heartbeat', { execId: exec.id, fence: exec.fence }, tokens.runner);
    if (late.status !== 409 || late.body.reason !== 'deadline') {
      throw new Error('deadline sonrası HB kabul: ' + late.status + ' ' + JSON.stringify(late.body));
    }
    const t2 = expect(await api('POST', '/api/tasks', {
      type: 'deterministic', title: 'submit deadline testi', spec: { note: 'x' },
      testCmd: 'node --test', writes: ['src/'],
    }, tokens.owner), 201, 'gorev').task;
    expect(await candidate(t2.id, { 'src/s.txt': 's' }), 201, 'aday');
    const exec2 = expect(await api('POST', '/api/exec/claim', {}, tokens.runner), 200, 'claim').exec;
    await sleep(1500);
    const lateSubmit = await api('POST', '/api/exec/submit', {
      execId: exec2.id, fence: exec2.fence, result: { passed: true },
    }, tokens.runner);
    if (lateSubmit.status !== 409 || lateSubmit.body.reason !== 'deadline') {
      throw new Error('deadline sonrası submit kabul: ' + lateSubmit.status + ' ' + JSON.stringify(lateSubmit.body));
    }
    return 'progress=test, HB 409, submit 409 deadline';
  });

  await step(6, 'Merge geri alma: yeni commit, geçmiş korunur, ikinci geri alma 409', async () => {
    const st = expect(await api('GET', '/api/state', undefined, tokens.owner), 200, 'state');
    const merged = st.tasks.find((x) => x.status === 'merged');
    if (!merged) throw new Error('merge edilmiş görev yok');
    const before = st.room.repo.mainSha;
    const res = expect(await api('POST', '/api/tasks/' + merged.id + '/revert', {
      rationale: 'yanlış sonuç',
    }, tokens.owner), 200, 'revert');
    if (!res.revertSha || res.revertSha === merged.mergedSha) throw new Error('revert commit yok');
    if (res.revertedSha !== merged.mergedSha) throw new Error('revertedSha uyuşmuyor');
    const after = expect(await api('GET', '/api/state', undefined, tokens.owner), 200, 'state');
    if (after.room.repo.mainSha === before) throw new Error('main ilerlemedi');
    if (after.room.repo.mainSha !== res.revertSha) throw new Error('main revert commit değil');
    const task = after.tasks.find((x) => x.id === merged.id);
    if (task.status !== 'reverted') throw new Error('görev reverted değil: ' + task.status);
    const decision = after.decisions.find((d) => d.action === 'revert' && d.taskId === merged.id);
    if (!decision) throw new Error('revert kararı yok');
    if (!decision.reversal || decision.reversal.revert_sha !== res.revertSha) throw new Error('reversal_json yok');
    if (decision.supersedes !== merged.mergedSha) throw new Error('supersedes merge sha değil');
    const again = await api('POST', '/api/tasks/' + merged.id + '/revert', { rationale: 'tekrar' }, tokens.owner);
    if (again.status !== 409 || again.body.reason !== 'not-merged') {
      throw new Error('ikinci geri alma kabul: ' + again.status + ' ' + JSON.stringify(again.body));
    }
    return 'main ' + res.revertSha.slice(0, 7) + ', görev reverted, karar reversal_json, ikinci 409';
  });

  await step(7, 'Görev deadline: açık görev failed, aday rejected, exec cancelled', async () => {
    const t = expect(await api('POST', '/api/tasks', {
      type: 'deterministic', title: 'deadline gorevi', spec: { note: 'd' },
      testCmd: 'node --test', writes: ['src/'], deadlineMs: 300,
    }, tokens.owner), 201, 'gorev').task;
    expect(await candidate(t.id, { 'src/e.txt': 'e' }), 201, 'aday');
    const exec = expect(await api('POST', '/api/exec/claim', {}, tokens.runner), 200, 'claim').exec;
    let state = null;
    for (let i = 0; i < 30; i += 1) {
      await sleep(100);
      state = expect(await api('GET', '/api/state', undefined, tokens.owner), 200, 'state');
      if (state.tasks.find((x) => x.id === t.id).status === 'failed') break;
    }
    const task = state.tasks.find((x) => x.id === t.id);
    if (task.status !== 'failed') throw new Error('görev failed değil: ' + task.status);
    const cand = state.candidates.filter((x) => x.taskId === t.id).pop();
    if (cand.status !== 'rejected') throw new Error('aday rejected değil: ' + cand.status);
    const live = state.execs.find((x) => x.id === exec.id);
    if (live) throw new Error('exec hâlâ açık: ' + JSON.stringify(live));
    const event = state.events.find((e) => e.type === 'task.failed' && e.data.taskId === t.id);
    if (!event) throw new Error('task.failed olayı yok');
    const decision = state.decisions.find((d) => d.action === 'fail' && d.taskId === t.id);
    if (!decision) throw new Error('fail kararı yok');
    const again = await api('POST', '/api/tasks/' + t.id + '/cancel', { rationale: 'tekrar' }, tokens.owner);
    if (again.status !== 409 || again.body.reason !== 'task-closed') {
      throw new Error('kapalı görev iptal edilebildi: ' + again.status);
    }
    return 'deadline → failed, aday rejected, exec kapandı, karar + olay, ikinci iptal 409';
  });

  console.log('');
  console.log('PASS ' + passed + '/' + TOTAL + ' — v7 ürün mekanikleri');
  return 0;
}

async function cleanup() {
  for (const child of children) {
    if (child.exitCode === null) { try { child.kill('SIGTERM'); } catch {} }
  }
  await sleep(300);
  for (const child of children) {
    if (child.exitCode === null) { try { child.kill('SIGKILL'); } catch {} }
  }
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  console.log('temizlik: süreçler kapatıldı');
}

let code = 0;
try {
  code = await main();
} catch (err) {
  console.log('');
  console.log('FAIL — ' + passed + '/' + TOTAL + ': ' + err.message);
  if (hub) console.log('--- hub ---\n' + String(hub.log).slice(-1200));
  code = 1;
} finally {
  await cleanup();
}
process.exit(code);
