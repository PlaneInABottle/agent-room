#!/usr/bin/env node
// M1 uçtan uca: gerçek HTTP, gerçek git, gerçek SQLite; PASS/FAIL adımları.

import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { verifyEventRows } from './lib/m1/events-chain.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const TOTAL_STEPS = 9;
const HARD_LIMIT_MS = 180000;
const START = Date.now();
const KEEP = process.argv.includes('--keep');
const VITRIN_PORT = Number(process.env.VITRIN_PORT || 8788);

const children = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const seconds = () => ((Date.now() - START) / 1000).toFixed(1);

let dataDir = '';
let base = '';
let vitrinBase = '';
let hub = null;
let vitrin = null;
let repo = null;
let passedCount = 0;
const tokens = {};
const runnerChildren = new Map();

function spawnChild(label, args, extraEnv = {}) {
  const child = spawn(process.execPath, args, {
    cwd: here,
    env: { ...process.env, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.label = label;
  child.log = '';
  child.stdout.on('data', (chunk) => { child.log += chunk; });
  child.stderr.on('data', (chunk) => { child.log += chunk; });
  children.push(child);
  return child;
}

async function waitForLine(label, child, regex, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const match = regex.exec(child.log);
    if (match) return match;
    if (child.exitCode !== null) {
      throw new Error(label + ' erken çıktı (' + child.exitCode + '): ' + child.log.trim().slice(-1200));
    }
    await sleep(50);
  }
  throw new Error(label + ' ' + timeoutMs + ' ms içinde hazır olmadı: ' + child.log.trim().slice(-1200));
}

async function waitForExit(child, timeoutMs = 20000) {
  if (child.exitCode !== null) return child.exitCode;
  return await Promise.race([
    new Promise((resolve) => child.once('exit', (code) => resolve(code))),
    sleep(timeoutMs).then(() => {
      throw new Error(child.label + ' çıkmadı');
    }),
  ]);
}

async function api(method, pathname, body, token) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = 'Bearer ' + token;
  const res = await fetch(base + pathname, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {}
  }
  return { status: res.status, body: parsed, text };
}

function expectStatus(result, status, label) {
  if (result.status !== status) {
    throw new Error(label + ': HTTP ' + result.status + ' ' + (result.text || '').slice(0, 400));
  }
  return result.body;
}

async function getState() {
  return expectStatus(await api('GET', '/api/state'), 200, 'GET /api/state');
}

async function waitForState(description, timeoutMs, predicate) {
  const deadline = Math.min(Date.now() + timeoutMs, START + HARD_LIMIT_MS);
  let last = null;
  while (Date.now() < deadline) {
    last = await getState();
    const value = predicate(last);
    if (value !== undefined && value !== null && value !== false) return { state: last, value };
    await sleep(100);
  }
  throw new Error(description + ' — ' + timeoutMs + ' ms içinde gerçekleşmedi');
}

async function step(number, title, fn) {
  try {
    const detail = await fn();
    passedCount += 1;
    console.log('PASS ' + number + ' — ' + title + (detail ? ': ' + detail : ''));
  } catch (err) {
    console.log('FAIL ' + number + ' — ' + title + ': ' + err.message);
    throw err;
  }
}

async function login(invite, name) {
  const result = expectStatus(await api('POST', '/api/auth/login', { invite, name }), 200, 'login ' + name);
  return { token: result.token, principal: result.principal };
}

function gitCount(bare) {
  return Number(execFileSync('git', ['-C', bare, 'rev-list', '--count', 'main'], { encoding: 'utf8' }).trim());
}

function gitObjects(bare) {
  const raw = execFileSync('git', ['-C', bare, 'ls-tree', '-r', '--name-only', 'main', 'objects/'], { encoding: 'utf8' }).trim();
  return raw ? raw.split('\n').filter((name) => name.endsWith('.json')) : [];
}

function objectFile(object) {
  return 'objects/' + object.id + '.json';
}

function objectFiles(objects) {
  const files = {};
  for (const object of objects) files[objectFile(object)] = JSON.stringify(object, null, 2) + '\n';
  return files;
}

async function createTask(ownerToken, type, title, spec) {
  const body = expectStatus(await api('POST', '/api/tasks', { type, title, spec }, ownerToken), 201, 'görev: ' + title);
  return body.task;
}

// --- MCP istemcisi (demo) ------------------------------------------------

function startMcp(token) {
  const child = spawn(process.execPath, ['mcp.mjs'], {
    cwd: here,
    env: { ...process.env, AGENT_ROOM_HUB: base, AGENT_ROOM_TOKEN: token },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.label = 'mcp';
  child.log = '';
  child.stderr.on('data', (chunk) => { child.log += chunk; });
  children.push(child);

  let buffer = '';
  let seq = 0;
  const pending = new Map();
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index = buffer.indexOf('\n');
    while (index !== -1) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf('\n');
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      const resolve = pending.get(msg.id);
      if (resolve) {
        pending.delete(msg.id);
        resolve(msg);
      }
    }
  });

  function request(method, params) {
    const id = ++seq;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('MCP zaman aşımı: ' + method));
      }, 10000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      });
    });
  }

  return { child, request };
}

function toolPayload(result) {
  const text = result?.content?.[0]?.text;
  if (!text) throw new Error('MCP içerik boş');
  return JSON.parse(text);
}

// --- ana senaryo ---------------------------------------------------------

let detTasks = [];
let judgmentTask = null;
let spikeTask = null;
let hubPort = 0;
let candAId = null;
let judgmentSummary = null;
const runnerTokens = {};

async function main() {
  console.log('Sahne Odası M1 — uçtan uca senaryo');
  console.log('');

  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-room-m1-'));
  hub = spawnChild('hub', ['hub.js'], { PORT: '0', DATA_DIR: dataDir, LEASE_MS: '6000', OFFLINE_MS: '4000' });
  const ready = await waitForLine('hub', hub, /HUB_READY (\d+)/);
  const bootstrap = await waitForLine('hub', hub, /BOOTSTRAP_INVITE (\S+)/);
  hubPort = Number(ready[1]);
  base = 'http://127.0.0.1:' + hubPort;

  await step(1, '3 kullanıcı davetle girer, roller ve yetki negatifleri doğru', async () => {
    const owner = await login(bootstrap[1], 'Deniz');
    if (owner.principal.role !== 'owner') throw new Error('owner rolü ' + owner.principal.role);
    if (owner.principal.humanId !== 'owner-human' || owner.principal.modelFamily !== 'human') {
      throw new Error('owner kimliği: ' + JSON.stringify(owner.principal));
    }
    tokens.owner = owner.token;

    const inv1 = expectStatus(await api('POST', '/api/invites', {
      role: 'contributor',
      human_id: 'human-ela',
      model_family: 'family-a',
    }, owner.token), 201, 'davet 1');
    const inv2 = expectStatus(await api('POST', '/api/invites', {
      role: 'contributor',
      human_id: 'human-kerem',
      model_family: 'family-b',
    }, owner.token), 201, 'davet 2');
    const c1 = await login(inv1.code, 'Ela');
    const c2 = await login(inv2.code, 'Kerem');
    if (c1.principal.role !== 'contributor' || c2.principal.role !== 'contributor') {
      throw new Error('contributor rolleri: ' + c1.principal.role + ', ' + c2.principal.role);
    }
    if (c1.principal.humanId !== 'human-ela' || c1.principal.modelFamily !== 'family-a') {
      throw new Error('c1 kimliği: ' + JSON.stringify(c1.principal));
    }
    if (c2.principal.humanId !== 'human-kerem' || c2.principal.modelFamily !== 'family-b') {
      throw new Error('c2 kimliği: ' + JSON.stringify(c2.principal));
    }
    tokens.c1 = c1.token;
    tokens.c2 = c2.token;
    tokens.c1name = c1.principal.name;
    tokens.c2name = c2.principal.name;

    const forbidden = await api('POST', '/api/invites', { role: 'contributor' }, c1.token);
    if (forbidden.status !== 403) throw new Error('contributor davet açabildi: HTTP ' + forbidden.status);
    const badInvite = await api('POST', '/api/auth/login', { invite: 'inv_yok', name: 'Yabancı' });
    if (badInvite.status !== 401) throw new Error('geçersiz davet HTTP ' + badInvite.status);

    return 'owner=Deniz (owner-human/human), contributor=Ela (family-a)+Kerem (family-b); davet 403, geçersiz davet 401';
  });

  await step(2, 'owner oda + repo açar, 6 deterministik + 1 muglak + 1 spike görev tanımlar', async () => {
    const created = expectStatus(await api('POST', '/api/rooms', { name: 'Sahne Odası' }, tokens.owner), 201, 'oda');
    if (created.room.repo.commitCount !== 1) throw new Error('başlangıç commit ' + created.room.repo.commitCount);
    if (!fs.existsSync(created.repo.bare) || !fs.existsSync(created.repo.work)) throw new Error('repo dizinleri yok');
    repo = created.repo;

    const templates = [
      { id: 'kutu-kirmizi', kind: 'box', position: [-2.6, 0.5, -2.2], scale: [1, 1, 1], color: '#e63946', rotation: [0, 0.35, 0] },
      { id: 'kure-mavi', kind: 'sphere', position: [2.4, 0.75, -1.8], scale: [1, 1, 1], color: '#457b9d', rotation: [0, 0, 0], motion: { kind: 'orbit', radius: 3, speed: 0.8 } },
      { id: 'koni-sari', kind: 'cone', position: [0, 0.95, 0.2], scale: [1.1, 1.9, 1.1], color: '#e9c46a', rotation: [0, 0, 0], motion: { kind: 'spin', speed: 1.5 } },
      { id: 'kutu-yesil', kind: 'box', position: [3, 0.6, 2.4], scale: [1.2, 1.2, 1.2], color: '#2a9d8f', rotation: [0, -0.4, 0], motion: { kind: 'bob', amplitude: 0.8, speed: 2 } },
      { id: 'kure-mor', kind: 'sphere', position: [-3, 0.55, 2.6], scale: [0.9, 0.9, 0.9], color: '#6d597a', rotation: [0, 0, 0] },
      { id: 'kutu-turuncu', kind: 'box', position: [0.6, 0.4, 3.2], scale: [0.8, 0.8, 0.8], color: '#f4a261', rotation: [0, 0.2, 0] },
    ];
    detTasks = [];
    for (const template of templates) {
      const task = await createTask(tokens.owner, 'deterministic', 'Obje: ' + template.id, {
        objectId: template.id,
        template,
        note: 'objects/' + template.id + '.json üret',
      });
      detTasks.push(task);
    }
    judgmentTask = await createTask(tokens.owner, 'judgment', 'Sahne kompozisyonu', {
      count: 3,
      note: '3 objelik dengeli kompozisyon; rubrik 5 kriter',
    });
    spikeTask = await createTask(tokens.owner, 'spike', 'Hangi renk paleti daha iyi?', {
      question: 'Hangi renk paleti daha iyi?',
      options: ['sıcak', 'soğuk'],
    });

    const state = await getState();
    const counts = { deterministic: 0, judgment: 0, spike: 0 };
    for (const task of state.tasks) counts[task.type] += 1;
    if (state.tasks.length !== 8 || counts.deterministic !== 6 || counts.judgment !== 1 || counts.spike !== 1) {
      throw new Error('görev dağılımı: ' + JSON.stringify(counts));
    }
    if (state.tasks.find((task) => task.type === 'judgment').rubric.length !== 5) throw new Error('rubrik 5 kriter değil');
    if (gitCount(repo.bare) !== 1) throw new Error('bare commit ' + gitCount(repo.bare));

    vitrin = spawnChild('vitrin', ['vitrin.js', '--repo', repo.bare, '--port', String(VITRIN_PORT)]);
    const vitrinReady = await waitForLine('vitrin', vitrin, /VITRIN_READY (\d+)/);
    if (Number(vitrinReady[1]) !== VITRIN_PORT) throw new Error('vitrin port ' + vitrinReady[1]);
    vitrinBase = 'http://127.0.0.1:' + vitrinReady[1];

    return '8 görev (6 deterministik, 1 muglak, 1 spike), commit 1, vitrin ' + vitrinReady[1];
  });

  await step(3, '2 runner bağlandı; deterministik görevler doğrulandı ve main\'e merge edildi', async () => {
    const r1 = expectStatus(await api('POST', '/api/runners', { runnerId: 'runner-1' }, tokens.owner), 201, 'runner-1');
    runnerTokens[r1.runnerId] = r1.token;

    const brain = spawnChild('brain', ['brain.mjs'], { AGENT_ROOM_HUB: base, AGENT_ROOM_TOKEN: tokens.c1 });
    const brainCode = await waitForExit(brain, 30000);
    if (brainCode !== 0) throw new Error('brain çıktı ' + brainCode + ': ' + brain.log.trim().slice(-800));
    const submitted = await waitForState('6 aday', 20000, (state) => {
      const count = state.candidates.filter((candidate) => candidate.brain === 'example-brain').length;
      return count === 6 ? count : undefined;
    });
    if (submitted.value !== 6) throw new Error('aday ' + submitted.value);

    runnerChildren.set('runner-1', spawnChild('runner-1', ['runner-m1.js', '--id', 'runner-1', '--hub', base, '--token', r1.token]));
    await waitForState('runner-1 iş aldı', 20000, (state) => {
      const runner = state.runners.find((item) => item.id === 'runner-1');
      return runner && runner.status === 'working' ? true : undefined;
    });

    const r2 = expectStatus(await api('POST', '/api/runners', { runnerId: 'runner-2' }, tokens.owner), 201, 'runner-2');
    runnerTokens[r2.runnerId] = r2.token;
    runnerChildren.set('runner-2', spawnChild('runner-2', ['runner-m1.js', '--id', 'runner-2', '--hub', base, '--token', r2.token]));

    const merged = await waitForState('6 deterministik merge', 60000, (state) => {
      const done = state.tasks.filter((task) => task.type === 'deterministic' && task.status === 'merged').length;
      return done === 6 ? state : undefined;
    });
    const state = merged.value;
    const bothWorked = state.runners.filter((runner) => ['runner-1', 'runner-2'].includes(runner.id) && runner.verified > 0);
    if (bothWorked.length !== 2) {
      throw new Error('runner doğrulamaları: ' + JSON.stringify(state.runners.map((runner) => [runner.id, runner.verified])));
    }
    if (gitCount(repo.bare) !== 7) throw new Error('commit ' + gitCount(repo.bare));
    if (gitObjects(repo.bare).length !== 6) throw new Error('obje ' + gitObjects(repo.bare).length);
    const gateEvents = state.events.filter((event) => event.type === 'gate.passed');
    if (gateEvents.length < 6) throw new Error('gate.passed olayı ' + gateEvents.length);
    if (!gateEvents.every((event) => event.data.tests && event.data.tests.pass >= 3)) {
      throw new Error('gate test sayısı düşük: ' + JSON.stringify(gateEvents.map((event) => event.data.tests)));
    }
    const brains = new Set(state.candidates.filter((candidate) => candidate.brain === 'example-brain').map((candidate) => candidate.producer));
    if (brains.size !== 1) throw new Error('beyan üreticileri: ' + [...brains].join(', '));

    return '6/6 merge, commit 7, obje 6, runner-1/2 doğruladı; örnek beyan ' + [...brains][0];
  });

  await step(4, 'muglak: MCP adayı, model ailesi/insan oyu, Sybil tek oy, self-review 403, owner kararı + merge', async () => {
    const state0 = await getState();
    const baseSha = state0.room.repo.mainSha;
    const compA = [
      { id: 'komp-1', kind: 'sphere', position: [0, 0.55, 0], scale: [0.9, 0.9, 0.9], color: '#e9c46a', rotation: [0, 0, 0] },
      { id: 'komp-2', kind: 'cone', position: [-1.4, 0.6, 0.4], scale: [0.8, 1.2, 0.8], color: '#2a9d8f', rotation: [0, 0, 0] },
      { id: 'komp-3', kind: 'box', position: [1.4, 0.45, 0.4], scale: [0.9, 0.9, 0.9], color: '#e63946', rotation: [0, 0.3, 0] },
    ];
    const compB = [
      { id: 'komp-b1', kind: 'box', position: [0, 0.5, 0], scale: [1, 1, 1], color: '#457b9d', rotation: [0, 0, 0] },
      { id: 'komp-b2', kind: 'sphere', position: [1.5, 0.5, 1], scale: [0.8, 0.8, 0.8], color: '#f4a261', rotation: [0, 0, 0] },
      { id: 'komp-b3', kind: 'cone', position: [-1.5, 0.5, 1], scale: [0.8, 1, 0.8], color: '#6d597a', rotation: [0, 0, 0] },
    ];

    // Aynı human_id'li ikinci principal (Sybil) ve aynı aileden ikinci insan.
    const invSybil = expectStatus(await api('POST', '/api/invites', {
      role: 'contributor',
      human_id: 'human-kerem',
      model_family: 'family-c',
    }, tokens.owner), 201, 'sybil daveti');
    const invSameFamily = expectStatus(await api('POST', '/api/invites', {
      role: 'contributor',
      human_id: 'human-ayse',
      model_family: 'family-b',
    }, tokens.owner), 201, 'aynı aile daveti');
    const sybil = await login(invSybil.code, 'Kerem-2');
    const sameFamily = await login(invSameFamily.code, 'Ayse');
    if (sybil.principal.humanId !== 'human-kerem' || sybil.principal.modelFamily !== 'family-c') {
      throw new Error('sybil kimliği: ' + JSON.stringify(sybil.principal));
    }

    const mcp = startMcp(tokens.c1);
    const init = await mcp.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'demo', version: '0.1.0' },
    });
    if (!init.serverInfo || init.serverInfo.name !== 'agent-room') throw new Error('MCP initialize: ' + JSON.stringify(init).slice(0, 200));
    const listed = await mcp.request('tools/list', {});
    const names = listed.tools.map((tool) => tool.name).sort().join(',');
    if (listed.tools.length !== 5) throw new Error('MCP araç sayısı ' + listed.tools.length);
    const stateTool = await mcp.request('tools/call', { name: 'state_get', arguments: {} });
    const mcpState = toolPayload(stateTool);
    if (!mcpState.room || mcpState.tasks.length !== 8) throw new Error('MCP state_get görev ' + (mcpState.tasks ? mcpState.tasks.length : 'yok'));

    const submitted = await mcp.request('tools/call', {
      name: 'candidate_submit',
      arguments: {
        taskId: judgmentTask.id,
        baseSha,
        brain: 'mcp-demo',
        files: objectFiles(compA),
      },
    });
    const candA = toolPayload(submitted).candidate;
    candAId = candA.id;
    mcp.child.stdin.end();
    await sleep(250);

    const candB = expectStatus(await api('POST', '/api/candidates', {
      taskId: judgmentTask.id,
      baseSha,
      brain: 'http-demo',
      files: objectFiles(compB),
    }, tokens.c2), 201, 'aday B').candidate;

    const selfReview = await api('POST', '/api/reviews', {
      candidateId: candA.id,
      scores: { denge: 5, palet: 5, bosluk: 5, olcek: 5, ozgunluk: 5 },
      comment: 'kendi işim',
    }, tokens.c1);
    if (selfReview.status !== 403) throw new Error('üretici kendi adayını inceledi: HTTP ' + selfReview.status);

    const noRationale = await api('POST', '/api/decisions', {
      taskId: judgmentTask.id,
      candidateId: candA.id,
      action: 'approve',
    }, tokens.owner);
    if (noRationale.status !== 400 || noRationale.body.reason !== 'rationale-required') {
      throw new Error('gerekçesiz karar: HTTP ' + noRationale.status + ' ' + (noRationale.body && noRationale.body.reason));
    }

    let early = await api('POST', '/api/decisions', {
      taskId: judgmentTask.id,
      candidateId: candA.id,
      action: 'approve',
      rationale: 'erken onay denemesi',
    }, tokens.owner);
    if (early.status !== 409 || early.body.reason !== 'insufficient_human') {
      throw new Error('incelemesiz karar: HTTP ' + early.status + ' ' + (early.body && early.body.reason));
    }

    expectStatus(await api('POST', '/api/reviews', {
      candidateId: candA.id,
      scores: { denge: 4, palet: 4, bosluk: 4, olcek: 4, ozgunluk: 4 },
      comment: 'Dengeli ve palet uyumlu.',
    }, tokens.c2), 201, 'review c2');

    early = await api('POST', '/api/decisions', {
      taskId: judgmentTask.id,
      candidateId: candA.id,
      action: 'approve',
      rationale: 'tek insan denemesi',
    }, tokens.owner);
    if (early.status !== 409 || early.body.reason !== 'insufficient_human') {
      throw new Error('tek insan kararı: HTTP ' + early.status + ' ' + (early.body && early.body.reason));
    }
    if (!early.body.summary || early.body.summary.effectiveVotes !== 1) {
      throw new Error('tek insan efektif oy: ' + JSON.stringify(early.body.summary));
    }

    expectStatus(await api('POST', '/api/reviews', {
      candidateId: candA.id,
      scores: { denge: 4, palet: 4, bosluk: 4, olcek: 4, ozgunluk: 4 },
      comment: 'Sybil ikinci principal.',
    }, sybil.token), 201, 'sybil review');

    early = await api('POST', '/api/decisions', {
      taskId: judgmentTask.id,
      candidateId: candA.id,
      action: 'approve',
      rationale: 'sybil denemesi',
    }, tokens.owner);
    if (early.status !== 409 || early.body.reason !== 'insufficient_human') {
      throw new Error('sybil kararı: HTTP ' + early.status + ' ' + (early.body && early.body.reason));
    }
    const sybilSummary = early.body.summary;
    if (sybilSummary.reviews !== 2 || sybilSummary.distinctReviewers !== 2) {
      throw new Error('sybil ham inceleme: ' + JSON.stringify(sybilSummary));
    }
    if (sybilSummary.distinctHumans !== 1 || sybilSummary.effectiveVotes !== 1) {
      throw new Error('sybil tek oy değil: ' + JSON.stringify(sybilSummary));
    }

    expectStatus(await api('POST', '/api/reviews', {
      candidateId: candA.id,
      scores: { denge: 4, palet: 4, bosluk: 4, olcek: 4, ozgunluk: 4 },
      comment: 'Aynı aile, farklı insan.',
    }, sameFamily.token), 201, 'aynı aile review');

    early = await api('POST', '/api/decisions', {
      taskId: judgmentTask.id,
      candidateId: candA.id,
      action: 'approve',
      rationale: 'aynı aile denemesi',
    }, tokens.owner);
    if (early.status !== 409 || early.body.reason !== 'insufficient_family') {
      throw new Error('aynı aile kararı: HTTP ' + early.status + ' ' + (early.body && early.body.reason));
    }
    if (early.body.summary.distinctHumans !== 2 || early.body.summary.distinctFamilies !== 1) {
      throw new Error('aynı aile özeti: ' + JSON.stringify(early.body.summary));
    }

    expectStatus(await api('POST', '/api/reviews', {
      candidateId: candA.id,
      scores: { denge: 4, palet: 4, bosluk: 4, olcek: 4, ozgunluk: 3 },
      comment: 'Ölçek tutarlı; özgünlük orta.',
    }, tokens.owner), 201, 'review owner');

    const decided = expectStatus(await api('POST', '/api/decisions', {
      taskId: judgmentTask.id,
      candidateId: candA.id,
      action: 'approve',
      rationale: 'İki farklı aile ve iki farklı insan eşiği sağlandı.',
    }, tokens.owner), 200, 'judgment karar');
    if (!decided.merged) throw new Error('judgment merge yok');
    if (!decided.decision || decided.decision.subjectType !== 'candidate' || !decided.decision.rationale) {
      throw new Error('karar subject/rationale eksik: ' + JSON.stringify(decided.decision));
    }

    const state = await getState();
    const task = state.tasks.find((item) => item.id === judgmentTask.id);
    const a = state.candidates.find((item) => item.id === candA.id);
    const b = state.candidates.find((item) => item.id === candB.id);
    if (task.status !== 'merged' || task.mergedSha !== decided.merged) throw new Error('görev merge durumu ' + task.status);
    if (a.status !== 'merged') throw new Error('A adayı ' + a.status);
    if (b.status !== 'rejected') throw new Error('B adayı ' + b.status);
    const reviews = state.reviews.filter((review) => review.candidateId === candA.id);
    const families = new Set(reviews.map((review) => review.modelFamily));
    const humans = new Set(reviews.map((review) => review.humanId));
    if (reviews.length !== 4 || families.size !== 3 || humans.size !== 3) {
      throw new Error('ham inceleme/aile/insan: ' + reviews.length + '/' + families.size + '/' + humans.size);
    }
    judgmentSummary = a.reviewSummary;
    if (judgmentSummary.effectiveVotes !== 3 || judgmentSummary.distinctHumans !== 3 || judgmentSummary.distinctFamilies !== 2) {
      throw new Error('efektif oy özeti: ' + JSON.stringify(judgmentSummary));
    }
    if (!(judgmentSummary.average >= 3.5) || judgmentSummary.veto) {
      throw new Error('ortalama/veto: ' + JSON.stringify(judgmentSummary));
    }
    if (gitCount(repo.bare) !== 8) throw new Error('commit ' + gitCount(repo.bare));
    if (gitObjects(repo.bare).length !== 9) throw new Error('obje ' + gitObjects(repo.bare).length);

    return 'MCP 5 araç (' + names + '), Sybil 2 principal→1 oy, aynı aile 409, 3 insan/2 aile → merge, commit 8, obje 9';
  });

  await step(5, 'spike: rapor + karar kaydı, task.close ile kapanır, merge yok', async () => {
    const before = await getState();
    const baseSha = before.room.repo.mainSha;
    const report = '# Palet Raporu\n\nSıcak palet (#e63946, #f4a261, #e9c46a) zeminde daha okunur; soğuk palet kontrastı düşürüyor. Öneri: sıcak palet.\n';
    const candidate = expectStatus(await api('POST', '/api/candidates', {
      taskId: spikeTask.id,
      baseSha,
      brain: 'http-report',
      files: { 'reports/palet-raporu.md': report },
    }, tokens.c2), 201, 'spike adayı').candidate;

    const beforeCommit = gitCount(repo.bare);
    const decided = expectStatus(await api('POST', '/api/decisions', {
      taskId: spikeTask.id,
      candidateId: candidate.id,
      action: 'decide',
      rationale: 'Sıcak palet tercih edildi; spike merge edilmez.',
      recommendation: 'sıcak',
    }, tokens.owner), 200, 'spike karar');
    if (decided.merged !== null) throw new Error('spike merge döndürdü: ' + decided.merged);
    if (decided.closed !== false) throw new Error('karar kaydı görevi kapatmamalı');
    if (!decided.decision || decided.decision.subjectType !== 'task' || !decided.decision.rationale) {
      throw new Error('spike karar subject/rationale: ' + JSON.stringify(decided.decision));
    }

    let state = await getState();
    let task = state.tasks.find((item) => item.id === spikeTask.id);
    let reportCandidate = state.candidates.find((item) => item.id === candidate.id);
    if (task.status !== 'accepted') throw new Error('task.close öncesi görev ' + task.status);
    if (reportCandidate.status !== 'decided') throw new Error('rapor adayı ' + reportCandidate.status);
    if (gitCount(repo.bare) !== beforeCommit) throw new Error('spike commit değiştirdi');

    const closed = expectStatus(await api('POST', '/api/tasks/' + spikeTask.id + '/close', {
      rationale: 'Spike kapatıldı; çıktı yalnız karar kaydı.',
    }, tokens.owner), 200, 'task.close');
    if (closed.closed !== true || closed.merged !== null) throw new Error('close yanıtı: ' + JSON.stringify(closed));
    const again = expectStatus(await api('POST', '/api/tasks/' + spikeTask.id + '/close', {
      rationale: 'tekrar kapatma',
    }, tokens.owner), 200, 'task.close idempotent');
    if (again.already !== true) throw new Error('task.close idempotent değil');

    state = await getState();
    task = state.tasks.find((item) => item.id === spikeTask.id);
    reportCandidate = state.candidates.find((item) => item.id === candidate.id);
    if (task.status !== 'closed') throw new Error('spike görev ' + task.status);
    if (task.mergedSha !== null) throw new Error('spike mergedSha ' + task.mergedSha);
    if (reportCandidate.status !== 'decided') throw new Error('rapor adayı ' + reportCandidate.status);
    if (gitCount(repo.bare) !== beforeCommit) throw new Error('spike commit değiştirdi');
    if (gitObjects(repo.bare).length !== 9) throw new Error('spike obje sayısı ' + gitObjects(repo.bare).length);
    const spikeDecisions = state.decisions.filter((item) => item.taskId === spikeTask.id);
    const actions = spikeDecisions.map((item) => item.action).sort().join(',');
    if (actions !== 'close,decide') throw new Error('spike kararları: ' + actions);

    return 'rapor kararı + task.close, commit 8 sabit, obje 9, merge yok';
  });

  await step(6, 'lease ortasında SIGKILL: lease düşer, görev devralınır, eski fence 409', async () => {
    const recoveryTask = await createTask(tokens.owner, 'deterministic', 'Kurtarma kutusu', {
      objectId: 'kurtarma-kutusu',
      template: { id: 'kurtarma-kutusu', kind: 'box', position: [0, 0.5, 0], scale: [1, 1, 1], color: '#84a98c', rotation: [0, 0, 0] },
      note: 'lease devralma testi',
    });
    const brain = spawnChild('brain-recovery', ['brain.mjs', '--task', recoveryTask.id], {
      AGENT_ROOM_HUB: base,
      AGENT_ROOM_TOKEN: tokens.c1,
    });
    const brainCode = await waitForExit(brain, 20000);
    if (brainCode !== 0) throw new Error('brain çıktı ' + brainCode + ': ' + brain.log.trim().slice(-800));
    const candidateWait = await waitForState('kurtarma adayı', 20000, (state) => {
      const candidate = state.candidates.find((item) => item.taskId === recoveryTask.id);
      return candidate || undefined;
    });
    const candidate = candidateWait.value;

    let captured = null;
    await waitForState('kurtarma lease', 20000, (state) => {
      const exec = state.execs.find((item) => item.targetId === candidate.id && item.leaseExpiresAt - Date.now() > 2000);
      if (exec) {
        captured = exec;
        return true;
      }
      return undefined;
    });
    if (!captured) throw new Error('lease yakalanamadı');
    const killed = runnerChildren.get(captured.runnerId);
    if (!killed || killed.exitCode !== null) throw new Error('runner süreci yok: ' + captured.runnerId);
    killed.kill('SIGKILL');

    const taken = await waitForState('lease devralındı', 30000, (state) => {
      const task = state.tasks.find((item) => item.id === recoveryTask.id);
      const target = state.candidates.find((item) => item.id === candidate.id);
      return task.status === 'merged' && target.fenceSeq > captured.fence ? state : undefined;
    });
    const events = taken.state.events;
    if (!events.some((event) => event.type === 'exec.expired' && event.data.execId === captured.id)) {
      throw new Error('exec.expired olayı yok');
    }
    const reclaim = events.find((event) => event.type === 'exec.leased' && event.data.candidateId === candidate.id && event.data.fence > captured.fence);
    if (!reclaim) throw new Error('yeni fence ile lease olayı yok');
    if (reclaim.data.runnerId === captured.runnerId) throw new Error('aynı runner devraldı');

    const stale = await api('POST', '/api/exec/submit', {
      execId: captured.id,
      fence: captured.fence,
      result: { passed: true, tests: { pass: 1, fail: 0 } },
    }, runnerTokens[captured.runnerId]);
    if (stale.status !== 409 || stale.body.reason !== 'stale-fence') {
      throw new Error('eski fence HTTP ' + stale.status + ' ' + (stale.body && stale.body.reason));
    }
    if (gitCount(repo.bare) !== 9) throw new Error('commit ' + gitCount(repo.bare));
    if (gitObjects(repo.bare).length !== 10) throw new Error('obje ' + gitObjects(repo.bare).length);
    const scene = expectStatus(await api('GET', '/api/repo/scene'), 200, 'hub scene');
    if (scene.manifest.objects.length !== 10) throw new Error('manifest obje ' + scene.manifest.objects.length);

    return 'fence ' + captured.fence + ' SIGKILL, ' + reclaim.data.runnerId + ' fence ' + reclaim.data.fence + ' ile devraldı, eski fence 409';
  });

  await step(7, 'hub durdur/başlat: görev/karar/olay/oylar ve olay hash zinciri korunur; append-only', async () => {
    for (const child of runnerChildren.values()) {
      if (child.exitCode === null) child.kill('SIGTERM');
    }
    runnerChildren.clear();
    await waitForState('runnerlar çevrimdışı', 20000, (state) => (
      state.execs.length === 0 && state.runners.every((runner) => runner.status === 'offline') ? true : undefined
    ));
    let lastCount = -1;
    let stableSince = Date.now();
    for (let i = 0; i < 50; i += 1) {
      const state = await getState();
      if (state.eventCount !== lastCount) {
        lastCount = state.eventCount;
        stableSince = Date.now();
      } else if (Date.now() - stableSince > 1200) {
        break;
      }
      await sleep(150);
    }

    const before = await getState();
    if (!before.eventChain.ok) throw new Error('restart öncesi zincir bozuk: ' + before.eventChain.brokenAt);
    const beforeCounts = {
      tasks: before.tasks.length,
      decisions: before.decisions.length,
      candidates: before.candidates.length,
      reviews: before.reviews.length,
      events: before.eventCount,
      commit: gitCount(repo.bare),
      objects: gitObjects(repo.bare).length,
    };
    const beforeA = before.candidates.find((item) => item.id === candAId);
    if (!beforeA || !beforeA.reviewSummary) throw new Error('judgment adayı yok');

    hub.kill('SIGTERM');
    await waitForExit(hub, 10000);
    hub = spawnChild('hub-2', ['hub.js'], { PORT: String(hubPort), DATA_DIR: dataDir, LEASE_MS: '6000', OFFLINE_MS: '4000' });
    const ready2 = await waitForLine('hub-2', hub, /HUB_READY (\d+)/);
    if (Number(ready2[1]) !== hubPort) throw new Error('yeni hub port ' + ready2[1] + ' ≠ ' + hubPort);
    if (/BOOTSTRAP_INVITE/.test(hub.log)) throw new Error('restart yeni bootstrap daveti üretti');

    const after = await getState();
    const afterCounts = {
      tasks: after.tasks.length,
      decisions: after.decisions.length,
      candidates: after.candidates.length,
      reviews: after.reviews.length,
      events: after.eventCount,
      commit: gitCount(repo.bare),
      objects: gitObjects(repo.bare).length,
    };
    for (const key of Object.keys(beforeCounts)) {
      if (beforeCounts[key] !== afterCounts[key]) {
        throw new Error(key + ' ' + beforeCounts[key] + ' → ' + afterCounts[key]);
      }
    }
    if (!after.eventChain.ok) throw new Error('restart sonrası zincir bozuk: ' + after.eventChain.brokenAt);
    if (after.eventChain.count !== after.eventCount) {
      throw new Error('zincir sayısı ' + after.eventChain.count + ' ≠ olay ' + after.eventCount);
    }
    if (after.eventChain.lastHash !== before.eventChain.lastHash) throw new Error('zincir ucu değişti');

    const afterA = after.candidates.find((item) => item.id === candAId);
    for (const key of ['reviews', 'distinctHumans', 'distinctFamilies', 'effectiveVotes', 'average', 'veto']) {
      if (afterA.reviewSummary[key] !== beforeA.reviewSummary[key]) {
        throw new Error('oy özeti ' + key + ' ' + beforeA.reviewSummary[key] + ' → ' + afterA.reviewSummary[key]);
      }
    }
    for (const key of ['effectiveVotes', 'distinctHumans', 'distinctFamilies']) {
      if (afterA.reviewSummary[key] !== judgmentSummary[key]) {
        throw new Error('judgment özeti ' + key + ' uyuşmuyor');
      }
    }

    const dbPath = path.join(dataDir, 'hub.sqlite');
    const disk = new DatabaseSync(dbPath);
    const rows = disk.prepare('SELECT * FROM events ORDER BY id').all();
    const independent = verifyEventRows(rows);
    if (!independent.ok) throw new Error('bağımsız zincir doğrulaması bozuk: ' + independent.brokenAt);
    if (independent.lastHash !== after.eventChain.lastHash) throw new Error('bağımsız zincir ucu uyuşmuyor');

    let eventsUpdate = null;
    let eventsDelete = null;
    let decisionsUpdate = null;
    let decisionsDelete = null;
    let decisionsRationale = null;
    let decisionsSubject = null;
    try {
      disk.prepare("UPDATE events SET type = 'tamper' WHERE id = 1").run();
    } catch (err) {
      eventsUpdate = err.message;
    }
    try {
      disk.prepare('DELETE FROM events WHERE id = 1').run();
    } catch (err) {
      eventsDelete = err.message;
    }
    try {
      disk.prepare("UPDATE decisions SET rationale = 'tamper' WHERE id = ?").run(after.decisions[0].id);
    } catch (err) {
      decisionsUpdate = err.message;
    }
    try {
      disk.prepare('DELETE FROM decisions WHERE id = ?').run(after.decisions[0].id);
    } catch (err) {
      decisionsDelete = err.message;
    }
    try {
      disk.prepare("INSERT INTO decisions(id, task_id, actor_id, action, created_at) VALUES('tamper', 't', 'p', 'approve', ?)")
        .run(Date.now());
    } catch (err) {
      decisionsRationale = err.message;
    }
    try {
      disk.prepare("INSERT INTO decisions(id, task_id, actor_id, action, rationale, created_at) VALUES('tamper2', 't', 'p', 'approve', 'gerekçe', ?)")
        .run(Date.now());
    } catch (err) {
      decisionsSubject = err.message;
    }
    disk.close();
    if (!eventsUpdate || !eventsDelete || !decisionsUpdate || !decisionsDelete) {
      throw new Error('append-only trigger eksik: ' + JSON.stringify({ eventsUpdate, eventsDelete, decisionsUpdate, decisionsDelete }));
    }
    if (!decisionsRationale || !decisionsSubject) {
      throw new Error('karar zorunluluk trigger eksik: ' + JSON.stringify({ decisionsRationale, decisionsSubject }));
    }

    const stillValid = await api('POST', '/api/invites', { role: 'viewer' }, tokens.owner);
    if (stillValid.status !== 201) throw new Error('owner token restart sonrası HTTP ' + stillValid.status);

    return 'görev ' + beforeCounts.tasks + ', karar ' + beforeCounts.decisions + ', olay ' + beforeCounts.events +
      ', oy ' + afterA.reviewSummary.effectiveVotes + ', zincir ' + after.eventChain.count + ' korundu; append-only trigger aktif';
  });

  await step(8, 'vitrin 8788: scene.json merge edilen objelerle eşit, CSP doğru, ayrı origin', async () => {
    const sceneRes = await fetch(vitrinBase + '/scene.json');
    const csp = sceneRes.headers.get('content-security-policy') || '';
    if (sceneRes.status !== 200) throw new Error('scene.json HTTP ' + sceneRes.status);
    for (const directive of ["default-src 'self'", "connect-src 'self'", "script-src 'self'", "img-src 'self' data:"]) {
      if (!csp.includes(directive)) throw new Error('CSP eksik: ' + directive + ' (' + csp + ')');
    }
    if (csp.includes("connect-src 'none'")) throw new Error('CSP connect-src none');
    const scene = await sceneRes.json();
    const objectFilesRepo = gitObjects(repo.bare);
    if (scene.objects.length !== objectFilesRepo.length) {
      throw new Error('scene obje ' + scene.objects.length + ' ≠ repo ' + objectFilesRepo.length);
    }
    if (scene.objects.length !== 10) throw new Error('beklenen 10 obje, gelen ' + scene.objects.length);
    const state = await getState();
    if (scene.mainSha !== state.room.repo.mainSha) throw new Error('scene sha ' + scene.mainSha);

    const expectedMotion = {
      'kure-mavi': { kind: 'orbit', radius: 3, speed: 0.8 },
      'koni-sari': { kind: 'spin', speed: 1.5 },
      'kutu-yesil': { kind: 'bob', amplitude: 0.8, speed: 2 },
    };
    const motionObjects = scene.objects.filter((object) => object.motion);
    if (motionObjects.length !== 3) throw new Error('motion obje ' + motionObjects.length + ' ≠ 3');
    for (const [id, expected] of Object.entries(expectedMotion)) {
      const object = scene.objects.find((item) => item.id === id);
      if (!object) throw new Error('motion obje yok: ' + id);
      const motion = object.motion || {};
      if (motion.kind !== expected.kind) throw new Error(id + ' motion.kind ' + motion.kind + ' ≠ ' + expected.kind);
      for (const [key, value] of Object.entries(expected)) {
        if (motion[key] !== value) throw new Error(id + ' motion.' + key + ' ' + motion[key] + ' ≠ ' + value);
      }
    }
    for (const object of scene.objects) {
      if (!expectedMotion[object.id] && object.motion !== undefined) {
        throw new Error('beklenmeyen motion: ' + object.id);
      }
    }

    const indexRes = await fetch(vitrinBase + '/');
    const html = await indexRes.text();
    if (indexRes.status !== 200 || !html.includes('Sahne Vitrini')) throw new Error('vitrin index HTTP ' + indexRes.status);
    if (!(indexRes.headers.get('content-security-policy') || '').includes("default-src 'self'")) throw new Error('index CSP yok');
    const vendorRes = await fetch(vitrinBase + '/vendor/three.module.js');
    const vendor = await vendorRes.text();
    if (vendorRes.status !== 200 || vendor.length < 100000) throw new Error('three.js vendor ' + vendorRes.status + '/' + vendor.length);
    if (Number(VITRIN_PORT) === hubPort) throw new Error('vitrin ve hub aynı portta');

    return '8788 ayrı origin, scene 10 obje = repo 10, motion 3/3 (orbit+spin+bob), three.js ' +
      Math.round(vendor.length / 1024) + ' KB, CSP tam';
  });

  await step(9, 'sahne: en yeni olmayan merge geri alınır, scene.json yeniden üretilir', async () => {
    const before = await getState();
    const sceneBefore = expectStatus(await api('GET', '/api/repo/scene'), 200, 'scene önce');
    // mainSha en yeni merge'dir; dışlanınca seçilen hedef eski bir sahne merge'idir.
    const merged = before.tasks
      .filter((task) => task.type === 'deterministic' && task.status === 'merged' && task.mergedSha !== before.room.repo.mainSha)
      .sort((a, b) => a.id.localeCompare(b.id));
    if (!merged.length) throw new Error('geri alınacak eski merge yok');
    const target = merged[0];
    const beforeSha = before.room.repo.mainSha;
    const beforeCount = sceneBefore.manifest.objects.length;
    if (beforeCount < 2) throw new Error('sahne obje sayısı ' + beforeCount);

    const reverted = expectStatus(await api('POST', '/api/tasks/' + target.id + '/revert', {
      rationale: 'eski sahne merge geri alındı; scene.json build ile yeniden üretildi',
    }, tokens.owner), 200, 'sahne revert');
    if (!reverted.revertSha || reverted.revertSha === target.mergedSha) throw new Error('revert commit yok');

    const after = await getState();
    if (after.room.repo.mainSha === beforeSha) throw new Error('main ilerlemedi');
    if (after.room.repo.mainSha !== reverted.revertSha) throw new Error('main revert commit değil');
    const task = after.tasks.find((item) => item.id === target.id);
    if (task.status !== 'reverted') throw new Error('görev ' + task.status);

    const sceneAfter = expectStatus(await api('GET', '/api/repo/scene'), 200, 'scene sonra');
    if (sceneAfter.manifest.objects.length !== beforeCount - 1) {
      throw new Error('scene obje ' + sceneAfter.manifest.objects.length + ' ≠ ' + (beforeCount - 1));
    }
    if (sceneAfter.objectPaths.length !== beforeCount - 1) {
      throw new Error('repo obje ' + sceneAfter.objectPaths.length + ' ≠ ' + (beforeCount - 1));
    }
    if (sceneAfter.mainSha !== reverted.revertSha) throw new Error('scene sha revert commit değil');

    const again = await api('POST', '/api/tasks/' + target.id + '/revert', { rationale: 'tekrar' }, tokens.owner);
    if (again.status !== 409 || again.body.reason !== 'not-merged') {
      throw new Error('ikinci revert HTTP ' + again.status + ' ' + (again.body && again.body.reason));
    }
    return 'eski merge ' + target.mergedSha.slice(0, 10) + ' geri alındı, main ' + reverted.revertSha.slice(0, 10) +
      ', obje ' + beforeCount + '→' + (beforeCount - 1) + ', görev reverted, ikinci 409 not-merged';
  });

  console.log('');
  console.log('PASS ' + passedCount + '/' + TOTAL_STEPS + ' — tüm adımlar geçti (' + seconds() + ' sn)');
  return 0;
}

async function cleanup() {
  for (const child of children) {
    if (child.exitCode === null) {
      try {
        child.kill('SIGTERM');
      } catch {}
    }
  }
  await sleep(300);
  for (const child of children) {
    if (child.exitCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {}
    }
  }
  if (dataDir && !KEEP) {
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch {}
  }
  console.log('temizlik: süreçler kapatıldı' + (KEEP ? ' (veri korundu: ' + dataDir + ')' : ''));
}

let code = 0;
try {
  code = await main();
} catch (err) {
  console.log('');
  console.log('FAIL — ' + passedCount + '/' + TOTAL_STEPS + ' adım geçti: ' + err.message);
  for (const child of children) {
    const tail = (child.log || '').trim().split('\n').slice(-12).join('\n');
    if (tail) console.log('--- ' + child.label + ' çıktısı ---\n' + tail);
  }
  code = 1;
} finally {
  await cleanup();
}

await new Promise((resolve) => process.stdout.write('', resolve));
process.exit(code);
