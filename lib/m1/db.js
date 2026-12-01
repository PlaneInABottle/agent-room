// SQLite şeması (node:sqlite). Tek süreç, tek yazar; yazmalar senkron.
// events ve decisions append-only (trigger); events hash zinciri taşır.

import { DatabaseSync } from 'node:sqlite';
import { eventHash } from './events-chain.js';

const SCHEMA = "PRAGMA journal_mode = WAL;\nPRAGMA synchronous = NORMAL;\nCREATE TABLE IF NOT EXISTS principals (\n  id TEXT PRIMARY KEY,\n  name TEXT NOT NULL UNIQUE,\n  role TEXT NOT NULL,\n  token TEXT NOT NULL UNIQUE,\n  human_id TEXT,\n  model_family TEXT,\n  created_at INTEGER NOT NULL\n);\nCREATE TABLE IF NOT EXISTS invites (\n  code TEXT PRIMARY KEY,\n  role TEXT NOT NULL,\n  human_id TEXT,\n  model_family TEXT,\n  created_by TEXT,\n  created_at INTEGER NOT NULL,\n  used_by TEXT,\n  used_at INTEGER\n);\nCREATE TABLE IF NOT EXISTS rooms (\n  id TEXT PRIMARY KEY,\n  name TEXT NOT NULL,\n  owner_id TEXT NOT NULL,\n  repo_bare TEXT NOT NULL,\n  repo_work TEXT NOT NULL,\n  created_at INTEGER NOT NULL\n);\nCREATE TABLE IF NOT EXISTS tasks (\n  id TEXT PRIMARY KEY,\n  room_id TEXT NOT NULL,\n  type TEXT NOT NULL,\n  title TEXT NOT NULL,\n  status TEXT NOT NULL,\n  spec_json TEXT NOT NULL,\n  rubric_json TEXT,\n  created_by TEXT,\n  created_at INTEGER NOT NULL,\n  closed_at INTEGER,\n  exec_seq INTEGER NOT NULL DEFAULT 0,\n  winner_candidate_id TEXT,\n  winner_epoch INTEGER NOT NULL DEFAULT 0,\n  merged_sha TEXT,\n  decision_json TEXT\n);\nCREATE TABLE IF NOT EXISTS brain_claims (\n  id TEXT PRIMARY KEY,\n  task_id TEXT NOT NULL,\n  principal_id TEXT NOT NULL,\n  created_at INTEGER NOT NULL\n);\nCREATE TABLE IF NOT EXISTS candidates (\n  id TEXT PRIMARY KEY,\n  task_id TEXT NOT NULL,\n  principal_id TEXT NOT NULL,\n  brain TEXT,\n  base_sha TEXT NOT NULL,\n  files_json TEXT NOT NULL,\n  fence_seq INTEGER NOT NULL DEFAULT 0,\n  status TEXT NOT NULL,\n  verdict_json TEXT,\n  created_at INTEGER NOT NULL,\n  updated_at INTEGER NOT NULL\n);\nCREATE INDEX IF NOT EXISTS candidates_task ON candidates(task_id);\nCREATE TABLE IF NOT EXISTS execs (\n  id TEXT PRIMARY KEY,\n  target_type TEXT NOT NULL,\n  target_id TEXT NOT NULL,\n  fence INTEGER NOT NULL,\n  runner_id TEXT NOT NULL,\n  state TEXT NOT NULL,\n  lease_expires_at INTEGER NOT NULL,\n  created_at INTEGER NOT NULL,\n  updated_at INTEGER NOT NULL,\n  result_json TEXT,\n  UNIQUE(target_type, target_id, fence)\n);\nCREATE INDEX IF NOT EXISTS execs_target ON execs(target_type, target_id);\nCREATE TABLE IF NOT EXISTS reviews (\n  id TEXT PRIMARY KEY,\n  candidate_id TEXT NOT NULL,\n  task_id TEXT NOT NULL,\n  reviewer_id TEXT NOT NULL,\n  judge_principal_id TEXT,\n  judge_model_family TEXT,\n  judge_human_id TEXT,\n  scores_json TEXT NOT NULL,\n  comment TEXT,\n  average REAL NOT NULL,\n  created_at INTEGER NOT NULL\n);\nCREATE TABLE IF NOT EXISTS decisions (\n  id TEXT PRIMARY KEY,\n  task_id TEXT NOT NULL,\n  candidate_id TEXT,\n  actor_id TEXT NOT NULL,\n  action TEXT NOT NULL,\n  note TEXT,\n  rationale TEXT,\n  subject_type TEXT,\n  subject_id TEXT,\n  payload_json TEXT,\n  created_at INTEGER NOT NULL\n);\nCREATE TABLE IF NOT EXISTS events (\n  id INTEGER PRIMARY KEY AUTOINCREMENT,\n  room_id TEXT,\n  type TEXT NOT NULL,\n  actor TEXT,\n  ts INTEGER NOT NULL,\n  data_json TEXT NOT NULL,\n  hash TEXT,\n  prev_hash TEXT\n);\nCREATE TABLE IF NOT EXISTS runners (\n  id TEXT PRIMARY KEY,\n  token TEXT NOT NULL UNIQUE,\n  principal_id TEXT,\n  created_at INTEGER NOT NULL,\n  last_seen INTEGER,\n  verified INTEGER NOT NULL DEFAULT 0,\n  offline INTEGER NOT NULL DEFAULT 0\n);\nCREATE TABLE IF NOT EXISTS meta (\n  key TEXT PRIMARY KEY,\n  value TEXT NOT NULL\n);";

// M1.5 milestone yönetişimi: kimlik + sürüm + oturum + öneri/oy tabloları.
// Additive: mevcut M1 veritabanına CREATE TABLE IF NOT EXISTS ile eklenir.
const M15_SCHEMA = `
CREATE TABLE IF NOT EXISTS members (
  room_id TEXT NOT NULL,
  principal_id TEXT NOT NULL,
  role TEXT NOT NULL,
  human_id TEXT NOT NULL,
  PRIMARY KEY (room_id, principal_id)
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  opened_at INTEGER NOT NULL,
  planned_end_at INTEGER NOT NULL,
  closed_at INTEGER,
  UNIQUE(room_id, seq)
);
CREATE TABLE IF NOT EXISTS milestones (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  state TEXT NOT NULL,
  current_version_id TEXT,
  superseded_by TEXT,
  archived_at INTEGER,
  UNIQUE(room_id, slug)
);
CREATE TABLE IF NOT EXISTS milestone_versions (
  id TEXT PRIMARY KEY,
  milestone_id TEXT NOT NULL,
  version_no INTEGER NOT NULL,
  contract_json TEXT NOT NULL,
  contract_hash TEXT NOT NULL,
  constitution_version INTEGER NOT NULL DEFAULT 1,
  gate_policy TEXT NOT NULL,
  state TEXT NOT NULL,
  ratified_at INTEGER,
  UNIQUE(milestone_id, version_no)
);
CREATE INDEX IF NOT EXISTS milestone_versions_milestone ON milestone_versions(milestone_id);
CREATE TABLE IF NOT EXISTS milestone_proposals (
  id TEXT PRIMARY KEY,
  milestone_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  base_version_id TEXT,
  contract_json TEXT NOT NULL,
  transition_json TEXT,
  reversal_json TEXT,
  cost_json TEXT,
  state TEXT NOT NULL,
  closes_at INTEGER,
  lock_at INTEGER,
  session_id TEXT,
  carry_count INTEGER NOT NULL DEFAULT 0,
  author_principal_id TEXT NOT NULL,
  author_human_id TEXT NOT NULL,
  electorate_json TEXT,
  required_snapshot INTEGER,
  gate_policy_json TEXT,
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS milestone_proposals_milestone ON milestone_proposals(milestone_id, state);
CREATE TABLE IF NOT EXISTS milestone_votes (
  id TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL,
  human_id TEXT NOT NULL,
  principal_id TEXT NOT NULL,
  vote TEXT NOT NULL,
  at INTEGER NOT NULL,
  UNIQUE(proposal_id, human_id)
);
CREATE INDEX IF NOT EXISTS milestone_votes_proposal ON milestone_votes(proposal_id);
`;

const M15_TRIGGERS = [
  "CREATE TRIGGER IF NOT EXISTS milestone_versions_no_delete BEFORE DELETE ON milestone_versions BEGIN SELECT RAISE(ABORT, 'milestone_versions append-only'); END;",
  // Sürüm içeriği değişmez: yalnız proposed -> ratified geçişi (ratified_at yazımı) serbesttir.
  "CREATE TRIGGER IF NOT EXISTS milestone_versions_immutable BEFORE UPDATE ON milestone_versions WHEN OLD.state <> 'proposed' OR NEW.state <> 'ratified' OR OLD.ratified_at IS NOT NULL OR NEW.contract_json IS NOT OLD.contract_json OR NEW.contract_hash IS NOT OLD.contract_hash OR NEW.version_no IS NOT OLD.version_no OR NEW.milestone_id IS NOT OLD.milestone_id OR NEW.gate_policy IS NOT OLD.gate_policy OR NEW.constitution_version IS NOT OLD.constitution_version BEGIN SELECT RAISE(ABORT, 'milestone_versions immutable'); END;",
  "CREATE TRIGGER IF NOT EXISTS milestone_votes_no_update BEFORE UPDATE ON milestone_votes BEGIN SELECT RAISE(ABORT, 'milestone_votes append-only'); END;",
  "CREATE TRIGGER IF NOT EXISTS milestone_votes_no_delete BEFORE DELETE ON milestone_votes BEGIN SELECT RAISE(ABORT, 'milestone_votes append-only'); END;",
];

function columns(db, table) {
  return db.prepare('PRAGMA table_info(' + table + ')').all().map((row) => row.name);
}

function addColumn(db, table, name, type) {
  if (!columns(db, table).includes(name)) {
    db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + name + ' ' + type);
  }
}

function backfill(db) {
  db.exec("UPDATE principals SET human_id = id WHERE human_id IS NULL");
  db.exec("UPDATE principals SET model_family = 'legacy' WHERE model_family IS NULL");
  db.exec("UPDATE invites SET human_id = 'human_' || code WHERE human_id IS NULL");
  db.exec("UPDATE invites SET model_family = 'human' WHERE model_family IS NULL");
  db.exec("UPDATE reviews SET judge_principal_id = reviewer_id WHERE judge_principal_id IS NULL");
  db.exec("UPDATE reviews SET judge_model_family = COALESCE((SELECT model_family FROM principals p WHERE p.id = reviews.judge_principal_id), 'legacy') WHERE judge_model_family IS NULL");
  db.exec("UPDATE reviews SET judge_human_id = COALESCE((SELECT human_id FROM principals p WHERE p.id = reviews.judge_principal_id), reviews.judge_principal_id) WHERE judge_human_id IS NULL");
  db.exec("UPDATE reviews SET state = 'valid' WHERE state IS NULL");
  db.exec("UPDATE decisions SET rationale = COALESCE(NULLIF(note, ''), 'geçmiş karar') WHERE rationale IS NULL");
  db.exec("UPDATE decisions SET subject_type = CASE WHEN candidate_id IS NOT NULL THEN 'candidate' ELSE 'task' END WHERE subject_type IS NULL");
  db.exec("UPDATE decisions SET subject_id = COALESCE(candidate_id, task_id) WHERE subject_id IS NULL");
  db.exec("UPDATE tasks SET test_cmd = 'node --test' WHERE test_cmd IS NULL");
  db.exec(`UPDATE tasks SET writes_json = '["objects/", "reports/"]' WHERE writes_json IS NULL`);
  db.exec("UPDATE tasks SET generation = 0 WHERE generation IS NULL");
  db.exec("UPDATE candidates SET generation = 0 WHERE generation IS NULL");

  const rows = db.prepare('SELECT * FROM events ORDER BY id').all();
  if (rows.length && rows.some((row) => !row.hash)) {
    const tails = new Map();
    for (const row of rows) {
      const key = row.room_id === null || row.room_id === undefined ? '__none__' : row.room_id;
      const prevHash = tails.get(key) || null;
      let data = {};
      try {
        data = JSON.parse(row.data_json);
      } catch {
        data = {};
      }
      const hash = eventHash({
        seq: row.id,
        roomId: row.room_id === undefined ? null : row.room_id,
        type: row.type,
        actor: row.actor,
        ts: row.ts,
        data,
        prevHash,
      });
      db.prepare('UPDATE events SET hash = ?, prev_hash = ? WHERE id = ?').run(hash, prevHash, row.id);
      tails.set(key, hash);
    }
  }
}

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  db.exec(M15_SCHEMA);

  addColumn(db, 'principals', 'human_id', 'TEXT');
  addColumn(db, 'principals', 'model_family', 'TEXT');
  addColumn(db, 'invites', 'human_id', 'TEXT');
  addColumn(db, 'invites', 'model_family', 'TEXT');
  addColumn(db, 'reviews', 'judge_principal_id', 'TEXT');
  addColumn(db, 'reviews', 'judge_model_family', 'TEXT');
  addColumn(db, 'reviews', 'judge_human_id', 'TEXT');
  addColumn(db, 'reviews', 'state', 'TEXT');
  addColumn(db, 'decisions', 'rationale', 'TEXT');
  addColumn(db, 'decisions', 'subject_type', 'TEXT');
  addColumn(db, 'decisions', 'subject_id', 'TEXT');
  addColumn(db, 'events', 'room_id', 'TEXT');
  addColumn(db, 'events', 'hash', 'TEXT');
  addColumn(db, 'events', 'prev_hash', 'TEXT');
  // v7: generic repo + product mechanics
  addColumn(db, 'tasks', 'test_cmd', 'TEXT');
  addColumn(db, 'tasks', 'writes_json', 'TEXT');
  addColumn(db, 'tasks', 'deadline_at', 'INTEGER');
  addColumn(db, 'tasks', 'cancelled_at', 'INTEGER');
  addColumn(db, 'tasks', 'generation', 'INTEGER');
  addColumn(db, 'execs', 'deadline_at', 'INTEGER');
  addColumn(db, 'execs', 'progress_json', 'TEXT');
  addColumn(db, 'execs', 'cancelled_at', 'INTEGER');
  addColumn(db, 'decisions', 'supersedes', 'TEXT');
  addColumn(db, 'decisions', 'reversal_json', 'TEXT');
  addColumn(db, 'candidates', 'generation', 'INTEGER');
  addColumn(db, 'candidates', 'patch_sha', 'TEXT');
  db.exec(`CREATE TABLE IF NOT EXISTS builds (
    id TEXT PRIMARY KEY,
    candidate_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    generation INTEGER NOT NULL DEFAULT 0,
    base_sha TEXT NOT NULL,
    tree_sha TEXT,
    test_cmd TEXT NOT NULL,
    exit_code INTEGER,
    log_digest TEXT,
    duration_ms INTEGER,
    host TEXT,
    patch_sha TEXT,
    state TEXT NOT NULL,
    at INTEGER NOT NULL
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS builds_candidate ON builds(candidate_id)');
  addColumn(db, 'builds', 'patch_sha', 'TEXT');

  backfill(db);

  try {
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS reviews_vote_unique ON reviews(task_id, judge_model_family, judge_principal_id)');
  } catch (err) {
    console.error('[db] reviews unique index kurulamadı: ' + err.message);
  }

  db.exec([
    "CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'events append-only'); END;",
    "CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'events append-only'); END;",
    "CREATE TRIGGER IF NOT EXISTS decisions_no_update BEFORE UPDATE ON decisions BEGIN SELECT RAISE(ABORT, 'decisions append-only'); END;",
    "CREATE TRIGGER IF NOT EXISTS decisions_no_delete BEFORE DELETE ON decisions BEGIN SELECT RAISE(ABORT, 'decisions append-only'); END;",
    "CREATE TRIGGER IF NOT EXISTS decisions_rationale_required BEFORE INSERT ON decisions WHEN NEW.rationale IS NULL OR length(trim(NEW.rationale)) < 3 BEGIN SELECT RAISE(ABORT, 'decisions rationale required'); END;",
    "CREATE TRIGGER IF NOT EXISTS decisions_subject_required BEFORE INSERT ON decisions WHEN NEW.subject_type IS NULL OR NEW.subject_type NOT IN ('candidate', 'task') OR NEW.subject_id IS NULL BEGIN SELECT RAISE(ABORT, 'decisions subject required'); END;",
  ].join('\n'));

  db.exec(M15_TRIGGERS.join('\n'));

  return db;
}
