#!/usr/bin/env node
// M1 hub: davet/kimlik, görevler, adaylar, per-target fence, Gate+merge, SSE.
// Tek süreç, tek merger; SQLite (node:sqlite) kalıcı.
// Secret yok: sidecar tasarımı yalnız L7 allowlist tünelidir; secret ekleme hub
// tarafındaki egress proxy'nin işidir ve M1'de egress/secret yoktur.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb } from './lib/m1/db.js';
import { eventHash, verifyEventRows } from './lib/m1/events-chain.js';
import { PALETTE, KINDS, RUBRIC, validateObject } from './lib/m1/scene.js';
import { createMilestones } from './lib/m1/milestones.js';
import {
  initRoomRepo, recoverRepo, gateAndMerge, revertCommit, sceneManifest, repoInfo, objectPaths, hasSha,
  isProtectedPath, isCleanRepoPath, testCmdPaths, pathExistsAt,
} from './lib/m1/repo.js';
import { TOOLS, callTool } from './lib/mcp/tools.js';
import { gitTokenFromRequest, wantsReceivePack, isUnsafeRepoPath, serveGitHttp, updateServerInfo } from './lib/m1/git-http.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const INDEX_PATH = path.join(here, 'public', 'm1.html');
const PORT = Number(process.env.PORT ?? 8787);
const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');
const VITRIN_URL = process.env.VITRIN_URL || 'http://localhost:8788';

const LEASE_MS = Number(process.env.LEASE_MS || 30000);
const MAX_EXEC_MS = Number(process.env.MAX_EXEC_MS || 30 * 60 * 1000);
const SESSION_MS = 90 * 60 * 1000;
const HEARTBEAT_MS = Number(process.env.HEARTBEAT_MS || 5000);
const OFFLINE_MS = 12000;
const TICK_MS = 500;
const ROLES = ['owner', 'maintainer', 'reviewer', 'contributor', 'viewer'];
const TASK_TYPES = ['deterministic', 'judgment', 'spike'];
const HUMAN_ID = /^[a-zA-Z0-9._:-]{1,80}$/;
const MODEL_FAMILY = /^[a-zA-Z0-9._:-]{1,40}$/;

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = openDb(path.join(DATA_DIR, 'hub.sqlite'));

const sql = (text) => db.prepare(text);
const now = () => Date.now();
const hex = (bytes = 6) => crypto.randomBytes(bytes).toString('hex');
const newId = (prefix) => prefix + '_' + hex(6);
const parseJson = (text, fallback = null) => {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
};

function httpError(message, statusCode = 400, extra = {}) {
  const err = new Error(message);
  err.statusCode = statusCode;
  Object.assign(err, extra);
  return err;
}

function getRoom() {
  return sql('SELECT * FROM rooms ORDER BY created_at LIMIT 1').get() || null;
}

function repoOf(room) {
  if (!room) return null;
  return { bare: room.repo_bare, work: room.repo_work };
}

let repoCache = { mainSha: null, commitCount: 0 };

function refreshRepo() {
  const room = getRoom();
  repoCache = room ? repoInfo(repoOf(room)) : { mainSha: null, commitCount: 0 };
}

function principalName(id) {
  const row = sql('SELECT name FROM principals WHERE id = ?').get(id);
  return row ? row.name : null;
}

// --- olaylar / SSE -------------------------------------------------------

const clients = new Set();
let version = 0;
let chainState = { ok: true, count: 0, lastHash: null, brokenAt: null };
const chainTails = new Map();

function loadChain() {
  const rows = sql('SELECT * FROM events ORDER BY id').all();
  chainState = verifyEventRows(rows);
  chainTails.clear();
  for (const row of rows) {
    const key = row.room_id === null || row.room_id === undefined ? '__none__' : row.room_id;
    chainTails.set(key, row.hash || null);
  }
  if (!chainState.ok) console.error('[hub] OLAY ZİNCİRİ BOZUK — olay ' + chainState.brokenAt);
}

function emit(type, actor, data = {}) {
  const ts = now();
  const room = getRoom();
  const roomId = room ? room.id : null;
  const key = roomId === null ? '__none__' : roomId;
  const payloadData = JSON.parse(JSON.stringify(data === undefined ? {} : data));
  let seq;
  let hash;
  let prevHash;
  db.exec('BEGIN IMMEDIATE');
  try {
    const last = roomId === null
      ? sql('SELECT hash FROM events WHERE room_id IS NULL ORDER BY id DESC LIMIT 1').get()
      : sql('SELECT hash FROM events WHERE room_id = ? ORDER BY id DESC LIMIT 1').get(roomId);
    prevHash = last ? last.hash : null;
    seq = Number(sql('SELECT COALESCE(MAX(id), 0) AS n FROM events').get().n) + 1;
    hash = eventHash({ seq, roomId, type, actor: actor ?? null, ts, data: payloadData, prevHash });
    sql('INSERT INTO events(id, room_id, type, actor, ts, data_json, hash, prev_hash) ' +
      'VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
      .run(seq, roomId, type, actor ?? null, ts, JSON.stringify(payloadData), hash, prevHash);
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    throw err;
  }
  chainTails.set(key, hash);
  chainState = {
    ok: chainState.ok,
    count: chainState.count + 1,
    lastHash: hash,
    brokenAt: chainState.brokenAt,
  };
  version += 1;
  broadcast();
  return { id: seq, type, ts, actor: actor ?? null, data };
}

function broadcast() {
  if (!clients.size) return;
  const payload = 'event: state\ndata: ' + JSON.stringify(snapshot(null)) + '\n\n';
  for (const res of clients) {
    try {
      res.write(payload);
    } catch {
      clients.delete(res);
    }
  }
}

const milestones = createMilestones({
  db,
  now,
  newId,
  emit,
  getRoom,
  httpError,
  parseJson,
  sessionMs: SESSION_MS,
});

// --- DTO -----------------------------------------------------------------

function taskDto(row) {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    status: row.status,
    spec: parseJson(row.spec_json, {}),
    rubric: parseJson(row.rubric_json, null),
    createdBy: row.created_by,
    createdAt: row.created_at,
    closedAt: row.closed_at,
    winnerCandidateId: row.winner_candidate_id,
    winnerEpoch: row.winner_epoch,
    mergedSha: row.merged_sha,
    testCmd: row.test_cmd || 'node --test',
    writes: writesOf(row),
    deadlineAt: row.deadline_at || null,
    decision: parseJson(row.decision_json, null),
    revertedAt: row.status === 'reverted' ? row.closed_at : null,
  };
}

function reviewRows(candidateId) {
  return sql(
    'SELECT r.*, p.human_id AS principal_human, p.model_family AS principal_family ' +
    'FROM reviews r LEFT JOIN principals p ON p.id = COALESCE(r.judge_principal_id, r.reviewer_id) ' +
    'WHERE r.candidate_id = ? ORDER BY r.created_at, r.id',
  ).all(candidateId);
}

// Oy sayımı: aynı human_id birden çok principal'a sahipse tek oy; aileler
// efektif oylardan sayılır. Ham inceleme sayısı ayrıca raporlanır.
function humanOf(principalId) {
  const row = sql('SELECT human_id FROM principals WHERE id = ?').get(principalId);
  return row ? row.human_id : null;
}

function sameHuman(principal, principalId) {
  const a = principal.human_id || principal.id;
  const b = humanOf(principalId);
  return a && b && a === b;
}

function reviewSummary(candidateId) {
  const producer = sql('SELECT p.human_id AS human_id FROM candidates c JOIN principals p ON p.id = c.principal_id WHERE c.id = ?').get(candidateId);
  const producerHuman = producer ? producer.human_id : null;
  const rows = reviewRows(candidateId).filter((row) => {
    const human = row.judge_human_id || row.principal_human || row.judge_principal_id || row.reviewer_id;
    return !producerHuman || human !== producerHuman;
  });
  const humans = new Map();
  for (const row of rows) {
    const human = row.judge_human_id || row.principal_human || row.judge_principal_id || row.reviewer_id;
    if (!humans.has(human)) {
      humans.set(human, {
        family: row.judge_model_family || row.principal_family || 'legacy',
        row,
      });
    }
  }
  const effective = [...humans.values()].map((entry) => entry.row);
  const families = new Set([...humans.values()].map((entry) => entry.family));
  const scores = effective.flatMap((row) => Object.values(parseJson(row.scores_json, {})));
  const average = scores.length ? scores.reduce((sum, n) => sum + n, 0) / scores.length : 0;
  return {
    reviews: rows.length,
    distinctReviewers: new Set(rows.map((row) => row.judge_principal_id || row.reviewer_id)).size,
    distinctHumans: humans.size,
    distinctFamilies: families.size,
    families: [...families].sort(),
    effectiveVotes: effective.length,
    average: Math.round(average * 100) / 100,
    veto: scores.some((n) => n <= 1),
  };
}

function candidateDto(row) {
  return {
    id: row.id,
    taskId: row.task_id,
    producerId: row.principal_id,
    producer: principalName(row.principal_id),
    brain: row.brain,
    baseSha: row.base_sha,
    patchSha: row.patch_sha || null,
    paths: Object.keys(parseJson(row.files_json, {})),
    fenceSeq: row.fence_seq,
    status: row.status,
    verdict: parseJson(row.verdict_json, null),
    reviewSummary: reviewSummary(row.id),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function reviewDto(row) {
  return {
    id: row.id,
    candidateId: row.candidate_id,
    taskId: row.task_id,
    reviewerId: row.judge_principal_id || row.reviewer_id,
    reviewer: principalName(row.judge_principal_id || row.reviewer_id),
    humanId: row.judge_human_id,
    modelFamily: row.judge_model_family,
    scores: parseJson(row.scores_json, {}),
    comment: row.comment,
    average: row.average,
    createdAt: row.created_at,
  };
}

function decisionDto(row) {
  return {
    id: row.id,
    taskId: row.task_id,
    candidateId: row.candidate_id,
    actorId: row.actor_id,
    actor: principalName(row.actor_id),
    action: row.action,
    note: row.rationale || row.note,
    rationale: row.rationale || row.note,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    payload: parseJson(row.payload_json, null),
    supersedes: row.supersedes || null,
    reversal: parseJson(row.reversal_json, null),
    createdAt: row.created_at,
  };
}

function snapshot(me) {
  const room = getRoom();
  const ts = now();
  const tasks = sql('SELECT * FROM tasks ORDER BY created_at, id').all().map((row) => {
    const count = sql('SELECT COUNT(*) AS n FROM candidates WHERE task_id = ?').get(row.id).n;
    return { ...taskDto(row), candidateCount: Number(count) };
  });
  const candidates = sql('SELECT * FROM candidates ORDER BY created_at, id').all().map(candidateDto);
  const reviews = sql('SELECT * FROM reviews ORDER BY created_at, id').all().map(reviewDto);
  const builds = sql('SELECT * FROM builds ORDER BY at DESC, id DESC LIMIT 50').all().map((row) => ({
    id: row.id,
    candidateId: row.candidate_id,
    taskId: row.task_id,
    generation: row.generation,
    baseSha: row.base_sha,
    treeSha: row.tree_sha,
    testCmd: row.test_cmd,
    exitCode: row.exit_code,
    logDigest: row.log_digest,
    durationMs: row.duration_ms,
    host: row.host,
    patchSha: row.patch_sha || null,
    state: row.state,
    at: row.at,
  }));
  const decisions = sql('SELECT * FROM decisions ORDER BY created_at, id').all().map(decisionDto);
  const running = sql("SELECT * FROM execs WHERE state = 'running'").all();
  const runners = sql('SELECT * FROM runners ORDER BY created_at, id').all().map((runner) => {
    const current = running.find((exec) => exec.runner_id === runner.id) || null;
    const offline = Boolean(runner.offline) || ts - (runner.last_seen || 0) > OFFLINE_MS;
    return {
      id: runner.id,
      lastSeen: runner.last_seen,
      verified: runner.verified,
      status: offline ? 'offline' : current ? 'working' : 'idle',
      currentExec: current
        ? {
          execId: current.id,
          fence: current.fence,
          targetType: current.target_type,
          targetId: current.target_id,
          state: current.state,
          leaseExpiresAt: current.lease_expires_at,
          deadlineAt: current.deadline_at || null,
          progress: parseJson(current.progress_json, null),
        }
        : null,
    };
  });
  const events = sql('SELECT * FROM events ORDER BY id DESC LIMIT 100').all().reverse().map((event) => ({
    id: event.id,
    type: event.type,
    ts: event.ts,
    actor: event.actor,
    data: parseJson(event.data_json, {}),
  }));
  const eventCount = Number(sql('SELECT COUNT(*) AS n FROM events').get().n);
  return {
    room: room
      ? {
        id: room.id,
        name: room.name,
        ownerId: room.owner_id,
        repo: { mainSha: repoCache.mainSha, commitCount: repoCache.commitCount },
      }
      : null,
    tasks,
    candidates,
    reviews,
    builds,
    decisions,
    runners,
    execs: running.map((exec) => ({
      id: exec.id,
      runnerId: exec.runner_id,
      targetType: exec.target_type,
      targetId: exec.target_id,
      fence: exec.fence,
      state: exec.state,
      leaseExpiresAt: exec.lease_expires_at,
      deadlineAt: exec.deadline_at || null,
      progress: parseJson(exec.progress_json, null),
    })),
    events,
    eventCount,
    eventChain: { ...chainState },
    config: {
      leaseMs: LEASE_MS,
      heartbeatMs: HEARTBEAT_MS,
      offlineMs: OFFLINE_MS,
      tickMs: TICK_MS,
      roles: ROLES,
      palette: PALETTE,
      kinds: KINDS,
      rubric: RUBRIC,
      vitrinUrl: VITRIN_URL,
      sessionMs: SESSION_MS,
    },
    milestone: milestones.stateBlock(),
    me: me
      ? {
        id: me.id,
        name: me.name,
        role: me.role,
        humanId: me.human_id,
        modelFamily: me.model_family,
      }
      : null,
    now: ts,
    version,
  };
}

// --- kimlik --------------------------------------------------------------

function bearer(req) {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : null;
}

function authPrincipal(req) {
  const token = bearer(req);
  if (!token) return null;
  return sql('SELECT * FROM principals WHERE token = ?').get(token) || null;
}

function requirePrincipal(req, roles) {
  const principal = authPrincipal(req);
  if (!principal) throw httpError('giriş gerekli', 401, { reason: 'auth-required' });
  if (roles && !roles.includes(principal.role)) {
    throw httpError('yetki yok: ' + principal.role, 403, { reason: 'forbidden' });
  }
  return principal;
}

function authRunner(req) {
  const token = bearer(req);
  if (!token) return null;
  return sql('SELECT * FROM runners WHERE token = ?').get(token) || null;
}

function requireRunner(req) {
  const runner = authRunner(req);
  if (!runner) throw httpError('runner token gerekli', 401, { reason: 'auth-required' });
  return runner;
}

function touchRunner(runnerId) {
  const runner = sql('SELECT * FROM runners WHERE id = ?').get(runnerId);
  if (!runner) return;
  const ts = now();
  if (runner.offline) {
    sql('UPDATE runners SET offline = 0, last_seen = ? WHERE id = ?').run(ts, runnerId);
    emit('runner.online', null, { runnerId });
  } else {
    sql('UPDATE runners SET last_seen = ? WHERE id = ?').run(ts, runnerId);
  }
}

// --- aday dosyaları ------------------------------------------------------

function writesOf(task) {
  const list = parseJson(task.writes_json, null);
  return Array.isArray(list) && list.length ? list : ['objects/', 'reports/'];
}

function testCmdOf(task) {
  return String(task.test_cmd || 'node --test');
}

function normalizeFiles(task, files) {
  if (!files || typeof files !== 'object' || Array.isArray(files)) {
    throw httpError('files bir nesne olmalı', 422, { reason: 'files-invalid' });
  }
  const paths = Object.keys(files);
  if (paths.length < 1 || paths.length > 10) {
    throw httpError('1-10 dosya gerekli', 422, { reason: 'files-count' });
  }
  const out = {};
  let total = 0;
  for (const file of paths) {
    if (!/^[a-z0-9][a-z0-9._/-]{0,120}$/i.test(file) || file.includes('..')) {
      throw httpError('geçersiz yol: ' + file, 422, { reason: 'path-invalid' });
    }
    if (!isCleanRepoPath(file)) {
      throw httpError('yol kanonik değil: ' + file, 422, { reason: 'path-invalid' });
    }
    if (isProtectedPath(file) || testCmdPaths(testCmdOf(task)).includes(file)) {
      throw httpError('korunan yol değiştirilemez: ' + file, 422, { reason: 'protected-path' });
    }
    const allowed = writesOf(task);
    const ok = allowed.some((prefix) => {
      const pre = prefix.endsWith('/') ? prefix : prefix + '/';
      return file === prefix.replace(/\/$/, '') || file.startsWith(pre);
    });
    if (!ok) {
      throw httpError('yazılamaz yol: ' + file + ' (writes[]: ' + allowed.join(', ') + ')',
        422, { reason: 'path-not-allowed' });
    }
    const content = files[file];
    if (typeof content !== 'string') {
      throw httpError('dosya içeriği metin olmalı: ' + file, 422, { reason: 'file-content' });
    }
    const bytes = Buffer.byteLength(content);
    if (bytes > 65536) throw httpError('dosya çok büyük: ' + file, 413, { reason: 'file-too-large' });
    total += bytes;
    out[file] = content;
  }
  if (total > 262144) throw httpError('aday çok büyük', 413, { reason: 'candidate-too-large' });

  if (task.type === 'spike') {
    if (paths.length !== 1 || !/^reports\/[a-z0-9][a-z0-9._-]{0,60}\.md$/i.test(paths[0])) {
      throw httpError('spike adayı tek reports/*.md olmalı', 422, { reason: 'report-path' });
    }
    if (out[paths[0]].trim().length < 20) {
      throw httpError('rapor çok kısa', 422, { reason: 'report-short' });
    }
    return out;
  }

  const spec = parseJson(task.spec_json, {});
  // Sahne şeması yalnız objects/ veya reports/ hedefleyen görevlerde uygulanır.
  // Genel repo görevleri kendi testCmd + writes[] kurallarıyla çalışır.
  // 'objects' ve 'objects/' aynı sayılır; aksi halde şema denetimi atlanabilir (M6).
  // Yalnız objects/ hedefi sahne görevidir; reports/ tek başına sahne değildir.
  const sceneTask = writesOf(task).some((p) => p.replace(/\/$/, '') === 'objects');
  if (!sceneTask) return out;
  const expected = task.type === 'deterministic' ? 1 : Number(spec.count);
  if (paths.length !== expected) {
    throw httpError('dosya sayısı ' + expected + ' olmalı', 422, { reason: 'files-count' });
  }
  for (const file of paths) {
    if (!/^objects\/[a-z0-9][a-z0-9._-]{0,39}\.json$/i.test(file)) {
      throw httpError('obje yolu geçersiz: ' + file, 422, { reason: 'object-path' });
    }
    const id = file.slice('objects/'.length, -'.json'.length);
    const object = parseJson(out[file], null);
    const errors = validateObject(object, id);
    if (errors.length) throw httpError(file + ': ' + errors.join('; '), 422, { reason: 'object-invalid' });
    if (task.type === 'deterministic' && id !== String(spec.objectId)) {
      throw httpError('obje id görevle uyuşmuyor: ' + id, 422, { reason: 'object-id' });
    }
  }
  return out;
}

function normalizeResult(result) {
  if (!result || typeof result !== 'object') {
    throw httpError('result gerekli', 400, { reason: 'result-invalid' });
  }
  const passed = Boolean(result.passed);
  const tests = result.tests && typeof result.tests === 'object' ? result.tests : {};
  return {
    passed,
    tests: { pass: Number(tests.pass) || 0, fail: Number(tests.fail) || 0 },
    outputTail: String(result.outputTail || '').slice(-2000),
  };
}

// --- lease ---------------------------------------------------------------

function expireExec(exec) {
  const ts = now();
  const info = sql("UPDATE execs SET state = 'expired', updated_at = ? WHERE id = ? AND state = 'running'")
    .run(ts, exec.id);
  if (!info.changes) return;
  emit('exec.expired', exec.runner_id, {
    execId: exec.id,
    targetType: exec.target_type,
    targetId: exec.target_id,
    fence: exec.fence,
  });
}

// Görev deadline'ı mutlaktır: açık görev ve canlı exec'leri kapatır, karar kaydı bırakır.
function expireTasks() {
  const ts = now();
  const overdue = sql("SELECT * FROM tasks WHERE deadline_at IS NOT NULL AND deadline_at <= ? " +
    "AND status IN ('open', 'running', 'review', 'blocked_approval')").all(ts);
  for (const task of overdue) {
    const info = sql("UPDATE tasks SET status = 'failed', closed_at = ? WHERE id = ? " +
      "AND status IN ('open', 'running', 'review', 'blocked_approval')").run(ts, task.id);
    if (!info.changes) continue;
    for (const exec of sql("SELECT * FROM execs WHERE state = 'running' AND target_type = 'candidate' " +
      "AND target_id IN (SELECT id FROM candidates WHERE task_id = ?)").all(task.id)) {
      sql("UPDATE execs SET state = 'cancelled', cancelled_at = ?, updated_at = ? WHERE id = ?").run(ts, ts, exec.id);
      emit('exec.cancelled', null, { execId: exec.id, fence: exec.fence, reason: 'task-deadline' });
    }
    sql("UPDATE candidates SET status = 'rejected', verdict_json = ?, updated_at = ? " +
      "WHERE task_id = ? AND status = 'submitted'")
      .run(JSON.stringify({ reason: 'task-deadline' }), ts, task.id);
    recordDecision({
      taskId: task.id, candidateId: null, actorId: 'system', action: 'fail',
      rationale: 'Görev deadline aşıldı', subjectType: 'task', subjectId: task.id,
      payload: { deadlineAt: task.deadline_at },
    });
    emit('task.failed', null, { taskId: task.id, reason: 'deadline', deadlineAt: task.deadline_at });
  }
}

function expireLeases() {
  const ts = now();
  const expired = sql("SELECT * FROM execs WHERE state = 'running' AND lease_expires_at <= ?").all(ts);
  for (const exec of expired) expireExec(exec);
}

// Hub açılışında: ileri tarihli lease'i 2*TTL tavanına çek, geçmiştekini expired say.
function recoverLeasesOnStartup() {
  const ts = now();
  const limit = ts + LEASE_MS * 2;
  for (const exec of sql("SELECT * FROM execs WHERE state = 'running'").all()) {
    if (exec.lease_expires_at > limit) {
      sql('UPDATE execs SET lease_expires_at = ?, updated_at = ? WHERE id = ?').run(ts + LEASE_MS, ts, exec.id);
    } else if (exec.lease_expires_at <= ts) {
      sql("UPDATE execs SET state = 'expired', updated_at = ? WHERE id = ?").run(ts, exec.id);
    }
  }
}

// mergeVerified async olduğundan claimWinner ile finishBuild arasındaki çökme
// penceresi Gate süresini kapsar: restart sonrası status='open' + kazanan dolu
// olmak bu penceredir. Kazanan hâlâ submitted ise serbest bırakılır; aksi halde
// görev sonsuza dek 409 verirdi.
function recoverWedgedWinners() {
  const wedged = sql(
    "SELECT t.id AS task_id FROM tasks t JOIN candidates c ON c.id = t.winner_candidate_id " +
    "WHERE t.status = 'open' AND t.winner_candidate_id IS NOT NULL AND c.status = 'submitted'",
  ).all();
  for (const row of wedged) {
    releaseWinner(row.task_id);
    console.log('[hub] açılışta yarım kalan kazanan serbest bırakıldı: ' + row.task_id);
  }
}

// --- karar / merge yardımcıları -----------------------------------------

function taskById(id) {
  return sql('SELECT * FROM tasks WHERE id = ?').get(id) || null;
}

function candidateById(id) {
  return sql('SELECT * FROM candidates WHERE id = ?').get(id) || null;
}

function rejectCandidate(candidate, reason, extra = {}) {
  const ts = now();
  sql("UPDATE candidates SET status = 'rejected', verdict_json = ?, updated_at = ? WHERE id = ?")
    .run(JSON.stringify({ reason, ...extra }), ts, candidate.id);
  emit('candidate.rejected', null, {
    candidateId: candidate.id,
    taskId: candidate.task_id,
    producerId: candidate.principal_id,
    reason,
  });
}

function claimWinner(taskId, candidateId) {
  const row = sql(
    "UPDATE tasks SET winner_candidate_id = ?, winner_epoch = winner_epoch + 1 " +
    "WHERE id = ? AND winner_candidate_id IS NULL AND status = 'open' RETURNING winner_epoch",
  ).get(candidateId, taskId);
  return row ? Number(row.winner_epoch) : null;
}

function releaseWinner(taskId) {
  sql('UPDATE tasks SET winner_candidate_id = NULL WHERE id = ?').run(taskId);
}

function judgeReviews(candidateId) {
  const summary = reviewSummary(candidateId);
  let reason = null;
  if (summary.distinctHumans < 2) reason = 'insufficient_human';
  else if (summary.distinctFamilies < 2) reason = 'insufficient_family';
  else if (summary.veto) reason = 'veto';
  else if (summary.average < 3.5) reason = 'score-below';
  return { summary, reason };
}

function recordDecision({ taskId, candidateId, actorId, action, rationale, subjectType, subjectId, payload,
  supersedes, reversal }) {
  const id = newId('dec');
  const ts = now();
  sql('INSERT INTO decisions(id, task_id, candidate_id, actor_id, action, note, rationale, ' +
    'subject_type, subject_id, payload_json, supersedes, reversal_json, created_at) ' +
    'VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(
      id,
      taskId,
      candidateId ?? null,
      actorId,
      action,
      rationale,
      rationale,
      subjectType,
      subjectId,
      JSON.stringify(payload || {}),
      supersedes ?? null,
      reversal ? JSON.stringify(reversal) : null,
      ts,
    );
  return { id, ts };
}

function finalizeMerge(task, candidate, gate, actorId) {
  const ts = now();
  sql("UPDATE tasks SET status = 'merged', merged_sha = ?, closed_at = ? WHERE id = ?")
    .run(gate.sha, ts, task.id);
  sql("UPDATE candidates SET status = 'merged', updated_at = ? WHERE id = ?").run(ts, candidate.id);
  emit('candidate.merged', actorId, { candidateId: candidate.id, taskId: task.id, sha: gate.sha });

  const others = sql("SELECT * FROM candidates WHERE task_id = ? AND id <> ? AND status = 'submitted'")
    .all(task.id, candidate.id);
  for (const other of others) {
    sql("UPDATE candidates SET status = 'rejected', verdict_json = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify({ reason: 'already_decided' }), ts, other.id);
    sql("UPDATE execs SET state = 'cancelled', updated_at = ? " +
      "WHERE target_type = 'candidate' AND target_id = ? AND state = 'running'").run(ts, other.id);
    emit('candidate.rejected', actorId, { candidateId: other.id, taskId: task.id, reason: 'already_decided' });
  }
  emit('task.merged', actorId, {
    taskId: task.id,
    candidateId: candidate.id,
    sha: gate.sha,
    tests: gate.tests,
  });
}

// I4: merge edilen ağaç = test edilen ağaç. Satır Gate'ten ÖNCE 'building' olarak
// yazılır; hub Gate/push arasında ölürse satır görünür kalır (satırsız merge yok).
// Gate dönünce aynı satır sonuçla güncellenir; satır silinmez.
function startBuild(task, candidate) {
  const id = newId('bld');
  sql('INSERT INTO builds(id, candidate_id, task_id, generation, base_sha, tree_sha, test_cmd, ' +
    'exit_code, log_digest, duration_ms, host, patch_sha, state, at) ' +
    'VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(
      id,
      candidate.id,
      task.id,
      Number(candidate.generation) || 0,
      String(candidate.base_sha || ''),
      null,
      testCmdOf(task),
      null,
      null,
      null,
      String(process.env.HOSTNAME || '').slice(0, 60),
      candidate.patch_sha || null,
      'building',
      now(),
    );
  return { id, startedAt: Date.now() };
}

function finishBuild(build, gate) {
  const durationMs = Number.isFinite(Number(gate.durationMs))
    ? Number(gate.durationMs)
    : Date.now() - build.startedAt;
  sql('UPDATE builds SET base_sha = COALESCE(?, base_sha), tree_sha = ?, exit_code = ?, ' +
    'log_digest = ?, duration_ms = ?, state = ? WHERE id = ?')
    .run(
      gate.baseSha || null,
      gate.ok ? gate.sha : null,
      gate.ok ? 0 : 1,
      gate.logDigest || null,
      durationMs,
      gate.ok ? 'passed' : 'failed',
      build.id,
    );
}

async function mergeVerified(task, candidate, actorId) {
  const epoch = claimWinner(task.id, candidate.id);
  if (epoch === null) {
    rejectCandidate(candidate, 'already_decided');
    return { ok: false, status: 409, reason: 'already_decided' };
  }
  const room = getRoom();
  if (!room) return { ok: false, status: 409, reason: 'no-room' };
  const build = startBuild(task, candidate);
  const gate = await gateAndMerge(repoOf(room), {
    candidateId: candidate.id,
    baseSha: candidate.base_sha,
    files: parseJson(candidate.files_json, {}),
    testCmd: testCmdOf(task),
    allowedPaths: writesOf(task),
  });
  finishBuild(build, gate);
  const buildId = build.id;
  if (!gate.ok) {
    releaseWinner(task.id);
    rejectCandidate(candidate, 'gate-' + gate.reason, { output: gate.output || '' });
    emit('gate.failed', actorId, {
      candidateId: candidate.id,
      taskId: task.id,
      buildId,
      reason: gate.reason,
      output: gate.output || '',
    });
    return { ok: false, status: 200, reason: gate.reason, gate };
  }
  refreshRepo();
  emit('gate.passed', actorId, {
    candidateId: candidate.id,
    taskId: task.id,
    buildId,
    sha: gate.sha,
    tests: gate.tests,
  });
  finalizeMerge(task, candidate, gate, actorId);
  updateServerInfo(room.repo_bare);
  return { ok: true, sha: gate.sha, gate, epoch };
}

// --- HTTP ---------------------------------------------------------------

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(data),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(data);
}

function sendEmpty(res, status) {
  res.writeHead(status, { 'cache-control': 'no-store' });
  res.end();
}

function errorPayload(err) {
  const body = { error: err.message };
  if (err.reason) body.reason = err.reason;
  if (err.summary) body.summary = err.summary;
  if (err.gate) body.gate = err.gate;
  return body;
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw httpError('gövde çok büyük', 413, { reason: 'body-too-large' });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw httpError('geçersiz JSON gövdesi', 400, { reason: 'json-invalid' });
  }
}

// --- MCP (POST /mcp) -----------------------------------------------------
// Stateless JSON-RPC 2.0 taşıması: iş mantığı kopyalanmaz, kimlikli loopback
// HTTP ile mevcut hub API'si çağrılır; auth/validasyon tek yerde kalır.

const MCP_BODY_LIMIT = 64 * 1024;
const MCP_PROTOCOLS = ['2024-11-05', '2025-03-26', '2025-06-18'];
const MCP_INSTRUCTIONS = 'Sahne Odası: görev listele, beyan et, aday gönder, inceleme yaz.';

async function readMcpMessage(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MCP_BODY_LIMIT) throw httpError('MCP gövdesi çok büyük', 413, { reason: 'body-too-large' });
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function mcpApi(token, method, pathname, body) {
  const port = server.address().port;
  const res = await fetch('http://127.0.0.1:' + port + pathname, {
    method,
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + token,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {}
  }
  if (!res.ok) {
    const message = parsed?.error || text || 'HTTP ' + res.status;
    throw new Error(String(message) + (parsed?.reason ? ' (' + parsed.reason + ')' : ''));
  }
  return parsed;
}

async function handleMcp(req, res) {
  const msg = await readMcpMessage(req);
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } });
    return;
  }
  if (!authPrincipal(req)) {
    sendJson(res, 401, { jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32001, message: 'giriş gerekli' } });
    return;
  }
  const token = bearer(req);
  const id = msg.id ?? null;
  const result = (payload) => sendJson(res, 200, { jsonrpc: '2.0', id, result: payload });
  const fail = (code, message) => sendJson(res, 200, { jsonrpc: '2.0', id, error: { code, message } });
  const method = msg.method;
  if (method === 'initialize') {
    const requested = String(msg.params?.protocolVersion || '');
    result({
      protocolVersion: MCP_PROTOCOLS.includes(requested) ? requested : '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'agent-room', version: '0.1.0' },
      instructions: MCP_INSTRUCTIONS,
    });
    return;
  }
  if (method === 'notifications/initialized') {
    sendEmpty(res, 202);
    return;
  }
  if (method === 'ping') {
    result({});
    return;
  }
  if (method === 'tools/list') {
    result({ tools: TOOLS });
    return;
  }
  if (method === 'tools/call') {
    const name = String(msg.params?.name || '');
    if (!TOOLS.some((tool) => tool.name === name)) {
      fail(-32602, 'bilinmeyen araç: ' + name);
      return;
    }
    try {
      const payload = await callTool(name, msg.params?.arguments || {}, {
        get: (pathname) => mcpApi(token, 'GET', pathname),
        post: (pathname, body) => mcpApi(token, 'POST', pathname, body),
      });
      result({ content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], isError: false });
    } catch (err) {
      result({ content: [{ type: 'text', text: String(err.message || err) }], isError: true });
    }
    return;
  }
  fail(-32601, 'method not found: ' + method);
}

function serveIndex(res) {
  let html;
  try {
    html = fs.readFileSync(INDEX_PATH);
  } catch {
    sendJson(res, 500, { error: 'public/m1.html okunamadı' });
    return;
  }
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': html.length,
    'cache-control': 'no-store',
  });
  res.end(html);
}

function handleStream(req, res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.write('retry: 1000\n\n');
  res.write('event: state\ndata: ' + JSON.stringify(snapshot(authPrincipal(req))) + '\n\n');
  clients.add(res);
  req.on('close', () => clients.delete(res));
}

// Salt okunur Git smart HTTP. Kimlik mevcut principal token'ıdır (runner token
// değil); yazma yalnız hub Gate'i ve revert akışındadır.
async function handleGitHttp(req, res, pathname) {
  const room = getRoom();
  if (!room) {
    sendJson(res, 404, { error: 'oda yok', reason: 'no-room' });
    return;
  }
  const token = gitTokenFromRequest(req);
  const principal = token ? authPrincipal({ headers: { authorization: 'Bearer ' + token } }) : null;
  if (!principal) {
    res.writeHead(401, {
      'content-type': 'application/json; charset=utf-8',
      'www-authenticate': 'Basic realm="agent-room"',
      'cache-control': 'no-store',
    });
    res.end(JSON.stringify({ error: 'giriş gerekli', reason: 'auth-required' }));
    return;
  }
  if (isUnsafeRepoPath(pathname)) {
    sendJson(res, 400, { error: 'geçersiz repo yolu', reason: 'path-invalid' });
    return;
  }
  if (wantsReceivePack(req)) {
    sendJson(res, 403, { error: 'repo salt okunur; yazma yalnız Gate üzerinden', reason: 'read-only' });
    return;
  }
  await serveGitHttp(req, res, { bare: room.repo_bare, principal });
}

const server = http.createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, 'http://localhost');
    const method = req.method;

    if (method === 'GET' && (pathname === '/' || pathname === '/m1')) {
      serveIndex(res);
      return;
    }
    if (method === 'GET' && pathname === '/favicon.ico') {
      sendEmpty(res, 204);
      return;
    }
    if ((method === 'GET' || method === 'POST') && pathname.startsWith('/repo.git/')) {
      await handleGitHttp(req, res, pathname);
      return;
    }
    if (method === 'GET' && pathname === '/api/state') {
      sendJson(res, 200, snapshot(authPrincipal(req)));
      return;
    }
    if (method === 'GET' && pathname === '/api/stream') {
      handleStream(req, res);
      return;
    }
    if (method === 'POST' && pathname === '/mcp') {
      await handleMcp(req, res);
      return;
    }
    if (method === 'POST' && pathname === '/api/auth/login') {
      const body = await readJson(req);
      const inviteCode = String(body.invite || '').trim();
      const name = String(body.name || '').trim();
      if (!/^[\p{L}0-9 ._-]{2,40}$/u.test(name)) {
        throw httpError('isim 2-40 karakter olmalı', 400, { reason: 'name-invalid' });
      }
      const invite = sql('SELECT * FROM invites WHERE code = ?').get(inviteCode);
      if (!invite || invite.used_by) {
        throw httpError('davet geçersiz veya kullanılmış', 401, { reason: 'invite-invalid' });
      }
      if (sql('SELECT id FROM principals WHERE name = ?').get(name)) {
        throw httpError('bu isim zaten kayıtlı', 409, { reason: 'name-taken' });
      }
      const id = newId('p');
      const token = hex(24);
      const ts = now();
      const humanId = invite.human_id || 'human_' + hex(6);
      const modelFamily = invite.model_family || 'human';
      sql('INSERT INTO principals(id, name, role, token, human_id, model_family, created_at) ' +
        'VALUES(?, ?, ?, ?, ?, ?, ?)')
        .run(id, name, invite.role, token, humanId, modelFamily, ts);
      sql('UPDATE invites SET used_by = ?, used_at = ? WHERE code = ?').run(id, ts, invite.code);
      emit('principal.joined', id, { name, role: invite.role, humanId, modelFamily });
      sendJson(res, 200, {
        token,
        principal: { id, name, role: invite.role, humanId, modelFamily },
      });
      return;
    }
    if (method === 'POST' && pathname === '/api/invites') {
      const owner = requirePrincipal(req, ['owner']);
      const body = await readJson(req);
      const role = String(body.role || 'contributor');
      if (!ROLES.includes(role)) throw httpError('geçersiz rol', 400, { reason: 'role-invalid' });
      const humanId = String(body.human_id || ('human_' + hex(6))).trim();
      const modelFamily = String(body.model_family || 'human').trim();
      if (!HUMAN_ID.test(humanId)) throw httpError('human_id geçersiz', 400, { reason: 'human-id' });
      if (!MODEL_FAMILY.test(modelFamily)) throw httpError('model_family geçersiz', 400, { reason: 'model-family' });
      const code = 'inv_' + hex(8);
      sql('INSERT INTO invites(code, role, human_id, model_family, created_by, created_at) VALUES(?, ?, ?, ?, ?, ?)')
        .run(code, role, humanId, modelFamily, owner.id, now());
      emit('invite.created', owner.id, { role, humanId, modelFamily });
      sendJson(res, 201, { code, role, humanId, modelFamily });
      return;
    }
    if (method === 'POST' && pathname === '/api/rooms') {
      const owner = requirePrincipal(req, ['owner']);
      if (getRoom()) throw httpError('oda zaten var', 409, { reason: 'room-exists' });
      const body = await readJson(req);
      const name = String(body.name || '').trim();
      if (name.length < 2 || name.length > 60) throw httpError('oda adı 2-60 karakter', 400, { reason: 'name-invalid' });
      const id = newId('room');
      const dir = path.join(DATA_DIR, 'rooms', id);
      let repo;
      try {
        repo = initRoomRepo(dir);
      } catch (err) {
        fs.rmSync(dir, { recursive: true, force: true });
        throw httpError('repo oluşturulamadı: ' + err.message, 500, { reason: 'repo-init' });
      }
      sql('INSERT INTO rooms(id, name, owner_id, repo_bare, repo_work, created_at) VALUES(?, ?, ?, ?, ?, ?)')
        .run(id, name, owner.id, repo.bare, repo.work, now());
      refreshRepo();
      emit('room.created', owner.id, { roomId: id, name, mainSha: repoCache.mainSha });
      milestones.ensureSession(sql('SELECT * FROM rooms WHERE id = ?').get(id));
      sendJson(res, 201, {
        room: { id, name, ownerId: owner.id, repo: { mainSha: repoCache.mainSha, commitCount: repoCache.commitCount } },
        repo,
      });
      return;
    }
    if (method === 'POST' && pathname === '/api/tasks') {
      const principal = requirePrincipal(req, ['owner', 'maintainer']);
      const room = getRoom();
      if (!room) throw httpError('önce oda açılmalı', 409, { reason: 'no-room' });
      const body = await readJson(req);
      const type = String(body.type || '');
      if (!TASK_TYPES.includes(type)) throw httpError('geçersiz görev tipi', 400, { reason: 'type-invalid' });
      const title = String(body.title || '').trim();
      if (title.length < 3 || title.length > 80) throw httpError('başlık 3-80 karakter', 400, { reason: 'title-invalid' });
      const spec = body.spec;
      if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
        throw httpError('spec nesne olmalı', 400, { reason: 'spec-invalid' });
      }
      if (type === 'deterministic' && spec.template) {
        // Sahne doğrulaması yalnız şablon verilmişse; genel repoda spec serbest.
        const objectId = String(spec.objectId || '');
        if (!objectId) throw httpError('spec.objectId gerekli', 400, { reason: 'spec-invalid' });
        const errors = validateObject(spec.template, objectId);
        if (errors.length) throw httpError('görev şablonu geçersiz: ' + errors.join('; '), 400, { reason: 'template-invalid' });
      } else if (type === 'judgment') {
        if (!Number.isInteger(spec.count) || spec.count < 1 || spec.count > 4) {
          throw httpError('judgment spec.count 1-4 olmalı', 400, { reason: 'spec-invalid' });
        }
      } else if (type === 'spike') {
        if (!String(spec.question || '').trim()) throw httpError('spike spec.question gerekli', 400, { reason: 'spec-invalid' });
      }
      const testCmd = String(body.testCmd || 'node --test').trim().slice(0, 200);
      if (!testCmd || /[;&|>`$]/.test(testCmd)) {
        throw httpError('testCmd basit komut olmalı (kabuk operatörü yok)', 400, { reason: 'test-cmd-invalid' });
      }
      for (const rel of testCmdPaths(testCmd)) {
        if (!pathExistsAt(repoOf(room), repoCache.mainSha, rel)) {
          throw httpError('testCmd mevcut bir dosyayı göstermeli: ' + rel, 400, { reason: 'test-cmd-path' });
        }
      }
      const writes = Array.isArray(body.writes) && body.writes.length
        ? body.writes.map((w) => String(w)).filter((w) => /^[a-z0-9][a-z0-9._/-]*$/i.test(w) && !w.includes('..')).slice(0, 20)
        : ['objects/', 'reports/'];
      if (!writes.length) throw httpError('writes[] geçersiz', 400, { reason: 'writes-invalid' });
      const coversObjects = writes.some((w) => w.replace(/\/$/, '') === 'objects');
      if (type === 'deterministic' && coversObjects && (!String(spec.objectId || '').trim())) {
        throw httpError('objects/ hedefleyen görev spec.objectId ister', 400, { reason: 'spec-invalid' });
      }
      const deadlineMs = Number.isFinite(Number(body.deadlineMs)) && Number(body.deadlineMs) > 0
        ? Math.min(Number(body.deadlineMs), 24 * 60 * 60 * 1000)
        : null;
      const id = newId('t');
      sql('INSERT INTO tasks(id, room_id, type, title, status, spec_json, rubric_json, created_by, created_at, exec_seq, ' +
        'test_cmd, writes_json, deadline_at, generation) ' +
        "VALUES(?, ?, ?, ?, 'open', ?, ?, ?, ?, 0, ?, ?, ?, 0)")
        .run(id, room.id, type, title, JSON.stringify(spec),
          type === 'judgment' ? JSON.stringify(RUBRIC) : null, principal.id, now(),
          testCmd, JSON.stringify(writes), deadlineMs ? now() + deadlineMs : null);
      emit('task.created', principal.id, { taskId: id, type, title });
      sendJson(res, 201, { task: taskDto(taskById(id)) });
      return;
    }

    const claimMatch = /^\/api\/tasks\/([^/]+)\/claim$/.exec(pathname);
    if (method === 'POST' && claimMatch) {
      const principal = requirePrincipal(req, ['owner', 'maintainer', 'contributor']);
      const task = taskById(decodeURIComponent(claimMatch[1]));
      if (!task) throw httpError('görev yok', 404, { reason: 'task-not-found' });
      if (task.status !== 'open') throw httpError('görev açık değil', 409, { reason: 'task-closed' });
      if (task.deadline_at && now() >= task.deadline_at) {
        throw httpError('görev deadline aşıldı', 409, { reason: 'deadline' });
      }
      sql('INSERT INTO brain_claims(id, task_id, principal_id, created_at) VALUES(?, ?, ?, ?)')
        .run(newId('brain'), task.id, principal.id, now());
      emit('brain.claimed', principal.id, { taskId: task.id, name: principal.name });
      sendJson(res, 200, {
        task: taskDto(task),
        baseSha: repoCache.mainSha,
        repo: { mainSha: repoCache.mainSha, commitCount: repoCache.commitCount },
      });
      return;
    }
    const cancelTaskMatch = /^\/api\/tasks\/([^/]+)\/cancel$/.exec(pathname);
    if (method === 'POST' && cancelTaskMatch) {
      const principal = requirePrincipal(req, ['owner', 'maintainer']);
      const body = await readJson(req);
      const rationale = String(body.rationale || '').trim();
      if (rationale.length < 3) throw httpError('gerekçe zorunlu', 400, { reason: 'rationale-required' });
      const task = taskById(decodeURIComponent(cancelTaskMatch[1]));
      if (!task) throw httpError('görev yok', 404, { reason: 'task-not-found' });
      if (task.status === 'merged' || task.status === 'closed') {
        throw httpError('merge edilmiş iş iptal edilmez; revert kullan', 409, { reason: 'use-revert' });
      }
      if (task.status === 'cancelled' || task.status === 'failed' || task.status === 'reverted') {
        throw httpError('görev zaten kapalı: ' + task.status, 409, { reason: 'task-closed' });
      }
      const ts = now();
      sql("UPDATE tasks SET status = 'cancelled', cancelled_at = ?, closed_at = ? WHERE id = ?").run(ts, ts, task.id);
      for (const exec of sql("SELECT * FROM execs WHERE target_type = 'candidate' AND state = 'running' " +
        "AND target_id IN (SELECT id FROM candidates WHERE task_id = ?)").all(task.id)) {
        sql("UPDATE execs SET state = 'cancelled', cancelled_at = ?, updated_at = ? WHERE id = ?").run(ts, ts, exec.id);
      }
      sql("UPDATE candidates SET status = 'rejected', verdict_json = ?, updated_at = ? " +
        "WHERE task_id = ? AND status = 'submitted'")
        .run(JSON.stringify({ reason: 'task-cancelled' }), ts, task.id);
      recordDecision({
        taskId: task.id, candidateId: null, actorId: principal.id, action: 'cancel',
        rationale, subjectType: 'task', subjectId: task.id, payload: {},
      });
      emit('task.cancelled', principal.id, { taskId: task.id });
      sendJson(res, 200, { task: taskDto(taskById(task.id)) });
      return;
    }

    const revertMatch = /^\/api\/tasks\/([^/]+)\/revert$/.exec(pathname);
    if (method === 'POST' && revertMatch) {
      const principal = requirePrincipal(req, ['owner', 'maintainer']);
      const body = await readJson(req);
      const rationale = String(body.rationale || '').trim();
      if (rationale.length < 3) throw httpError('gerekçe zorunlu', 400, { reason: 'rationale-required' });
      const task = taskById(decodeURIComponent(revertMatch[1]));
      if (!task) throw httpError('görev yok', 404, { reason: 'task-not-found' });
      if (task.status !== 'merged' || !task.merged_sha) {
        throw httpError('geri alınacak merge yok', 409, { reason: 'not-merged' });
      }
      const room = getRoom();
      if (!room) throw httpError('oda yok', 409, { reason: 'no-room' });
      const result = await revertCommit(repoOf(room), { sha: task.merged_sha });
      if (!result.ok) {
        emit('revert.failed', principal.id, { taskId: task.id, sha: task.merged_sha, reason: result.reason });
        throw httpError('geri alma uygulanamadı: ' + result.reason, 409, { reason: result.reason, output: result.output });
      }
      updateServerInfo(room.repo_bare);
      refreshRepo();
      const ts = now();
      sql("UPDATE tasks SET status = 'reverted', closed_at = ? WHERE id = ?").run(ts, task.id);
      const decision = recordDecision({
        taskId: task.id,
        candidateId: task.winner_candidate_id,
        actorId: principal.id,
        action: 'revert',
        rationale,
        subjectType: 'task',
        subjectId: task.id,
        payload: { revertedSha: task.merged_sha, revertSha: result.sha },
        supersedes: task.merged_sha,
        reversal: { reverted_sha: task.merged_sha, revert_sha: result.sha },
      });
      emit('task.reverted', principal.id, {
        taskId: task.id, revertedSha: task.merged_sha, revertSha: result.sha, decisionId: decision.id,
      });
      sendJson(res, 200, { task: taskDto(taskById(task.id)), revertedSha: task.merged_sha, revertSha: result.sha });
      return;
    }

    const cancelExecMatch = /^\/api\/exec\/([^/]+)\/cancel$/.exec(pathname);
    if (method === 'POST' && cancelExecMatch) {
      const principal = requirePrincipal(req, ['owner', 'maintainer', 'contributor']);
      const exec = sql('SELECT * FROM execs WHERE id = ?').get(decodeURIComponent(cancelExecMatch[1]));
      if (!exec) throw httpError('exec yok', 404, { reason: 'exec-not-found' });
      if (exec.state !== 'running') throw httpError('exec çalışmıyor: ' + exec.state, 409, { reason: 'not-running' });
      if (principal.role === 'contributor') {
        const runner = sql('SELECT * FROM runners WHERE id = ?').get(exec.runner_id);
        if (!runner || runner.principal_id !== principal.id) {
          throw httpError('başka runner işi iptal edilemez', 403, { reason: 'not-owner' });
        }
      }
      const ts = now();
      sql("UPDATE execs SET state = 'cancelled', cancelled_at = ?, updated_at = ? WHERE id = ?").run(ts, ts, exec.id);
      emit('exec.cancelled', principal.id, { execId: exec.id, fence: exec.fence });
      sendJson(res, 200, { exec: { id: exec.id, state: 'cancelled' } });
      return;
    }

    if (method === 'POST' && pathname === '/api/candidates') {
      const principal = requirePrincipal(req, ['owner', 'maintainer', 'contributor']);
      const body = await readJson(req);
      const task = taskById(String(body.taskId || ''));
      if (!task) throw httpError('görev yok', 404, { reason: 'task-not-found' });
      if (task.status !== 'open') throw httpError('görev açık değil', 409, { reason: 'task-closed' });
      if (task.deadline_at && now() >= task.deadline_at) {
        throw httpError('görev deadline aşıldı', 409, { reason: 'deadline' });
      }
      const room = getRoom();
      if (!room) throw httpError('oda yok', 409, { reason: 'no-room' });
      const files = normalizeFiles(task, body.files);
      const baseSha = String(body.baseSha || '').trim().toLowerCase();
      if (!/^[0-9a-f]{40}$/.test(baseSha) || !hasSha(repoOf(room), baseSha)) {
        throw httpError('base_sha repoda bulunamadı', 400, { reason: 'base-sha' });
      }
      const id = newId('cand');
      const ts = now();
      // Onay yamaya bağlanır: dosya kümesinin kanonik özeti; rebase bu özeti değiştirmez.
      const patchSha = crypto.createHash('sha256')
        .update(JSON.stringify(Object.keys(files).sort().map((f) => [f, files[f]])))
        .digest('hex');
      sql('INSERT INTO candidates(id, task_id, principal_id, brain, base_sha, files_json, patch_sha, fence_seq, status, created_at, updated_at) ' +
        "VALUES(?, ?, ?, ?, ?, ?, ?, 0, 'submitted', ?, ?)")
        .run(id, task.id, principal.id, String(body.brain || 'http').slice(0, 40), baseSha, JSON.stringify(files), patchSha, ts, ts);
      emit('candidate.submitted', principal.id, {
        candidateId: id,
        taskId: task.id,
        producer: principal.name,
        brain: String(body.brain || 'http').slice(0, 40),
        paths: Object.keys(files),
      });
      sendJson(res, 201, { candidate: candidateDto(candidateById(id)) });
      return;
    }
    if (method === 'POST' && pathname === '/api/runners') {
      const principal = requirePrincipal(req, ['owner', 'maintainer', 'contributor']);
      const body = await readJson(req);
      const runnerId = String(body.runnerId || '').trim();
      if (!/^[a-zA-Z0-9._-]{1,40}$/.test(runnerId)) {
        throw httpError('runnerId 1-40 karakter [a-zA-Z0-9._-]', 400, { reason: 'runner-id' });
      }
      const token = hex(24);
      const existing = sql('SELECT * FROM runners WHERE id = ?').get(runnerId);
      if (existing) {
        // Runner kimliği sahibine bağlıdır; yeniden kayıt (token rotasyonu) yalnız
        // owner'a açıktır, aksi halde başka principal runner'ın exec'lerini devralır.
        if (existing.principal_id && existing.principal_id !== principal.id && principal.role !== 'owner') {
          throw httpError('runner kimliği başka principal tarafından alınmış', 409, { reason: 'runner-taken' });
        }
        sql('UPDATE runners SET token = ?, principal_id = ?, last_seen = ?, offline = 0 WHERE id = ?')
          .run(token, principal.id, now(), runnerId);
      } else {
        sql('INSERT INTO runners(id, token, principal_id, created_at, last_seen, verified, offline) ' +
          'VALUES(?, ?, ?, ?, ?, 0, 0)').run(runnerId, token, principal.id, now(), now());
      }
      emit('runner.registered', principal.id, { runnerId });
      sendJson(res, 201, { runnerId, token, leaseMs: LEASE_MS, heartbeatMs: HEARTBEAT_MS });
      return;
    }
    if (method === 'POST' && pathname === '/api/exec/claim') {
      const runner = requireRunner(req);
      const body = await readJson(req);
      if (body.runnerId && body.runnerId !== runner.id) throw httpError('runner kimliği uyuşmuyor', 403, { reason: 'runner-mismatch' });
      touchRunner(runner.id);
      expireLeases();
      const candidate = sql(
        "SELECT c.* FROM candidates c JOIN tasks t ON t.id = c.task_id " +
        "WHERE c.status = 'submitted' AND t.status = 'open' AND t.type = 'deterministic' " +
        "AND NOT EXISTS (SELECT 1 FROM execs e WHERE e.target_type = 'candidate' AND e.target_id = c.id AND e.state = 'running') " +
        'ORDER BY c.created_at, c.id LIMIT 1',
      ).get();
      if (!candidate) {
        sendEmpty(res, 204);
        return;
      }
      const room = getRoom();
      if (!room) throw httpError('oda yok', 409, { reason: 'no-room' });
      const task = taskById(candidate.task_id);
      const ts = now();
      const fenceRow = sql('UPDATE candidates SET fence_seq = fence_seq + 1, updated_at = ? WHERE id = ? RETURNING fence_seq')
        .get(ts, candidate.id);
      const fence = Number(fenceRow.fence_seq);
      const execId = newId('exec');
      sql('INSERT INTO execs(id, target_type, target_id, fence, runner_id, state, lease_expires_at, deadline_at, created_at, updated_at) ' +
        "VALUES(?, 'candidate', ?, ?, ?, 'running', ?, ?, ?, ?)")
        .run(execId, candidate.id, fence, runner.id, ts + LEASE_MS, ts + MAX_EXEC_MS, ts, ts);
      emit('exec.leased', runner.id, {
        execId,
        taskId: task.id,
        candidateId: candidate.id,
        fence,
        runnerId: runner.id,
      });
      sendJson(res, 200, {
        exec: { id: execId, fence, leaseExpiresAt: ts + LEASE_MS, deadlineAt: ts + MAX_EXEC_MS },
        candidate: {
          id: candidate.id,
          baseSha: candidate.base_sha,
          files: parseJson(candidate.files_json, {}),
        },
        task: { id: task.id, title: task.title, type: task.type, testCmd: testCmdOf(task) },
        repo: { bare: room.repo_bare, work: room.repo_work },
        leaseMs: LEASE_MS,
        heartbeatMs: HEARTBEAT_MS,
      });
      return;
    }
    if (method === 'POST' && pathname === '/api/exec/heartbeat') {
      const runner = requireRunner(req);
      const body = await readJson(req);
      const exec = sql('SELECT * FROM execs WHERE id = ?').get(String(body.execId || ''));
      if (!exec) throw httpError('exec yok', 404, { reason: 'exec-not-found' });
      if (exec.runner_id !== runner.id) throw httpError('exec sahibi değilsiniz', 403, { reason: 'not-owner' });
      const fence = Number(body.fence);
      if (exec.fence !== fence || exec.state !== 'running') {
        sendJson(res, 409, { error: 'lease kaybedildi', reason: 'stale-fence' });
        return;
      }
      if (exec.lease_expires_at <= now()) {
        expireExec(exec);
        sendJson(res, 409, { error: 'lease süresi doldu', reason: 'lease-expired' });
        return;
      }
      const ts = now();
      if (exec.deadline_at && ts > exec.deadline_at) {
        sql("UPDATE execs SET state = 'expired', cancelled_at = ?, updated_at = ? WHERE id = ?").run(ts, ts, exec.id);
        const cand = candidateById(exec.target_id);
        if (cand && cand.status === 'submitted') rejectCandidate(cand, 'deadline');
        sendJson(res, 409, { error: 'exec deadline aşıldı', reason: 'deadline' });
        return;
      }
      const progress = body.progress && typeof body.progress === 'object'
        ? JSON.stringify(body.progress).slice(0, 600)
        : exec.progress_json;
      sql('UPDATE execs SET lease_expires_at = ?, updated_at = ?, progress_json = ? WHERE id = ?')
        .run(ts + LEASE_MS, ts, progress, exec.id);
      touchRunner(runner.id);
      sendJson(res, 200, { ok: true, leaseExpiresAt: ts + LEASE_MS, deadlineAt: exec.deadline_at || null });
      return;
    }
    if (method === 'POST' && pathname === '/api/exec/submit') {
      const runner = requireRunner(req);
      const body = await readJson(req);
      const exec = sql('SELECT * FROM execs WHERE id = ?').get(String(body.execId || ''));
      if (!exec) throw httpError('exec yok', 404, { reason: 'exec-not-found' });
      if (exec.runner_id !== runner.id) throw httpError('exec sahibi değilsiniz', 403, { reason: 'not-owner' });
      const fence = Number(body.fence);
      if (exec.fence !== fence || exec.state !== 'running') {
        sendJson(res, 409, { error: 'eski fence reddedildi', reason: 'stale-fence' });
        return;
      }
      if (exec.lease_expires_at <= now()) {
        expireExec(exec);
        sendJson(res, 409, { error: 'lease süresi doldu', reason: 'lease-expired' });
        return;
      }
      if (exec.deadline_at && now() > exec.deadline_at) {
        expireExec(exec);
        const late = candidateById(exec.target_id);
        if (late && late.status === 'submitted') rejectCandidate(late, 'deadline');
        sendJson(res, 409, { error: 'exec deadline aşıldı', reason: 'deadline' });
        return;
      }
      const result = normalizeResult(body.result);
      const ts = now();
      sql("UPDATE execs SET state = 'done', result_json = ?, updated_at = ? WHERE id = ?")
        .run(JSON.stringify(result), ts, exec.id);
      sql('UPDATE runners SET verified = verified + 1, last_seen = ? WHERE id = ?').run(ts, runner.id);
      emit('exec.submitted', runner.id, {
        execId: exec.id,
        fence,
        candidateId: exec.target_id,
        passed: result.passed,
      });
      const candidate = candidateById(exec.target_id);
      if (!candidate) throw httpError('aday yok', 404, { reason: 'candidate-not-found' });
      const task = taskById(candidate.task_id);
      if (task && task.deadline_at && now() >= task.deadline_at) {
        sql("UPDATE execs SET state = 'cancelled', cancelled_at = ?, updated_at = ? WHERE id = ?").run(now(), now(), exec.id);
        rejectCandidate(candidate, 'deadline');
        sendJson(res, 409, { error: 'görev deadline aşıldı', reason: 'deadline' });
        return;
      }
      if (!task || task.status !== 'open' || candidate.status !== 'submitted') {
        rejectCandidate(candidate, 'already_decided');
        sendJson(res, 409, { error: 'aday zaten kapandı', reason: 'already_decided' });
        return;
      }
      if (!result.passed) {
        rejectCandidate(candidate, 'precheck-failed');
        sendJson(res, 200, { accepted: true, merged: false, candidate: 'rejected' });
        return;
      }
      const merged = await mergeVerified(task, candidate, runner.id);
      if (!merged.ok) {
        if (merged.status === 409) {
          sendJson(res, 409, { error: 'aday zaten karara bağlandı', reason: merged.reason });
          return;
        }
        if (merged.reason === 'sandbox-untrusted') {
          sendJson(res, 409, { error: 'sandbox backend doğrulanmadı', reason: merged.reason, gate: merged.gate });
          return;
        }
        sendJson(res, 200, { accepted: true, merged: false, reason: merged.reason, gate: merged.gate });
        return;
      }
      sendJson(res, 200, { accepted: true, merged: true, sha: merged.sha, gate: merged.gate });
      return;
    }
    if (method === 'POST' && pathname === '/api/reviews') {
      const principal = requirePrincipal(req, ['owner', 'maintainer', 'reviewer', 'contributor']);
      const body = await readJson(req);
      const candidate = candidateById(String(body.candidateId || ''));
      if (!candidate) throw httpError('aday yok', 404, { reason: 'candidate-not-found' });
      const task = taskById(candidate.task_id);
      if (!task || task.type !== 'judgment') throw httpError('bu görev muglak değil', 409, { reason: 'task-type' });
      if (candidate.status !== 'submitted') throw httpError('aday açık değil', 409, { reason: 'candidate-closed' });
      if (candidate.principal_id === principal.id || sameHuman(principal, candidate.principal_id)) {
        throw httpError('üretici (aynı human_id) kendi adayını inceleyemez', 403, { reason: 'self-review' });
      }
      const scores = body.scores;
      if (!scores || typeof scores !== 'object' || Array.isArray(scores)) {
        throw httpError('scores nesne olmalı', 400, { reason: 'scores-invalid' });
      }
      const keys = Object.keys(scores);
      if (keys.length !== RUBRIC.length || !RUBRIC.every((item) => keys.includes(item.key))) {
        throw httpError('rubrik tam doldurulmalı', 400, { reason: 'scores-invalid' });
      }
      const clean = {};
      for (const item of RUBRIC) {
        const value = scores[item.key];
        if (!Number.isInteger(value) || value < 1 || value > 5) {
          throw httpError('puanlar 1-5 tamsayı olmalı: ' + item.key, 400, { reason: 'scores-range' });
        }
        clean[item.key] = value;
      }
      const comment = String(body.comment || '').slice(0, 1000);
      const average = RUBRIC.reduce((sum, item) => sum + clean[item.key], 0) / RUBRIC.length;
      const id = newId('rev');
      const judgeFamily = principal.model_family || 'legacy';
      const judgeHuman = principal.human_id || principal.id;
      try {
        sql('INSERT INTO reviews(id, candidate_id, task_id, reviewer_id, judge_principal_id, ' +
          'judge_model_family, judge_human_id, scores_json, comment, average, created_at) ' +
          'VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(id, candidate.id, task.id, principal.id, principal.id, judgeFamily, judgeHuman,
            JSON.stringify(clean), comment, average, now());
      } catch {
        throw httpError('bu görev için aynı aile/principal zaten oy verdi', 409, { reason: 'review-duplicate' });
      }
      emit('review.submitted', principal.id, {
        reviewId: id,
        candidateId: candidate.id,
        taskId: task.id,
        reviewer: principal.name,
        modelFamily: judgeFamily,
        humanId: judgeHuman,
        average: Math.round(average * 100) / 100,
      });
      sendJson(res, 201, { review: reviewDto(sql('SELECT * FROM reviews WHERE id = ?').get(id)), summary: reviewSummary(candidate.id) });
      return;
    }
    if (method === 'POST' && pathname === '/api/decisions') {
      const owner = requirePrincipal(req, ['owner']);
      const body = await readJson(req);
      const task = taskById(String(body.taskId || ''));
      if (!task) throw httpError('görev yok', 404, { reason: 'task-not-found' });
      if (task.status !== 'open') throw httpError('görev açık değil', 409, { reason: 'task-closed' });
      const action = String(body.action || '');
      const rationale = String(body.rationale || body.note || '').trim().slice(0, 2000);
      if (rationale.length < 3) {
        throw httpError('karar gerekçesi (rationale) gerekli', 400, { reason: 'rationale-required' });
      }
      const candidate = body.candidateId ? candidateById(String(body.candidateId)) : null;
      if (task.type === 'deterministic') {
        throw httpError('deterministik görev otomatik kapıdan geçer', 409, { reason: 'task-type' });
      }
      if (task.type === 'judgment') {
        if (!candidate || candidate.task_id !== task.id) throw httpError('aday gerekli', 400, { reason: 'candidate-required' });
        if (action === 'approve') {
          if (candidate.principal_id === owner.id || sameHuman(owner, candidate.principal_id)) {
            throw httpError('üretici kendi işini onaylayamaz', 403, { reason: 'self-approve' });
          }
          if (candidate.status !== 'submitted') throw httpError('aday açık değil', 409, { reason: 'candidate-closed' });
          const check = judgeReviews(candidate.id);
          if (check.reason) {
            throw httpError('inceleme eşiği sağlanmadı: ' + check.reason, 409, { reason: check.reason, summary: check.summary });
          }
          const merged = await mergeVerified(task, candidate, owner.id);
          if (!merged.ok) {
            if (merged.status === 409) throw httpError('aday zaten karara bağlandı', 409, { reason: merged.reason });
            throw httpError('Gate başarısız: ' + merged.reason, 409, { reason: merged.reason, gate: merged.gate });
          }
          const payload = {
            candidateId: candidate.id,
            sha: merged.sha,
            epoch: merged.epoch,
            reviewSummary: check.summary,
          };
          const record = recordDecision({
            taskId: task.id,
            candidateId: candidate.id,
            actorId: owner.id,
            action: 'approve',
            rationale,
            subjectType: 'candidate',
            subjectId: candidate.id,
            payload,
          });
          sql('UPDATE tasks SET decision_json = ? WHERE id = ?')
            .run(JSON.stringify({ action: 'approve', candidateId: candidate.id, rationale, sha: merged.sha }), task.id);
          emit('decision.recorded', owner.id, {
            decisionId: record.id,
            taskId: task.id,
            candidateId: candidate.id,
            action: 'approve',
            rationale,
          });
          sendJson(res, 200, {
            decision: decisionDto(sql('SELECT * FROM decisions WHERE id = ?').get(record.id)),
            task: taskDto(taskById(task.id)),
            merged: merged.sha,
          });
          return;
        }
        if (action === 'reject') {
          if (candidate.status !== 'submitted') throw httpError('aday açık değil', 409, { reason: 'candidate-closed' });
          rejectCandidate(candidate, 'owner-rejected', { rationale });
          const record = recordDecision({
            taskId: task.id,
            candidateId: candidate.id,
            actorId: owner.id,
            action: 'reject',
            rationale,
            subjectType: 'candidate',
            subjectId: candidate.id,
            payload: { candidateId: candidate.id },
          });
          emit('decision.recorded', owner.id, {
            decisionId: record.id,
            taskId: task.id,
            candidateId: candidate.id,
            action: 'reject',
            rationale,
          });
          sendJson(res, 200, {
            decision: decisionDto(sql('SELECT * FROM decisions WHERE id = ?').get(record.id)),
            task: taskDto(taskById(task.id)),
          });
          return;
        }
        throw httpError('geçersiz karar', 400, { reason: 'action-invalid' });
      }

      // spike: rapor + karar kaydı; merge yok, kapanış ayrı task.close ile.
      const report = candidate && candidate.task_id === task.id
        ? candidate
        : sql("SELECT * FROM candidates WHERE task_id = ? AND status = 'submitted' ORDER BY created_at LIMIT 1").get(task.id);
      if (!report) throw httpError('rapor adayı yok', 409, { reason: 'candidate-required' });
      if (action === 'decide') {
        if (report.principal_id === owner.id || sameHuman(owner, report.principal_id)) {
          throw httpError('üretici kendi raporunu karara bağlayamaz', 403, { reason: 'self-approve' });
        }
        const ts = now();
        sql("UPDATE candidates SET status = 'decided', updated_at = ? WHERE id = ?").run(ts, report.id);
        const payload = {
          candidateId: report.id,
          recommendation: String(body.recommendation || '').slice(0, 2000),
        };
        const record = recordDecision({
          taskId: task.id,
          candidateId: report.id,
          actorId: owner.id,
          action: 'decide',
          rationale,
          subjectType: 'task',
          subjectId: task.id,
          payload,
        });
        sql("UPDATE tasks SET status = 'accepted', decision_json = ? WHERE id = ?")
          .run(JSON.stringify({ action: 'decide', candidateId: report.id, rationale }), task.id);
        emit('candidate.decided', owner.id, { candidateId: report.id, taskId: task.id });
        emit('decision.recorded', owner.id, {
          decisionId: record.id,
          taskId: task.id,
          candidateId: report.id,
          action: 'decide',
          rationale,
        });
        sendJson(res, 200, {
          decision: decisionDto(sql('SELECT * FROM decisions WHERE id = ?').get(record.id)),
          task: taskDto(taskById(task.id)),
          merged: null,
          closed: false,
        });
        return;
      }
      if (action === 'reject') {
        rejectCandidate(report, 'owner-rejected', { rationale });
        const record = recordDecision({
          taskId: task.id,
          candidateId: report.id,
          actorId: owner.id,
          action: 'reject',
          rationale,
          subjectType: 'candidate',
          subjectId: report.id,
          payload: { candidateId: report.id },
        });
        emit('decision.recorded', owner.id, {
          decisionId: record.id,
          taskId: task.id,
          candidateId: report.id,
          action: 'reject',
          rationale,
        });
        sendJson(res, 200, {
          decision: decisionDto(sql('SELECT * FROM decisions WHERE id = ?').get(record.id)),
          task: taskDto(taskById(task.id)),
        });
        return;
      }
      throw httpError('geçersiz karar', 400, { reason: 'action-invalid' });
    }
    const closeMatch = /^\/api\/tasks\/([^/]+)\/close$/.exec(pathname);
    if (method === 'POST' && closeMatch) {
      const owner = requirePrincipal(req, ['owner']);
      const body = await readJson(req);
      const task = taskById(decodeURIComponent(closeMatch[1]));
      if (!task) throw httpError('görev yok', 404, { reason: 'task-not-found' });
      if (task.type !== 'spike') throw httpError('yalnız spike kapatılır', 409, { reason: 'task-type' });
      if (task.status === 'closed') {
        sendJson(res, 200, { closed: true, already: true, task: taskDto(task), merged: null });
        return;
      }
      if (task.status !== 'accepted') {
        throw httpError('görev kabul durumunda değil', 409, { reason: 'task-not-accepted' });
      }
      const decide = sql("SELECT * FROM decisions WHERE task_id = ? AND action = 'decide' " +
        'ORDER BY created_at DESC LIMIT 1').get(task.id);
      if (!decide) throw httpError('önce karar kaydı gerekli', 409, { reason: 'decision-required' });
      const rationale = String(body.rationale || decide.rationale || '').trim().slice(0, 2000);
      if (rationale.length < 3) throw httpError('kapanış gerekçesi gerekli', 400, { reason: 'rationale-required' });
      const record = recordDecision({
        taskId: task.id,
        candidateId: decide.candidate_id || null,
        actorId: owner.id,
        action: 'close',
        rationale,
        subjectType: 'task',
        subjectId: task.id,
        payload: { decisionId: decide.id },
      });
      const ts = now();
      sql("UPDATE tasks SET status = 'closed', closed_at = ?, decision_json = ? WHERE id = ?")
        .run(ts, JSON.stringify({ action: 'close', decisionId: record.id, rationale }), task.id);
      emit('task.close', owner.id, {
        taskId: task.id,
        decisionId: record.id,
        rationale,
      });
      emit('decision.recorded', owner.id, {
        decisionId: record.id,
        taskId: task.id,
        candidateId: decide.candidate_id || null,
        action: 'close',
        rationale,
      });
      sendJson(res, 200, { closed: true, task: taskDto(taskById(task.id)), merged: null });
      return;
    }
    const filesMatch = /^\/api\/candidates\/([^/]+)\/files$/.exec(pathname);
    if (method === 'GET' && filesMatch) {
      requirePrincipal(req, ['owner', 'maintainer', 'reviewer', 'contributor']);
      const candidate = candidateById(decodeURIComponent(filesMatch[1]));
      if (!candidate) throw httpError('aday yok', 404, { reason: 'candidate-not-found' });
      sendJson(res, 200, {
        candidate: candidateDto(candidate),
        files: parseJson(candidate.files_json, {}),
      });
      return;
    }
    if (method === 'GET' && pathname === '/api/repo/scene') {
      const room = getRoom();
      if (!room) throw httpError('oda yok', 404, { reason: 'no-room' });
      const scene = sceneManifest(repoOf(room));
      sendJson(res, 200, {
        mainSha: scene.mainSha,
        commitCount: scene.commitCount,
        manifest: scene.manifest,
        objectPaths: objectPaths(repoOf(room)),
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/milestones') {
      requirePrincipal(req);
      sendJson(res, 200, milestones.list());
      return;
    }
    if (method === 'POST' && pathname === '/api/milestones') {
      const principal = requirePrincipal(req, ['owner', 'maintainer']);
      const body = await readJson(req);
      sendJson(res, 201, milestones.createMilestone(principal, body));
      return;
    }
    if (method === 'POST' && pathname === '/api/milestone-proposals') {
      const principal = requirePrincipal(req, ['owner', 'maintainer']);
      const body = await readJson(req);
      sendJson(res, 201, milestones.createProposal(principal, body));
      return;
    }
    const milestoneVoteMatch = /^\/api\/milestone-proposals\/([^/]+)\/vote$/.exec(pathname);
    if (method === 'POST' && milestoneVoteMatch) {
      const principal = requirePrincipal(req, ['owner', 'maintainer', 'reviewer']);
      const body = await readJson(req);
      sendJson(res, 200, milestones.vote(principal, decodeURIComponent(milestoneVoteMatch[1]), body.vote));
      return;
    }
    const milestoneRatifyMatch = /^\/api\/milestone-proposals\/([^/]+)\/ratify$/.exec(pathname);
    if (method === 'POST' && milestoneRatifyMatch) {
      const principal = requirePrincipal(req, ['owner', 'maintainer', 'reviewer']);
      sendJson(res, 200, milestones.ratify(principal, decodeURIComponent(milestoneRatifyMatch[1])));
      return;
    }
    if (method === 'POST' && pathname === '/api/sessions') {
      const principal = requirePrincipal(req, ['owner', 'maintainer']);
      const body = await readJson(req);
      sendJson(res, 201, milestones.openSession(principal, body));
      return;
    }
    if (method === 'POST' && pathname === '/api/sessions/close') {
      const principal = requirePrincipal(req, ['owner', 'maintainer']);
      sendJson(res, 200, milestones.closeSession(principal));
      return;
    }

    sendJson(res, 404, { error: 'bilinmeyen uç nokta' });
  } catch (err) {
    if (!res.headersSent) {
      sendJson(res, err.statusCode || 500, errorPayload(err));
    } else {
      res.end();    }
  }
});

function startup() {
  const room = getRoom();
  if (room) {
    try {
      recoverRepo(repoOf(room));
    } catch (err) {
      console.error('[hub] repo kurtarma hatası: ' + err.message);
    }
  }
  refreshRepo();
  recoverLeasesOnStartup();
  recoverWedgedWinners();
  loadChain();
  milestones.sweepClosed();
  const owners = Number(sql("SELECT COUNT(*) AS n FROM principals WHERE role = 'owner'").get().n);
  if (owners === 0) {
    const code = 'inv_' + hex(8);
    sql('INSERT INTO invites(code, role, human_id, model_family, created_by, created_at) ' +
      'VALUES(?, ?, ?, ?, NULL, ?)').run(code, 'owner', 'owner-human', 'human', now());
    console.log('BOOTSTRAP_INVITE ' + code);
  }
}

startup();

const tickTimer = setInterval(() => {
  expireTasks();
  expireLeases();
  const ts = now();
  const stale = sql('SELECT * FROM runners WHERE offline = 0 AND last_seen IS NOT NULL AND last_seen < ?')
    .all(ts - OFFLINE_MS);
  for (const runner of stale) {
    sql('UPDATE runners SET offline = 1 WHERE id = ?').run(runner.id);
    emit('runner.lost', null, { runnerId: runner.id, lastSeen: runner.last_seen });
  }
}, TICK_MS);

// Ters proxy / tarayıcı proxy'si bağlantıyı yeniden kullanırken Node'un 5 sn
// keepAlive süresi dolmuş bir soketi POST'a yazdırıp 502 üretebiliyor.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
server.requestTimeout = 30 * 60 * 1000;

server.listen(PORT, () => {
  const { port } = server.address();
  console.log('[hub] Sahne Odası hazır — http://localhost:' + port);
  console.log('[hub] vitrin: ' + VITRIN_URL);
  console.log('HUB_READY ' + port);
});

function shutdown(signal) {
  console.log('[hub] ' + signal + ' — kapanıyor');
  clearInterval(tickTimer);
  for (const res of clients) {
    try {
      res.end();
    } catch {}
  }
  clients.clear();
  server.close(() => {
    try {
      db.close();
    } catch {}
    process.exit(0);
  });
  setTimeout(() => {
    try {
      db.close();
    } catch {}
    process.exit(0);
  }, 1000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
