#!/usr/bin/env node
// M1.5 uçtan uca: milestone yönetişimi (öneri → oy → ratify → supersede).
// Gerçek HTTP, gerçek SQLite, gerçek git (aktif seçmen katkısı için 2 merge).

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { verifyEventRows } from './lib/m1/events-chain.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const TOTAL_STEPS = 10;
const HARD_LIMIT_MS = 180000;
const START = Date.now();
const KEEP = process.argv.includes('--keep');

const children = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const seconds = () => ((Date.now() - START) / 1000).toFixed(1);

let dataDir = '';
let base = '';
let hub = null;
let hubPort = 0;
let passedCount = 0;
const tokens = {};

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

async function getMilestones() {
  return expectStatus(await api('GET', '/api/milestones', undefined, tokens.owner), 200, 'GET /api/milestones');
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

function objectFiles(object) {
  const files = {};
  files['objects/' + object.id + '.json'] = JSON.stringify(object, null, 2) + '\n';
  return files;
}

function disk() {
  const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
  db.exec('PRAGMA busy_timeout = 5000');
  return db;
}

function diskRetry(fn) {
  let last = null;
  for (let i = 0; i < 20; i += 1) {
    const db = disk();
    try {
      const value = fn(db);
      db.close();
      return value;
    } catch (err) {
      db.close();
      last = err;
      if (!/busy|locked/i.test(String(err.message))) throw err;
      const until = Date.now() + 50;
      while (Date.now() < until) {}
    }
  }
  throw last;
}

function milestoneOf(list, id) {
  const found = list.milestones.find((item) => item.id === id);
  if (!found) throw new Error('milestone yok: ' + id);
  return found;
}

function proposalOf(milestone) {
  if (!milestone.openProposals.length) throw new Error('açık öneri yok: ' + milestone.slug);
  return milestone.openProposals[milestone.openProposals.length - 1];
}

async function createMilestone(slug, contract, extra = {}) {
  return expectStatus(await api('POST', '/api/milestones', {
    slug,
    contract_json: contract,
    ...extra,
  }, tokens.owner), 201, 'milestone ' + slug).milestone;
}

async function createProposal(milestoneId, kind, contract, extra = {}) {
  return expectStatus(await api('POST', '/api/milestone-proposals', {
    milestone_id: milestoneId,
    kind,
    contract_json: contract,
    ...extra,
  }, tokens.owner), 201, 'öneri ' + kind).proposal;
}

async function vote(token, proposalId, value) {
  return await api('POST', '/api/milestone-proposals/' + proposalId + '/vote', { vote: value }, token);
}

async function ratify(proposalId, token = tokens.owner) {
  return await api('POST', '/api/milestone-proposals/' + proposalId + '/ratify', {}, token);
}

// --- hazırlık: oda + iki merge edilmiş katkı (aktif seçmen tabanı) -------

const contributions = [
  {
    id: 'm15-kutu',
    kind: 'box',
    position: [0, 0.5, 0],
    scale: [1, 1, 1],
    color: '#e63946',
    rotation: [0, 0, 0],
  },
  {
    id: 'm15-kure',
    kind: 'sphere',
    position: [1.6, 0.6, 0],
    scale: [0.9, 0.9, 0.9],
    color: '#457b9d',
    rotation: [0, 0, 0],
  },
];

async function mergeContribution(token, template) {
  const task = expectStatus(await api('POST', '/api/tasks', {
    type: 'deterministic',
    title: 'M1.5 katkı: ' + template.id,
    spec: { objectId: template.id, template, note: 'aktif seçmen tabanı için kabul edilmiş katkı' },
  }, tokens.owner), 201, 'katkı görevi').task;
  const state = await getState();
  expectStatus(await api('POST', '/api/candidates', {
    taskId: task.id,
    baseSha: state.room.repo.mainSha,
    brain: 'm15-setup',
    files: objectFiles(template),
  }, token), 201, 'katkı adayı');
  await waitForState('katkı merge: ' + template.id, 60000, (current) => {
    const row = current.tasks.find((item) => item.id === task.id);
    return row && row.status === 'merged' ? true : undefined;
  });
}

async function setup() {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-room-m15-'));
  hub = spawnChild('hub', ['hub.js'], { PORT: '0', DATA_DIR: dataDir });
  const ready = await waitForLine('hub', hub, /HUB_READY (\d+)/);
  const bootstrap = await waitForLine('hub', hub, /BOOTSTRAP_INVITE (\S+)/);
  hubPort = Number(ready[1]);
  base = 'http://127.0.0.1:' + hubPort;

  const owner = await login(bootstrap[1], 'Deniz');
  tokens.owner = owner.token;

  const inv2 = expectStatus(await api('POST', '/api/invites', {
    role: 'maintainer',
    human_id: 'human-mert',
    model_family: 'family-a',
  }, owner.token), 201, 'davet human-mert');
  const h2 = await login(inv2.code, 'Mert');
  tokens.h2 = h2.token;

  expectStatus(await api('POST', '/api/rooms', { name: 'M1.5 Odası' }, owner.token), 201, 'oda');

  const runner = expectStatus(await api('POST', '/api/runners', { runnerId: 'runner-m15' }, owner.token), 201, 'runner');
  const runnerChild = spawnChild('runner-m15', ['runner-m1.js', '--id', 'runner-m15', '--hub', base, '--token', runner.token]);

  await mergeContribution(owner.token, contributions[0]);
  await mergeContribution(h2.token, contributions[1]);

  runnerChild.kill('SIGTERM');
  await waitForExit(runnerChild, 10000);

  const state = await getState();
  const merged = state.candidates.filter((candidate) => candidate.status === 'merged');
  if (merged.length !== 2) throw new Error('merge edilmiş katkı ' + merged.length);
  const producers = new Set(merged.map((candidate) => candidate.producerId));
  if (producers.size !== 2) throw new Error('katkı üreticileri: ' + producers.size);

  console.log('hazırlık: oda + 2 merge katkısı (owner-human, human-mert), runner durdu');
  console.log('');
}

// --- senaryo -------------------------------------------------------------

let msBootstrap = null;
let msQuorum = null;
let msAuthor = null;
let msLock = null;
let msGate = null;
let msDrop = null;
let dropProposalId = null;
let oldVersionRow = null;

async function main() {
  console.log('Sahne Odası M1.5 — milestone yönetişimi uçtan uca senaryo');
  console.log('');

  await setup();

  await step(1, 'Gün-1 bootstrap: iki insanla ilk milestone ratify (k_min=2, sabit 3 değil)', async () => {
    const contract = { goal: 'sahne v1', acceptance: ['M1 8/8 korunur'] };
    msBootstrap = await createMilestone('sahne-v1', contract);
    if (msBootstrap.state !== 'proposed') throw new Error('milestone durumu ' + msBootstrap.state);
    if (msBootstrap.currentVersion.state !== 'proposed' || msBootstrap.currentVersion.versionNo !== 1) {
      throw new Error('v1 durumu: ' + JSON.stringify(msBootstrap.currentVersion));
    }
    const proposal = await createProposal(msBootstrap.id, 'initial', contract);
    if (proposal.active !== 2 || proposal.required !== 2) {
      throw new Error('bootstrap seçmen: active=' + proposal.active + ' required=' + proposal.required);
    }
    expectStatus(await vote(tokens.owner, proposal.id, 'yes'), 200, 'owner oyu');
    expectStatus(await vote(tokens.h2, proposal.id, 'yes'), 200, 'h2 oyu');
    const result = expectStatus(await ratify(proposal.id), 200, 'bootstrap ratify');
    if (!result.ratified || result.required !== 2 || result.yes !== 2 || result.active !== 2) {
      throw new Error('bootstrap ratify: ' + JSON.stringify(result));
    }
    if (result.reason !== 'ratified') throw new Error('ratify reason ' + result.reason);
    if (result.required === 3) throw new Error('sabit 3 tabanı kullanıldı');

    const list = await getMilestones();
    if (list.bootstrap !== false) throw new Error('bootstrap kapanmadı');
    const milestone = milestoneOf(list, msBootstrap.id);
    if (milestone.state !== 'active' || milestone.currentVersion.state !== 'ratified') {
      throw new Error('ratify sonrası: ' + JSON.stringify(milestone));
    }
    if (!milestone.currentVersion.ratifiedAt) throw new Error('ratifiedAt boş');

    return 'required=' + result.required + ', active=' + result.active + ', yes=' + result.yes + ' → ratify (bootstrap kapandı)';
  });

  await step(2, 'Üçüncü insan katılır; 1 pasif → required=2 (sabit 3 tabanı odakilitlerdi)', async () => {
    const inv3 = expectStatus(await api('POST', '/api/invites', {
      role: 'reviewer',
      human_id: 'human-ada',
      model_family: 'family-b',
    }, tokens.owner), 201, 'davet human-ada');
    const h3 = await login(inv3.code, 'Ada');
    tokens.h3 = h3.token;

    const contract = { goal: 'sahne v2' };
    msQuorum = await createMilestone('sahne-v2', contract);
    const proposal = await createProposal(msQuorum.id, 'initial', contract);
    if (proposal.active !== 2) throw new Error('aktif seçmen ' + proposal.active);
    if (proposal.required !== 2) throw new Error('formül required=' + proposal.required);
    if (proposal.required >= 3) throw new Error('sabit 3 tabanı');

    expectStatus(await vote(tokens.owner, proposal.id, 'yes'), 200, 'owner oyu');
    expectStatus(await vote(tokens.h2, proposal.id, 'yes'), 200, 'h2 oyu');
    const blocked = await vote(tokens.h3, proposal.id, 'yes');
    if (blocked.status !== 200 || blocked.body.counts.voteCount !== 3) {
      throw new Error('pasif üye oyu: HTTP ' + blocked.status + ' ' + (blocked.text || '').slice(0, 200));
    }
    if (blocked.body.counts.yes !== 2) {
      throw new Error('pasif üye quorum’a sayıldı: ' + JSON.stringify(blocked.body.counts));
    }
    const result = expectStatus(await ratify(proposal.id), 200, 'ratify');
    if (!result.ratified || result.required !== 2 || result.yes !== 2 || result.active !== 2) {
      throw new Error('quorum ratify: ' + JSON.stringify(result));
    }
    if (result.outsideElectorate !== 1) throw new Error('seçmen dışı oy ' + result.outsideElectorate);

    return 'üye=3, aktif=2 (human-ada pasif), required=2, yes=2 → ratify; sabit 3 tabanı 3 oy isterdi';
  });

  await step(3, 'Öneri sahibi tek başına onaylayamaz', async () => {
    const contract = { goal: 'sahne v3' };
    msAuthor = await createMilestone('sahne-v3', contract);
    const proposal = await createProposal(msAuthor.id, 'initial', contract);
    expectStatus(await vote(tokens.owner, proposal.id, 'yes'), 200, 'yazar oyu');
    const result = expectStatus(await ratify(proposal.id), 200, 'yazar ratify');
    if (result.ratified) throw new Error('yazar tek başına ratify etti');
    if (result.reason !== 'author-sole-approver') throw new Error('reason ' + result.reason);
    if (result.required !== 2 || result.yes !== 1) throw new Error('sayım: ' + JSON.stringify(result));
    const list = await getMilestones();
    const milestone = milestoneOf(list, msAuthor.id);
    if (milestone.state !== 'proposed' || proposalOf(milestone).state !== 'open') {
      throw new Error('yazar önerisi durumu: ' + milestone.state);
    }
    return 'required=2, yes=1 (yalnız yazar) → ratified=false, reason=author-sole-approver';
  });

  await step(4, 'İki principal tek human: ikinci oy 409 duplicate_human, efektif oy değişmez', async () => {
    const invSybil = expectStatus(await api('POST', '/api/invites', {
      role: 'maintainer',
      human_id: 'human-mert',
      model_family: 'family-c',
    }, tokens.owner), 201, 'sybil daveti');
    const sybil = await login(invSybil.code, 'Mert-2');
    if (sybil.principal.humanId !== 'human-mert') throw new Error('sybil human ' + sybil.principal.humanId);

    const list = await getMilestones();
    const proposal = proposalOf(milestoneOf(list, msAuthor.id));
    expectStatus(await vote(tokens.h2, proposal.id, 'yes'), 200, 'h2 birinci principal');
    const duplicate = await vote(sybil.token, proposal.id, 'yes');
    if (duplicate.status !== 409 || duplicate.body.reason !== 'duplicate_human') {
      throw new Error('ikinci principal: HTTP ' + duplicate.status + ' ' + (duplicate.body && duplicate.body.reason));
    }
    const after = (await getMilestones()).milestones
      .find((item) => item.id === msAuthor.id).openProposals
      .find((item) => item.id === proposal.id);
    if (after.yes !== 2 || after.voteCount !== 2) {
      throw new Error('efektif oy: ' + JSON.stringify({ yes: after.yes, voteCount: after.voteCount }));
    }
    return 'human-mert 2 principal → 2. oy 409 duplicate_human, yes=2, voteCount=2';
  });

  await step(5, 'lock_at sonrası oy 409', async () => {
    const contract = { goal: 'kilit testi' };
    msLock = await createMilestone('sahne-kilit', contract);
    const proposal = await createProposal(msLock.id, 'initial', contract);
    if (proposal.lockAt !== proposal.closesAt - 5 * 60 * 1000) {
      throw new Error('lock_at = closes_at - 5dk değil: ' + JSON.stringify(proposal));
    }
    // Test kurulumu: duvar saatini beklemeden kilit anını geçmişe al.
    diskRetry((db) => db.prepare('UPDATE milestone_proposals SET lock_at = ? WHERE id = ?')
      .run(Date.now() - 1000, proposal.id));
    const late = await vote(tokens.h2, proposal.id, 'yes');
    if (late.status !== 409 || late.body.reason !== 'vote-locked') {
      throw new Error('geç oy: HTTP ' + late.status + ' ' + (late.body && late.body.reason));
    }
    return 'lock_at=' + new Date(proposal.lockAt).toISOString() + ' (kurulum: -1 sn) → oy 409 vote-locked';
  });

  await step(6, 'Supersede plan zorunlu; v1 satırı byte-identical, v2 eklenir', async () => {
    const before = await getMilestones();
    const milestone = milestoneOf(before, msQuorum.id);
    oldVersionRow = diskRetry((db) => db.prepare('SELECT * FROM milestone_versions WHERE id = ?')
      .get(milestone.currentVersionId));

    const contract = { goal: 'sahne v2 revizyon' };
    const noTransition = await api('POST', '/api/milestone-proposals', {
      milestone_id: msQuorum.id,
      kind: 'supersede',
      contract_json: contract,
      reversal_json: { plan: 'v1 tag’ine dön' },
    }, tokens.owner);
    if (noTransition.status !== 409 || noTransition.body.reason !== 'transition-required') {
      throw new Error('transition eksik: HTTP ' + noTransition.status + ' ' + (noTransition.body && noTransition.body.reason));
    }
    const noReversal = await api('POST', '/api/milestone-proposals', {
      milestone_id: msQuorum.id,
      kind: 'supersede',
      contract_json: contract,
      transition_json: { plan: 'görevleri yeni sürüme taşı' },
    }, tokens.owner);
    if (noReversal.status !== 409 || noReversal.body.reason !== 'reversal-required') {
      throw new Error('reversal eksik: HTTP ' + noReversal.status + ' ' + (noReversal.body && noReversal.body.reason));
    }

    const proposal = await createProposal(msQuorum.id, 'supersede', contract, {
      transition_json: { plan: 'açık görevleri v2 kapsamına taşı', carry: ['m15-kutu'] },
      reversal_json: { plan: 'v1 tag’ine dön', tag: 'milestone/sahne-v2/v1' },
      cost_json: { files: 3, tasks: 1 },
    });
    expectStatus(await vote(tokens.owner, proposal.id, 'yes'), 200, 'owner oyu');
    expectStatus(await vote(tokens.h2, proposal.id, 'yes'), 200, 'h2 oyu');
    const result = expectStatus(await ratify(proposal.id), 200, 'supersede ratify');
    if (!result.ratified || result.versionNo !== 2 || result.gateEvasion !== false) {
      throw new Error('supersede sonucu: ' + JSON.stringify(result));
    }

    const after = await getMilestones();
    const updated = milestoneOf(after, msQuorum.id);
    if (updated.currentVersionId === milestone.currentVersionId) throw new Error('current_version_id değişmedi');
    if (updated.currentVersion.versionNo !== 2) throw new Error('v2 yok');
    if (updated.supersededBy !== updated.currentVersionId) throw new Error('superseded_by yanlış');

    const afterRow = diskRetry((db) => db.prepare('SELECT * FROM milestone_versions WHERE id = ?')
      .get(oldVersionRow.id));
    for (const key of ['contract_json', 'contract_hash', 'ratified_at', 'state', 'version_no', 'gate_policy']) {
      if (JSON.stringify(afterRow[key]) !== JSON.stringify(oldVersionRow[key])) {
        throw new Error('v1 satırı değişti: ' + key);
      }
    }
    if (JSON.stringify(afterRow) !== JSON.stringify(oldVersionRow)) throw new Error('v1 satırı byte-identical değil');

    let updateBlocked = '';
    let deleteBlocked = '';
    diskRetry((db) => {
      try {
        db.prepare("UPDATE milestone_versions SET contract_json = 'tamper' WHERE id = ?").run(oldVersionRow.id);
      } catch (err) {
        updateBlocked = err.message;
      }
      try {
        db.prepare('DELETE FROM milestone_versions WHERE id = ?').run(oldVersionRow.id);
      } catch (err) {
        deleteBlocked = err.message;
      }
      return true;
    });
    if (!/immutable/.test(updateBlocked) || !/append-only/.test(deleteBlocked)) {
      throw new Error('trigger: ' + JSON.stringify({ updateBlocked, deleteBlocked }));
    }

    return 'transition/reversal eksik → 409; v2 version_no=2, v1 hash+ratified_at aynı, UPDATE/DELETE trigger reddetti';
  });

  await step(7, 'Gate başarısız sürüm supersede → gate_evasion=true ve /api/state’te görünür', async () => {
    const contract = { goal: 'gate testi' };
    msGate = await createMilestone('sahne-gate', contract, {
      gate_policy: { gate: 'scene-tests', status: 'failed', detail: 'build 3 testte düştü' },
    });
    const initial = await createProposal(msGate.id, 'initial', contract);
    expectStatus(await vote(tokens.owner, initial.id, 'yes'), 200, 'owner oyu');
    expectStatus(await vote(tokens.h2, initial.id, 'yes'), 200, 'h2 oyu');
    expectStatus(await ratify(initial.id), 200, 'initial ratify');

    const nextContract = { goal: 'gate sonrası düzeltme' };
    const proposal = await createProposal(msGate.id, 'supersede', nextContract, {
      transition_json: { plan: 'düşen testleri kapsam dışına al' },
      reversal_json: { plan: 'v1’e dön' },
    });
    expectStatus(await vote(tokens.owner, proposal.id, 'yes'), 200, 'owner oyu');
    expectStatus(await vote(tokens.h2, proposal.id, 'yes'), 200, 'h2 oyu');
    const result = expectStatus(await ratify(proposal.id), 200, 'gate evasion ratify');
    if (!result.ratified || result.gateEvasion !== true) {
      throw new Error('gate evasion: ' + JSON.stringify(result));
    }

    const list = await getMilestones();
    const milestone = milestoneOf(list, msGate.id);
    if (milestone.gateEvasion !== true) throw new Error('milestone flag yok');
    if (milestone.currentVersion.contract.gate_evasion !== true) throw new Error('contract flag yok');

    const state = await getState();
    const stateMilestone = state.milestone.milestones.find((item) => item.id === msGate.id);
    if (!stateMilestone || stateMilestone.gateEvasion !== true) throw new Error('/api/state flag yok');
    const event = state.events.find((item) => item.type === 'milestone.ratified'
      && item.data.milestoneId === msGate.id && item.data.gateEvasion === true);
    if (!event) throw new Error('olayda gateEvasion yok');

    return 'v2 gate_evasion=true; /api/milestones, /api/state ve milestone.ratified olayı işaretli';
  });

  await step(8, 'Quorum iki oturumda dolmaz → dropped; satır ve oylar korunur', async () => {
    const contract = { goal: 'düşecek öneri' };
    msDrop = await createMilestone('sahne-drop', contract);
    const proposal = await createProposal(msDrop.id, 'initial', contract);
    dropProposalId = proposal.id;
    expectStatus(await vote(tokens.owner, proposal.id, 'abstain'), 200, 'owner çekimser');
    expectStatus(await vote(tokens.h2, proposal.id, 'no'), 200, 'h2 hayır');

    const first = expectStatus(await ratify(proposal.id), 200, '1. ratify');
    if (first.ratified || first.reason !== 'quorum-not-met' || first.yes !== 0) {
      throw new Error('1. ratify: ' + JSON.stringify(first));
    }

    const close1 = expectStatus(await api('POST', '/api/sessions/close', {}, tokens.owner), 200, '1. oturum kapanışı');
    if (!close1.carried.includes(proposal.id)) throw new Error('öneri taşınmadı: ' + JSON.stringify(close1));
    let carried = milestoneOf(await getMilestones(), msDrop.id).openProposals.find((item) => item.id === proposal.id);
    if (!carried || carried.state !== 'carried' || carried.carryCount !== 1) {
      throw new Error('carried durumu: ' + JSON.stringify(carried));
    }

    const opened = expectStatus(await api('POST', '/api/sessions', {}, tokens.owner), 201, '2. oturum');
    if (!opened.reopened.includes(proposal.id)) throw new Error('öneri yeniden açılmadı');
    const reopened = milestoneOf(await getMilestones(), msDrop.id).openProposals.find((item) => item.id === proposal.id);
    if (!reopened || reopened.state !== 'open') throw new Error('reopened durumu: ' + JSON.stringify(reopened));
    if (reopened.closesAt !== opened.session.plannedEndAt) throw new Error('yeni closes_at uyuşmuyor');

    const second = expectStatus(await ratify(proposal.id), 200, '2. ratify');
    if (second.ratified || second.reason !== 'quorum-not-met') throw new Error('2. ratify: ' + JSON.stringify(second));

    const close2 = expectStatus(await api('POST', '/api/sessions/close', {}, tokens.owner), 200, '2. oturum kapanışı');
    if (!close2.dropped.includes(proposal.id)) throw new Error('öneri düşmedi: ' + JSON.stringify(close2));

    const row = diskRetry((db) => db.prepare('SELECT * FROM milestone_proposals WHERE id = ?').get(proposal.id));
    if (!row || row.state !== 'dropped') throw new Error('dropped satırı yok: ' + JSON.stringify(row));
    const votes = diskRetry((db) => db.prepare('SELECT * FROM milestone_votes WHERE proposal_id = ? ORDER BY at').all(proposal.id));
    if (votes.length !== 2) throw new Error('oylar korunmadı: ' + votes.length);
    const humans = new Set(votes.map((item) => item.human_id));
    if (humans.size !== 2) throw new Error('oy insanları: ' + [...humans].join(','));

    const listed = milestoneOf(await getMilestones(), msDrop.id);
    if (listed.openProposals.some((item) => item.id === proposal.id)) throw new Error('dropped hâlâ açık listelendi');
    if (!row) throw new Error('satır silindi');

    return 'carryCount=1 → 2. oturum → dropped; satır + 2 oy (owner, human-mert) duruyor';
  });

  await step(9, 'Hub restart: milestone/sürüm/oy/olay zinciri korunur', async () => {
    const beforeList = await getMilestones();
    const beforeState = await getState();
    const beforeDb = diskRetry((db) => ({
      milestones: Number(db.prepare('SELECT COUNT(*) AS n FROM milestones').get().n),
      versions: Number(db.prepare('SELECT COUNT(*) AS n FROM milestone_versions').get().n),
      proposals: Number(db.prepare('SELECT COUNT(*) AS n FROM milestone_proposals').get().n),
      votes: Number(db.prepare('SELECT COUNT(*) AS n FROM milestone_votes').get().n),
      sessions: Number(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n),
    }));
    const beforeCurrent = beforeList.milestones.map((item) => [item.id, item.currentVersionId, item.state])
      .sort((a, b) => a[0].localeCompare(b[0]));

    hub.kill('SIGTERM');
    await waitForExit(hub, 10000);
    hub = spawnChild('hub-2', ['hub.js'], { PORT: String(hubPort), DATA_DIR: dataDir });
    const ready2 = await waitForLine('hub-2', hub, /HUB_READY (\d+)/);
    if (Number(ready2[1]) !== hubPort) throw new Error('yeni port ' + ready2[1] + ' ≠ ' + hubPort);
    if (/BOOTSTRAP_INVITE/.test(hub.log)) throw new Error('restart yeni bootstrap daveti üretti');

    const afterList = await getMilestones();
    const afterState = await getState();
    const afterDb = diskRetry((db) => ({
      milestones: Number(db.prepare('SELECT COUNT(*) AS n FROM milestones').get().n),
      versions: Number(db.prepare('SELECT COUNT(*) AS n FROM milestone_versions').get().n),
      proposals: Number(db.prepare('SELECT COUNT(*) AS n FROM milestone_proposals').get().n),
      votes: Number(db.prepare('SELECT COUNT(*) AS n FROM milestone_votes').get().n),
      sessions: Number(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n),
    }));
    for (const key of Object.keys(beforeDb)) {
      if (beforeDb[key] !== afterDb[key]) throw new Error(key + ' ' + beforeDb[key] + ' → ' + afterDb[key]);
    }
    const afterCurrent = afterList.milestones.map((item) => [item.id, item.currentVersionId, item.state])
      .sort((a, b) => a[0].localeCompare(b[0]));
    if (JSON.stringify(beforeCurrent) !== JSON.stringify(afterCurrent)) throw new Error('milestone sürümleri değişti');
    if (!afterState.eventChain.ok) throw new Error('zincir bozuk: ' + afterState.eventChain.brokenAt);
    if (afterState.eventChain.lastHash !== beforeState.eventChain.lastHash) throw new Error('zincir ucu değişti');
    if (afterState.eventCount !== beforeState.eventCount) throw new Error('olay sayısı değişti');
    if (!afterState.milestone || !afterState.milestone.milestones.find((item) => item.id === msGate.id).gateEvasion) {
      throw new Error('restart sonrası gate_evasion yok');
    }

    const rows = diskRetry((db) => db.prepare('SELECT * FROM events ORDER BY id').all());
    const independent = verifyEventRows(rows);
    if (!independent.ok) throw new Error('bağımsız zincir doğrulaması bozuk: ' + independent.brokenAt);
    if (independent.lastHash !== afterState.eventChain.lastHash) throw new Error('bağımsız zincir ucu uyuşmuyor');

    const dropped = diskRetry((db) => db.prepare('SELECT state FROM milestone_proposals WHERE id = ?').get(dropProposalId));
    if (!dropped || dropped.state !== 'dropped') throw new Error('dropped kaydı restart sonrası yok');

    return 'milestone ' + afterDb.milestones + ', sürüm ' + afterDb.versions + ', öneri ' + afterDb.proposals +
      ', oy ' + afterDb.votes + ', oturum ' + afterDb.sessions + ', olay ' + afterState.eventCount + ', zincir korundu';
  });

  await step(10, 'Oturum kapanırken quorum dolduysa düşmez, ratify edilir', async () => {
    const contract = { goal: 'oturum sonunda ratify' };
    const msAuto = await createMilestone('sahne-auto', contract);
    const proposal = await createProposal(msAuto.id, 'initial', contract);
    expectStatus(await vote(tokens.owner, proposal.id, 'yes'), 200, 'owner oyu');
    expectStatus(await vote(tokens.h2, proposal.id, 'yes'), 200, 'h2 oyu');
    // ratify bilerek ÇAĞRILMIYOR: karar oturum kapanışında verilmeli.
    const close = expectStatus(await api('POST', '/api/sessions/close', {}, tokens.owner), 200, 'oturum kapanışı');
    if (!close.ratified.includes(proposal.id)) {
      throw new Error('oturum kapanışında ratify edilmedi: ' + JSON.stringify(close));
    }
    if (close.dropped.includes(proposal.id)) throw new Error('quorum dolduğu hâlde düşürüldü');
    const after = milestoneOf(await getMilestones(), msAuto.id);
    if (after.state !== 'active') throw new Error('milestone active değil: ' + after.state);
    const row = diskRetry((db) => db.prepare('SELECT state FROM milestone_proposals WHERE id = ?').get(proposal.id));
    if (!row || row.state !== 'ratified') throw new Error('öneri ratified değil: ' + JSON.stringify(row));
    return 'ratify çağrılmadan 2 oy → oturum kapanışında ratified; dropped değil';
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
