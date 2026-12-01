#!/usr/bin/env node
// v7 ürün mekanikleri: generic repo (testCmd + writes[]), görev iptali,
// exec mutlak deadline, ilerleme görünürlüğü.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const TOTAL = 11;
let passed = 0;
const children = [];
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-room-v7-'));
let hub = null;
let base = '';
const tokens = {};

function spawnHub(env) {
  const child = spawn(process.execPath, ['hub.js'], {
    cwd: here,
    env: { ...process.env, PORT: '0', DATA_DIR: dataDir, GATE_SANDBOX: 'docker', ...env },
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
  hub = spawnHub({ MAX_EXEC_MS: '1200', HEARTBEAT_MS: '250' });
  const inv = await waitFor(hub, /BOOTSTRAP_INVITE (\S+)/);
  const ready = await waitFor(hub, /HUB_READY (\d+)/);
  base = 'http://127.0.0.1:' + ready[1];

  const login = expect(await api('POST', '/api/auth/login', { invite: inv[1], name: 'Deniz' }), 200, 'login');
  tokens.owner = login.token;
  const room = expect(await api('POST', '/api/rooms', { name: 'v7 Odası' }, tokens.owner), 201, 'oda');
  const bare = room.repo.bare;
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
    if (build.patchSha !== cand.patchSha) throw new Error('build patchSha adayın patchSha\'sına eşit değil');

    // Kabul testi worktree'ye yazsa bile commit'e yalnız aday yolları + scene.json girer.
    const strayTask = expect(await api('POST', '/api/tasks', {
      type: 'deterministic', title: 'test cikti sizmasi', spec: { note: 's' },
      testCmd: "node -e require('fs').writeFileSync('stray.txt','x')", writes: ['src/'],
    }, tokens.owner), 201, 'gorev').task;
    expect(await candidate(strayTask.id, { 'src/stray.txt': 'x' }), 201, 'aday');
    const strayMerge = await runGate(true);
    if (!strayMerge || strayMerge.merged !== true) throw new Error('stray görev merge olmadı: ' + JSON.stringify(strayMerge));
    execFileSync('git', ['-C', bare, 'cat-file', '-e', 'main:src/stray.txt']);
    let polluted = false;
    try {
      execFileSync('git', ['-C', bare, 'cat-file', '-e', 'main:stray.txt'], { stdio: ['ignore', 'pipe', 'pipe'] });
      polluted = true;
    } catch {}
    if (polluted) throw new Error('kabul testi dosyası main e sızdı');

    // Başka principal aynı runnerId'yi devralamaz; yeniden kayıt yalnız owner'a açık.
    const invite = expect(await api('POST', '/api/invites', {
      role: 'contributor', human_id: 'human-baska', model_family: 'family-z',
    }, tokens.owner), 201, 'davet');
    const other = expect(await api('POST', '/api/auth/login', { invite: invite.code, name: 'Baska' }), 200, 'login');
    const steal = await api('POST', '/api/runners', { runnerId: 'r1' }, other.token);
    if (steal.status !== 409 || steal.body.reason !== 'runner-taken') {
      throw new Error('runner devralındı: ' + steal.status + ' ' + JSON.stringify(steal.body));
    }

    return 'src/ kabul, objects/ 422, merge ok, build treeSha=merge+patchSha, sızıntı yok, runner-taken 409';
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
      testCmd: 'node --test', writes: ['src/'],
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

  await step(8, 'Runner verify ortasında 409 alsa da ölmez, sonraki işi alır', async () => {
    const runner = expect(await api('POST', '/api/runners', { runnerId: 'runner-deadline' }, tokens.owner), 201, 'runner');
    const child = spawn(process.execPath, ['runner-m1.js', '--id', 'runner-deadline', '--hub', base, '--token', runner.token], {
      cwd: here,
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.log = '';
    child.stdout.on('data', (c) => { child.log += c; });
    child.stderr.on('data', (c) => { child.log += c; });
    children.push(child);
    await waitFor(child, /hazır/, 15000);

    // Önceki adımlardan kalan açık adayları boşalt; yarış olmasın.
    let drained = false;
    for (let i = 0; i < 200; i += 1) {
      const st = expect(await api('GET', '/api/state', undefined, tokens.owner), 200, 'state');
      if (st.candidates.every((c) => c.status !== 'submitted')) { drained = true; break; }
      await sleep(100);
    }
    if (!drained) throw new Error('runner kuyruğu boşaltamadı:\n' + child.log.slice(-800));
    if (child.exitCode !== null) throw new Error('runner erken öldü: exit ' + child.exitCode + '\n' + child.log.slice(-800));

    // testCmd (sleep 2) görev deadline'ını aşar; heartbeat 250 ms ile verify
    // ortasında 409 alınır ve eski kod current.progress'te çökerdi.
    const slow = expect(await api('POST', '/api/tasks', {
      type: 'deterministic', title: 'deadline asan test', spec: { note: 'd' },
      testCmd: 'sleep 2', writes: ['src/'], deadlineMs: 800,
    }, tokens.owner), 201, 'gorev').task;
    expect(await candidate(slow.id, { 'src/deadline.txt': 'x' }), 201, 'aday');

    let failed = false;
    for (let i = 0; i < 80; i += 1) {
      await sleep(100);
      const st = expect(await api('GET', '/api/state', undefined, tokens.owner), 200, 'state');
      const row = st.tasks.find((x) => x.id === slow.id);
      if (row && row.status === 'failed') { failed = true; break; }
    }
    if (!failed) throw new Error('deadline görevi failed olmadı:\n' + child.log.slice(-800));
    await sleep(1500);
    if (child.exitCode !== null) throw new Error('runner 409 sonrası öldü: exit ' + child.exitCode + '\n' + child.log.slice(-1200));

    const follow = expect(await api('POST', '/api/tasks', {
      type: 'deterministic', title: 'runner devam isi', spec: { note: 'f' },
      testCmd: 'node --test', writes: ['src/'],
    }, tokens.owner), 201, 'gorev').task;
    expect(await candidate(follow.id, { 'src/after.txt': 'y' }), 201, 'aday');
    let merged = null;
    for (let i = 0; i < 200; i += 1) {
      await sleep(100);
      const st = expect(await api('GET', '/api/state', undefined, tokens.owner), 200, 'state');
      const row = st.tasks.find((x) => x.id === follow.id);
      if (row && row.status === 'merged') { merged = row; break; }
    }
    if (!merged) throw new Error('runner sonraki işi merge edemedi:\n' + child.log.slice(-1200));
    if (child.exitCode !== null) throw new Error('runner sonraki işten sonra öldü:\n' + child.log.slice(-1200));
    child.kill('SIGTERM');
    return 'deadline 409 verify ortasında, runner yaşadı, sonraki iş merge ' + merged.mergedSha.slice(0, 10);
  });

  await step(9, 'Çökme sonrası yarım kalan kazanan serbest bırakılır, iş yeniden merge olur', async () => {
    const startedAt = Date.now();
    const t = expect(await api('POST', '/api/tasks', {
      type: 'deterministic', title: 'cokme kurtarma', spec: { note: 'c' },
      testCmd: 'node -e setTimeout(process.exit,4000,0)', writes: ['src/'],
    }, tokens.owner), 201, 'gorev').task;
    const cand = expect(await candidate(t.id, { 'src/crash.txt': 'c' }), 201, 'aday').candidate;
    const claim = expect(await api('POST', '/api/exec/claim', {}, tokens.runner), 200, 'claim').exec;

    // Submit, hub'ı Gate içinde 4 sn bloke eder; yanıtı beklemeden SIGKILL.
    const pending = api('POST', '/api/exec/submit', {
      execId: claim.id, fence: claim.fence, result: { passed: true },
    }, tokens.runner).catch(() => null);
    await sleep(1200);
    if (hub.exitCode !== null) throw new Error('hub Gate sırasında erken çıktı');
    const gone = new Promise((resolve) => hub.once('exit', resolve));
    hub.kill('SIGKILL');
    await pending;
    await gone;

    // Aynı DATA_DIR; kısa lease açılışta eski exec'in kısılıp düşmesini sağlar.
    hub = spawnHub({ MAX_EXEC_MS: '1200', HEARTBEAT_MS: '250', LEASE_MS: '1000' });
    const restarted = await waitFor(hub, /HUB_READY (\d+)/);
    base = 'http://127.0.0.1:' + restarted[1];

    const st = expect(await api('GET', '/api/state', undefined, tokens.owner), 200, 'state');
    const task = st.tasks.find((x) => x.id === t.id);
    if (task.status !== 'open') throw new Error('görev open değil: ' + task.status);
    if (task.winnerCandidateId !== null) throw new Error('kazanan serbest bırakılmadı: ' + task.winnerCandidateId);
    const candRow = st.candidates.find((x) => x.id === cand.id);
    if (candRow.status !== 'submitted') throw new Error('aday submitted değil: ' + candRow.status);
    const beforeMain = st.room.repo.mainSha;

    let retry = null;
    for (let i = 0; i < 40; i += 1) {
      await sleep(100);
      const res = await api('POST', '/api/exec/claim', {}, tokens.runner);
      if (res.status === 200) { retry = res.body.exec; break; }
      if (res.status !== 204) throw new Error('retry claim HTTP ' + res.status);
    }
    if (!retry) throw new Error('yeni fence ile claim edilemedi');
    if (retry.fence <= claim.fence) throw new Error('fence artmadı: ' + claim.fence + '→' + retry.fence);
    const merged = expect(await api('POST', '/api/exec/submit', {
      execId: retry.id, fence: retry.fence, result: { passed: true },
    }, tokens.runner), 200, 'retry submit');
    if (merged.merged !== true) throw new Error('retry merge olmadı: ' + JSON.stringify(merged));

    const after = expect(await api('GET', '/api/state', undefined, tokens.owner), 200, 'state');
    const mergedTask = after.tasks.find((x) => x.id === t.id);
    if (mergedTask.status !== 'merged') throw new Error('görev merged değil: ' + mergedTask.status);
    if (after.room.repo.mainSha === beforeMain) throw new Error('main ilerlemedi');
    const rows = after.builds.filter((b) => b.candidateId === cand.id).map((b) => b.state);
    if (!rows.includes('building')) throw new Error('eski building satırı yok: ' + JSON.stringify(rows));
    if (!rows.includes('passed')) throw new Error('yeni passed satırı yok: ' + JSON.stringify(rows));
    return 'kazanan bırakıldı, fence ' + claim.fence + '→' + retry.fence + ', merge ' +
      merged.sha.slice(0, 10) + ', builds ' + rows.join('/') +
      ' (' + ((Date.now() - startedAt) / 1000).toFixed(1) + ' sn)';
  });

  await step(10, 'Async Gate: hub yanıt verir, Gate sıralanır, sandbox modu kanıtlanır', async () => {
    // (a) 4 sn süren Gate boyunca hub yanıt vermeli; submit yanıtı Gate bitince gelir.
    const longTask = expect(await api('POST', '/api/tasks', {
      type: 'deterministic', title: 'uzun gate', spec: { note: 'a' },
      testCmd: 'node -e setTimeout(process.exit,4000,0)', writes: ['src/'],
    }, tokens.owner), 201, 'gorev').task;
    expect(await candidate(longTask.id, { 'src/async.txt': 'a' }), 201, 'aday');
    const execA = expect(await api('POST', '/api/exec/claim', {}, tokens.runner), 200, 'claim').exec;
    const pendingGate = api('POST', '/api/exec/submit', {
      execId: execA.id, fence: execA.fence, result: { passed: true },
    }, tokens.runner).catch(() => null);
    await sleep(900);
    const t0 = Date.now();
    const live = await api('GET', '/api/state', undefined, tokens.owner);
    const rtt = Date.now() - t0;
    if (live.status !== 200) throw new Error('Gate sırasında state ' + live.status);
    if (rtt >= 1000) throw new Error('Gate sırasında state yavaş: ' + rtt + ' ms');
    const controller = new AbortController();
    const sseRes = await fetch(base + '/api/stream', {
      headers: { authorization: 'Bearer ' + tokens.owner }, signal: controller.signal,
    });
    const reader = sseRes.body.getReader();
    const first = await reader.read();
    const chunk = new TextDecoder().decode(first.value || new Uint8Array());
    try { await reader.cancel(); } catch {}
    controller.abort();
    if (!/event: state/.test(chunk)) throw new Error('SSE akışı yok: ' + chunk.slice(0, 120));
    const longResult = await pendingGate;
    if (!longResult || !longResult.body || longResult.body.merged !== true) throw new Error('uzun Gate merge olmadı: ' + JSON.stringify(longResult));

    // (b) İki ayrı görev aynı anda submit edilince Gate'ler serileşir: ikisi de
    // 1 sn test koşar; iç içe geçselerdi toplam ~1 sn, sıralıysa >= 2 sn sürer.
    async function pair(title, file) {
      const t = expect(await api('POST', '/api/tasks', {
        type: 'deterministic', title, spec: { note: 'q' },
        testCmd: 'node -e setTimeout(process.exit,1000,0)', writes: ['src/'],
      }, tokens.owner), 201, 'gorev').task;
      expect(await candidate(t.id, { [file]: 'x' }), 201, 'aday');
      const e = expect(await api('POST', '/api/exec/claim', {}, tokens.runner), 200, 'claim').exec;
      return e;
    }
    const e1 = await pair('seri gate 1', 'src/seri1.txt');
    const e2 = await pair('seri gate 2', 'src/seri2.txt');
    const started = Date.now();
    const [s1, s2] = await Promise.all([
      api('POST', '/api/exec/submit', { execId: e1.id, fence: e1.fence, result: { passed: true } }, tokens.runner),
      api('POST', '/api/exec/submit', { execId: e2.id, fence: e2.fence, result: { passed: true } }, tokens.runner),
    ]);
    const elapsed = Date.now() - started;
    if (!s1.body || s1.body.merged !== true || !s2.body || s2.body.merged !== true) {
      throw new Error('seri Gate merge yok: ' + JSON.stringify([s1.body, s2.body]));
    }
    if (elapsed < 1900) throw new Error('Gate iç içe geçti (mutex yok): ' + elapsed + ' ms');

    // (c) Docker kanıtı: log satırı + salt-okunur kök (EROFS) probe'u.
    if (!/sandbox=docker/.test(hub.log)) throw new Error('sandbox=docker log satırı yok: ' + hub.log.slice(-400));
    const probeTask = expect(await api('POST', '/api/tasks', {
      type: 'deterministic', title: 'salt okunur kok', spec: { note: 'p' },
      testCmd: 'node -e require("fs").writeFileSync("/probe.txt","x")', writes: ['src/'],
    }, tokens.owner), 201, 'gorev').task;
    expect(await candidate(probeTask.id, { 'src/probe.txt': 'x' }), 201, 'aday');
    const probe = await runGate(true);
    if (!probe || probe.merged === true) throw new Error('salt-okunur kök yazılabildi: ' + JSON.stringify(probe));
    if (probe.reason !== 'tests-failed') throw new Error('probe reason: ' + probe.reason);
    const probeOut = String((probe.gate && probe.gate.output) || '');
    if (!/EROFS|read-only/i.test(probeOut)) throw new Error('read-only kanıtı yok: ' + probeOut.slice(-300));

    // (d) GATE_SANDBOX=none ikinci hub: yerel modda da merge olur, log doğru modu yazar.
    const noneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-room-v7-none-'));
    const noneHub = spawnHub({ GATE_SANDBOX: 'none', DATA_DIR: noneDir });
    const savedBase = base;
    try {
      const noneInv = await waitFor(noneHub, /BOOTSTRAP_INVITE (\S+)/);
      const noneReady = await waitFor(noneHub, /HUB_READY (\d+)/);
      base = 'http://127.0.0.1:' + noneReady[1];
      const noneOwner = expect(await api('POST', '/api/auth/login', { invite: noneInv[1], name: 'NoneDeniz' }), 200, 'none login').token;
      const noneRoom = expect(await api('POST', '/api/rooms', { name: 'none oda' }, noneOwner), 201, 'none oda');
      const noneState = expect(await api('GET', '/api/state', undefined, noneOwner), 200, 'none state');
      const nr = expect(await api('POST', '/api/runners', { runnerId: 'none-r1' }, noneOwner), 201, 'none runner');
      const noneTask = expect(await api('POST', '/api/tasks', {
        type: 'deterministic', title: 'none gate', spec: { note: 'n' },
        testCmd: 'node --test', writes: ['src/'],
      }, noneOwner), 201, 'none gorev').task;
      expect(await api('POST', '/api/candidates', {
        taskId: noneTask.id, baseSha: noneState.room.repo.mainSha, files: { 'src/none.txt': 'n' },
      }, noneOwner), 201, 'none aday');
      const nc = expect(await api('POST', '/api/exec/claim', {}, nr.token), 200, 'none claim').exec;
      const nm = expect(await api('POST', '/api/exec/submit', {
        execId: nc.id, fence: nc.fence, result: { passed: true },
      }, nr.token), 200, 'none submit');
      if (nm.merged !== true) throw new Error('sandbox=none merge olmadı: ' + JSON.stringify(nm));
      if (!/sandbox=none/.test(noneHub.log)) throw new Error('sandbox=none log satırı yok: ' + noneHub.log.slice(-400));
    } finally {
      base = savedBase;
      try { noneHub.kill('SIGTERM'); } catch {}
      await sleep(200);
      try { fs.rmSync(noneDir, { recursive: true, force: true }); } catch {}
    }

    return 'state RTT ' + rtt + ' ms + SSE canlı, seri Gate ' + elapsed + ' ms, sandbox=docker + EROFS probe, sandbox=none merge';
  });

  await step(11, 'Sandbox backend kanıtla seçilir: auto fail-closed, async probe, microvm fail-closed', async () => {
    const msbAvailable = (() => {
      try {
        execFileSync('sh', ['-c', 'command -v msb'], { stdio: ['ignore', 'pipe', 'ignore'] });
        return true;
      } catch {
        return false;
      }
    })();
    const savedBase = base;

    // Minimal PATH: node + git sembolleri — docker/msb yok. Aday komutu kaçarsa
    // node bulunur ve sentinel yazılır; böylece 'hiç koşmadı' kanıtı gerçek olur.
    const minDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-room-v7-path-'));
    fs.symlinkSync(process.execPath, path.join(minDir, 'node'));
    fs.symlinkSync(execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim(), path.join(minDir, 'git'));
    const minPath = minDir;

    async function bootHub(env, dirPrefix, label, testCmd, file, runnerId) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), dirPrefix));
      const hub = spawnHub({ ...env, DATA_DIR: dir });
      const inv = await waitFor(hub, /BOOTSTRAP_INVITE (\S+)/);
      const ready = await waitFor(hub, /HUB_READY (\d+)/);
      base = 'http://127.0.0.1:' + ready[1];
      const owner = expect(await api('POST', '/api/auth/login', { invite: inv[1], name: label }), 200, label + ' login').token;
      expect(await api('POST', '/api/rooms', { name: label + ' oda' }, owner), 201, label + ' oda');
      const runner = expect(await api('POST', '/api/runners', { runnerId }, owner), 201, label + ' runner');
      const st = expect(await api('GET', '/api/state', undefined, owner), 200, label + ' state');
      const task = expect(await api('POST', '/api/tasks', {
        type: 'deterministic', title: label + ' gorevi', spec: { note: 'x' },
        testCmd, writes: ['src/'],
      }, owner), 201, label + ' gorev').task;
      const cand = expect(await api('POST', '/api/candidates', {
        taskId: task.id, baseSha: st.room.repo.mainSha, files: { [file]: 'x' },
      }, owner), 201, label + ' aday').candidate;
      return { hub, dir, owner, runner, task, cand, mainSha: st.room.repo.mainSha };
    }
    async function dropHub(entry) {
      try { entry.hub.kill('SIGTERM'); } catch {}
      await sleep(200);
      try { fs.rmSync(entry.dir, { recursive: true, force: true }); } catch {}
    }
    async function submit(entry, exec, label) {
      return api('POST', '/api/exec/submit', {
        execId: exec.id, fence: exec.fence, result: { passed: true },
      }, entry.runner.token).then((res) => ({ res, label }));
    }

    try {
      // (a) auto: probe kanıtı seçimi belirler; kanıtlanmış backend'de küçük iş merge olur.
      let probeDetail = '';
      const auto = await bootHub({ GATE_SANDBOX: 'auto' }, 'agent-room-v7-auto-', 'AutoDeniz', 'node --test', 'src/auto.txt', 'auto-r1');
      try {
        const c = expect(await api('POST', '/api/exec/claim', {}, auto.runner.token), 200, 'auto claim').exec;
        const m = expect(await api('POST', '/api/exec/submit', {
          execId: c.id, fence: c.fence, result: { passed: true },
        }, auto.runner.token), 200, 'auto submit');
        if (m.merged !== true) throw new Error('auto gate merge olmadı: ' + JSON.stringify(m));
        const micro = /\[gate\] sandbox-probe microvm=(ok|untrusted|yok)/.exec(auto.hub.log);
        const dock = /\[gate\] sandbox-probe docker=(ok|untrusted|yok)/.exec(auto.hub.log);
        if (!micro) throw new Error('microvm probe satırı yok: ' + auto.hub.log.slice(-800));
        if (!dock) throw new Error('docker probe satırı yok: ' + auto.hub.log.slice(-800));
        const expected = micro[1] === 'ok' ? 'microvm' : dock[1] === 'ok' ? 'docker' : 'none';
        if (expected === 'none') throw new Error('auto kanıtlanmış backend bulamadı: microvm=' + micro[1] + ' docker=' + dock[1]);
        const used = [...auto.hub.log.matchAll(/\[gate\] sandbox=(docker|microvm|none) test=/g)].map((x) => x[1]);
        if (!used.length) throw new Error('gate sandbox= log satırı yok');
        const mismatch = used.find((mode) => mode !== expected);
        if (mismatch) {
          throw new Error('seçilen mod probe ile uyuşmuyor: microvm=' + micro[1] + ' docker=' + dock[1] +
            ' beklenen=' + expected + ' kullanılan=' + mismatch);
        }
        const microLine = (/\[gate\] sandbox-probe microvm=[^\n]*/.exec(auto.hub.log) || [''])[0];
        const dockLine = (/\[gate\] sandbox-probe docker=[^\n]*/.exec(auto.hub.log) || [''])[0];
        probeDetail = microLine + ' | ' + dockLine + ' → sandbox=' + expected;
      } finally {
        await dropHub(auto);
      }

      // (b) auto: doğrulanmış backend yoksa fail-closed; aday komutu hiç koşmaz (sentinel yok).
      let autoFailDetail = '';
      {
        const sentinelDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-room-v7-sentinel-'));
        const sentinel = path.join(sentinelDir, 'auto-sentinel');
        const testCmd = 'node -e require("fs").writeFileSync(' + JSON.stringify(sentinel) + ',"x")';
        const fc = await bootHub({ GATE_SANDBOX: 'auto', PATH: minPath, MAX_EXEC_MS: '60000' },
          'agent-room-v7-fcauto-', 'FailAuto', testCmd, 'src/fcauto.txt', 'fcauto-r1');
        try {
          const c = expect(await api('POST', '/api/exec/claim', {}, fc.runner.token), 200, 'fc-auto claim').exec;
          const res = await api('POST', '/api/exec/submit', {
            execId: c.id, fence: c.fence, result: { passed: true },
          }, fc.runner.token);
          if (res.status !== 409 || res.body.reason !== 'sandbox-untrusted') {
            throw new Error('auto fail-closed değil: ' + res.status + ' ' + JSON.stringify(res.body));
          }
          if (fs.existsSync(sentinel)) throw new Error('auto fail-closed aday komutunu koştu (sentinel var)');
          if (!/sandbox-probe microvm=yok/.test(fc.hub.log) || !/sandbox-probe docker=yok/.test(fc.hub.log)) {
            throw new Error('yok probe satırları eksik: ' + fc.hub.log.slice(-800));
          }
          if (/\[gate\] sandbox=(docker|microvm|none) test=/.test(fc.hub.log)) {
            throw new Error('fail-closed gate aday komutu çağırdı');
          }
          const after = expect(await api('GET', '/api/state', undefined, fc.owner), 200, 'fc-auto state');
          const buildRow = after.builds.find((b) => b.candidateId === fc.cand.id);
          if (!buildRow || buildRow.state !== 'failed') throw new Error('fc-auto build failed değil: ' + JSON.stringify(buildRow));
          if (after.room.repo.mainSha !== fc.mainSha) throw new Error('fc-auto main ilerledi');
          autoFailDetail = 'auto fail-closed 409 sandbox-untrusted, sentinel yok';
        } finally {
          await dropHub(fc);
          fs.rmSync(sentinelDir, { recursive: true, force: true });
        }
      }

      // (c) explicit docker da aynı PATH'te fail-closed; aday komutu koşmaz.
      let dockerFailDetail = '';
      {
        const sentinelDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-room-v7-sentinel-'));
        const sentinel = path.join(sentinelDir, 'docker-sentinel');
        const testCmd = 'node -e require("fs").writeFileSync(' + JSON.stringify(sentinel) + ',"x")';
        const fc = await bootHub({ GATE_SANDBOX: 'docker', PATH: minPath, MAX_EXEC_MS: '60000' },
          'agent-room-v7-fcdocker-', 'FailDocker', testCmd, 'src/fcdocker.txt', 'fcdocker-r1');
        try {
          const c = expect(await api('POST', '/api/exec/claim', {}, fc.runner.token), 200, 'fc-docker claim').exec;
          const res = await api('POST', '/api/exec/submit', {
            execId: c.id, fence: c.fence, result: { passed: true },
          }, fc.runner.token);
          if (res.status !== 409 || res.body.reason !== 'sandbox-untrusted') {
            throw new Error('explicit docker fail-closed değil: ' + res.status + ' ' + JSON.stringify(res.body));
          }
          if (fs.existsSync(sentinel)) throw new Error('explicit docker aday komutunu koştu (sentinel var)');
          if (!/sandbox-probe docker=yok/.test(fc.hub.log)) throw new Error('docker=yok probe satırı yok: ' + fc.hub.log.slice(-600));
          dockerFailDetail = 'explicit docker 409 sandbox-untrusted, sentinel yok';
        } finally {
          await dropHub(fc);
          fs.rmSync(sentinelDir, { recursive: true, force: true });
        }
      }

      // (d) async probe: askıda kalan docker probe'u hub'ı dondurmaz; eşzamanlı submit tek probe paylaşır.
      let asyncDetail = '';
      {
        const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-room-v7-fakedocker-'));
        const fakeDocker = path.join(fakeDir, 'docker');
        fs.writeFileSync(fakeDocker,
          '#!/bin/sh\nfor a in "$@"; do\n  if [ "$a" = "run" ]; then sleep 5; exit 1; fi\ndone\nexit 0\n');
        fs.chmodSync(fakeDocker, 0o755);
        const live = await bootHub({ GATE_SANDBOX: 'auto', PATH: fakeDir + ':' + minPath, MAX_EXEC_MS: '60000' },
          'agent-room-v7-async-', 'AsyncDeniz', 'node --test', 'src/async1.txt', 'async-r1');
        try {
          const st = expect(await api('GET', '/api/state', undefined, live.owner), 200, 'async state');
          const task2 = expect(await api('POST', '/api/tasks', {
            type: 'deterministic', title: 'async ikinci gorev', spec: { note: 'y' },
            testCmd: 'node --test', writes: ['src/'],
          }, live.owner), 201, 'async gorev2').task;
          expect(await api('POST', '/api/candidates', {
            taskId: task2.id, baseSha: st.room.repo.mainSha, files: { 'src/async2.txt': 'y' },
          }, live.owner), 201, 'async aday2');
          const c1 = expect(await api('POST', '/api/exec/claim', {}, live.runner.token), 200, 'async claim1').exec;
          const c2 = expect(await api('POST', '/api/exec/claim', {}, live.runner.token), 200, 'async claim2').exec;
          const p1 = submit(live, c1, 'async submit1');
          const p2 = submit(live, c2, 'async submit2');
          const rtts = [];
          const until = Date.now() + 4000;
          while (Date.now() < until) {
            const t0 = Date.now();
            const s = await api('GET', '/api/state', undefined, live.owner);
            if (s.status !== 200) throw new Error('probe sırasında state ' + s.status);
            rtts.push(Date.now() - t0);
            await sleep(150);
          }
          const worst = Math.max(...rtts);
          if (worst >= 1000) throw new Error('probe hub olay döngüsünü bloke etti: en yavaş state ' + worst + ' ms');
          const [r1, r2] = await Promise.all([p1, p2]);
          if (r1.res.status !== 409 || r1.res.body.reason !== 'sandbox-untrusted' ||
              r2.res.status !== 409 || r2.res.body.reason !== 'sandbox-untrusted') {
            throw new Error('async fail-closed değil: ' + JSON.stringify([r1.res.status, r1.res.body, r2.res.status, r2.res.body]).slice(0, 500));
          }
          const microCount = (live.hub.log.match(/\[gate\] sandbox-probe microvm=/g) || []).length;
          const dockCount = (live.hub.log.match(/\[gate\] sandbox-probe docker=/g) || []).length;
          if (microCount !== 1 || dockCount !== 1) {
            throw new Error('probe satırları paylaşılmadı: microvm=' + microCount + ' docker=' + dockCount);
          }
          asyncDetail = 'probe RTT max ' + worst + ' ms (<1000), 2 submit → 1 probe/mode, 409 fail-closed';
        } finally {
          await dropHub(live);
          fs.rmSync(fakeDir, { recursive: true, force: true });
        }
      }

      // (e) microVM gerçek makinede: explicit fail-closed + yalnız güvenilen kodda plumbing.
      let msbDetail = 'msb yok, atlandı';
      if (msbAvailable) {
        const fc = await bootHub({ GATE_SANDBOX: 'microvm', MAX_EXEC_MS: '60000' },
          'agent-room-v7-fcmsb-', 'FailMicro', 'node --test', 'src/fcmsb.txt', 'fcmsb-r1');
        let fcOut = '';
        try {
          const c = expect(await api('POST', '/api/exec/claim', {}, fc.runner.token), 200, 'fc-msb claim').exec;
          const res = await api('POST', '/api/exec/submit', {
            execId: c.id, fence: c.fence, result: { passed: true },
          }, fc.runner.token);
          if (res.status !== 409 || res.body.reason !== 'sandbox-untrusted') {
            throw new Error('explicit microvm fail-closed değil: ' + res.status + ' ' + JSON.stringify(res.body));
          }
          fcOut = String((res.body.gate && res.body.gate.output) || '');
          if (!/microvm/.test(fcOut)) throw new Error('fail-closed gerekçesi backend adını içermiyor: ' + fcOut);
          const after = expect(await api('GET', '/api/state', undefined, fc.owner), 200, 'fc-msb state');
          const candRow = after.candidates.find((x) => x.id === fc.cand.id);
          if (!candRow || candRow.status !== 'rejected') throw new Error('fc-msb aday rejected değil: ' + JSON.stringify(candRow));
          const buildRow = after.builds.find((b) => b.candidateId === fc.cand.id);
          if (!buildRow || buildRow.state !== 'failed') throw new Error('fc-msb build failed değil: ' + JSON.stringify(buildRow));
          if (after.room.repo.mainSha !== fc.mainSha) throw new Error('fc-msb main ilerledi');
          msbDetail = 'explicit microvm 409 sandbox-untrusted, build failed';
        } finally {
          await dropHub(fc);
        }

        const msbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-room-v7-msb-'));
        const msbName = 'agent-room-demo-plumb-' + process.pid;
        try {
          fs.writeFileSync(path.join(msbDir, 'trusted.test.mjs'),
            "import test from 'node:test';\nimport assert from 'node:assert';\ntest('trusted', () => assert.equal(1, 1));\n");
          const msbOut = execFileSync('msb', [
            'run', 'node:22-alpine', '--no-tty', '--no-net', '--security', 'restricted', '-u', '1000:1000',
            '-n', msbName, '--timeout', '60s', '-v', msbDir + ':/work:uid=1000,gid=1000',
            '--', 'sh', '-c', 'id -u && cd /work && node --test',
          ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 });
          if (!/^1000\n/.test(msbOut) || !/# pass 1/.test(msbOut)) throw new Error('microvm plumbing pass yok: ' + msbOut.slice(-300));
          msbDetail += '; microvm plumbing pass 1 (trusted kod, uid 1000)';
        } finally {
          try { execFileSync('msb', ['rm', '-f', msbName], { stdio: 'ignore', timeout: 15000 }); } catch {}
          try { fs.rmSync(msbDir, { recursive: true, force: true }); } catch {}
        }
      } else {
        console.log('NOT: msb yok — explicit microvm ve plumbing alt-adımları atlandı');
      }

      return probeDetail + '; ' + autoFailDetail + '; ' + dockerFailDetail + '; ' + asyncDetail + '; ' + msbDetail;
    } finally {
      base = savedBase;
      try { fs.rmSync(minDir, { recursive: true, force: true }); } catch {}
    }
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
