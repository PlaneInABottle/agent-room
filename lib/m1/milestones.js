// M1.5 milestone yönetişimi (§13.3): öneri → oy → ratify → supersede.
// milestones = kimlik, milestone_versions = değişmez içerik.
// Quorum: required = min(active, max(k_min, ceil(2*active/3))), k_min = 2.
// active = son 30 günde kabul edilmiş katkısı olan owner/maintainer/reviewer.
// Gün-1 bootstrap (Y-18): hiç ratify edilmiş sürüm yokken tüm davetli yetkili roller.

import crypto from 'node:crypto';
import { canonicalize } from './events-chain.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const LOCK_MS = 5 * 60 * 1000;
const DEFAULT_SESSION_MS = 90 * 60 * 1000;
const K_MIN = 2;
const ELECTORAL_ROLES = ['owner', 'maintainer', 'reviewer'];
const ROLE_RANK = { owner: 0, maintainer: 1, reviewer: 2 };
const VOTES = ['yes', 'no', 'abstain'];

export function contractHash(contract) {
  return crypto.createHash('sha256').update(canonicalize(contract)).digest('hex');
}

export function requiredVotes(active) {
  if (active < 2) return null;
  return Math.min(active, Math.max(K_MIN, Math.ceil((2 * active) / 3)));
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyObject(value) {
  return isPlainObject(value) && Object.keys(value).length > 0;
}

function gatePolicyFailed(policy) {
  if (!isPlainObject(policy)) return false;
  return policy.status === 'failed' || policy.gate === 'failed' || policy.failed === true
    || policy.passed === false || policy.result === 'failed';
}

export function createMilestones(ctx) {
  const { db, now, newId, emit, getRoom, httpError, parseJson } = ctx;
  const sessionMs = Number(ctx.sessionMs) || DEFAULT_SESSION_MS;
  const sql = (text) => db.prepare(text);

  // --- üyelik / seçmen ---------------------------------------------------

  function syncMembers(room) {
    sql('INSERT OR REPLACE INTO members(room_id, principal_id, role, human_id) ' +
      'SELECT ?, id, role, COALESCE(human_id, id) FROM principals').run(room.id);
  }

  function hasRatified(roomId) {
    const n = Number(sql(
      "SELECT COUNT(*) AS n FROM milestone_versions v JOIN milestones m ON m.id = v.milestone_id " +
      "WHERE m.room_id = ? AND v.state = 'ratified'",
    ).get(roomId).n);
    return n > 0;
  }

  // Kabul edilmiş katkı = merge edilmiş aday VEYA geçerli inceleme — son 30 gün.
  // v6 yalnız üretimi sayıyordu; sadece inceleme yapan reviewer hiç "aktif" olmuyordu (Y-35b).
  function acceptedHumans(roomId) {
    const since = now() - 30 * DAY_MS;
    const producers = sql(
      'SELECT DISTINCT p.human_id AS human_id FROM candidates c ' +
      'JOIN principals p ON p.id = c.principal_id ' +
      "WHERE p.role IN ('owner', 'maintainer', 'reviewer') AND c.status = 'merged' AND c.updated_at >= ?",
    ).all(since).map((row) => row.human_id);
    const reviewers = sql(
      'SELECT DISTINCT COALESCE(r.judge_human_id, p.human_id) AS human_id FROM reviews r ' +
      'JOIN principals p ON p.id = r.judge_principal_id ' +
      "WHERE p.role IN ('owner', 'maintainer', 'reviewer') AND COALESCE(r.state, 'valid') = 'valid' " +
      'AND r.created_at >= ?',
    ).all(since).map((row) => row.human_id);
    return new Set([...producers, ...reviewers].filter(Boolean));
  }

  function electorate(room) {
    syncMembers(room);
    const bootstrap = !hasRatified(room.id);
    const rows = sql(
      "SELECT principal_id, role, human_id FROM members WHERE room_id = ? AND role IN ('owner', 'maintainer', 'reviewer')",
    ).all(room.id);
    const accepted = bootstrap ? null : acceptedHumans(room.id);
    const byHuman = new Map();
    for (const row of rows) {
      if (accepted && !accepted.has(row.human_id)) continue;
      const existing = byHuman.get(row.human_id);
      if (!existing || ROLE_RANK[row.role] < ROLE_RANK[existing.role]) byHuman.set(row.human_id, row);
    }
    const voters = [...byHuman.values()]
      .sort((a, b) => a.human_id.localeCompare(b.human_id))
      .map((row) => ({ humanId: row.human_id, principalId: row.principal_id, role: row.role }));
    return { bootstrap, voters, active: voters.length, required: requiredVotes(voters.length) };
  }

  // --- oturum ------------------------------------------------------------

  function currentSession(room) {
    return sql('SELECT * FROM sessions WHERE room_id = ? AND closed_at IS NULL ORDER BY seq DESC LIMIT 1')
      .get(room.id) || null;
  }

  function sessionDto(row) {
    if (!row) return null;
    return {
      id: row.id,
      seq: row.seq,
      openedAt: row.opened_at,
      plannedEndAt: row.planned_end_at,
      closedAt: row.closed_at,
      lockAt: row.planned_end_at - LOCK_MS,
    };
  }

  function ensureSession(room) {
    const open = currentSession(room);
    if (open) return open;
    const seq = Number(sql('SELECT COALESCE(MAX(seq), 0) AS n FROM sessions WHERE room_id = ?').get(room.id).n) + 1;
    const id = newId('sess');
    const ts = now();
    const plannedEndAt = ts + sessionMs;
    sql('INSERT INTO sessions(id, room_id, seq, opened_at, planned_end_at, closed_at) VALUES(?, ?, ?, ?, ?, NULL)')
      .run(id, room.id, seq, ts, plannedEndAt);
    emit('session.opened', null, { sessionId: id, seq, plannedEndAt });
    return sql('SELECT * FROM sessions WHERE id = ?').get(id);
  }

  // Oturum kapanınca 7. sweeper: quorum dolduysa ratify, dolmadıysa taşı/düşür.
  function sweep(room, session) {
    const carried = [];
    const dropped = [];
    const ratified = [];
    const open = sql(
      'SELECT * FROM milestone_proposals WHERE session_id = ? AND state = ? ORDER BY created_at, id',
    ).all(session.id, 'open');
    for (const proposal of open) {
      // Yönetilemez oda (active < 2): öneri sessizce düşmez, blocked_approval'da bekler.
      if ((parseJson(proposal.electorate_json, []) || []).length < 2) {
        if (proposal.state !== 'blocked_approval') {
          sql("UPDATE milestone_proposals SET state = 'blocked_approval' WHERE id = ?").run(proposal.id);
        }
        continue;
      }
      // Quorum zaten dolduysa düşürmek yanlıştı: oylar karardır, ratify et.
      const counts = voteCounts(proposal);
      const required = Number(proposal.required_snapshot);
      const otherYes = counts.yesHumans.some((humanId) => humanId !== proposal.author_human_id);
      if (Number.isFinite(required) && required > 0 && counts.yes >= required && otherYes) {
        try {
          const result = ratify({ id: 'system:sweeper', human_id: null, role: 'owner' }, proposal.id);
          if (result.ratified) {
            ratified.push(proposal.id);
            continue;
          }
        } catch {
          // ratify edilemiyorsa normal taşıma/düşürme yoluna düş.
        }
      }
      if (Number(proposal.carry_count) === 0) {
        sql("UPDATE milestone_proposals SET state = 'carried', carry_count = 1 WHERE id = ?").run(proposal.id);
        carried.push(proposal.id);
        emit('milestone.carried', null, {
          proposalId: proposal.id,
          milestoneId: proposal.milestone_id,
          sessionId: session.id,
        });
      } else {
        sql("UPDATE milestone_proposals SET state = 'dropped', decided_at = ? WHERE id = ?").run(now(), proposal.id);
        dropped.push(proposal.id);
        emit('milestone.dropped', null, {
          proposalId: proposal.id,
          milestoneId: proposal.milestone_id,
          sessionId: session.id,
        });
      }
    }
    return { carried, dropped, ratified };
  }

  function openSession(principal, body = {}) {
    const room = getRoom();
    if (!room) throw httpError('önce oda açılmalı', 409, { reason: 'no-room' });
    if (currentSession(room)) throw httpError('açık oturum var', 409, { reason: 'session-open' });
    const ts = now();
    const planned = Number(body.planned_end_at);
    const plannedEndAt = Number.isFinite(planned) && planned > ts ? planned : ts + sessionMs;
    const seq = Number(sql('SELECT COALESCE(MAX(seq), 0) AS n FROM sessions WHERE room_id = ?').get(room.id).n) + 1;
    const id = newId('sess');
    sql('INSERT INTO sessions(id, room_id, seq, opened_at, planned_end_at, closed_at) VALUES(?, ?, ?, ?, ?, NULL)')
      .run(id, room.id, seq, ts, plannedEndAt);
    const reopened = [];
    const carried = sql(
      "SELECT p.id FROM milestone_proposals p JOIN milestones m ON m.id = p.milestone_id " +
      "WHERE m.room_id = ? AND p.state = 'carried' ORDER BY p.created_at, p.id",
    ).all(room.id);
    for (const proposal of carried) {
      sql("UPDATE milestone_proposals SET state = 'open', closes_at = ?, lock_at = ?, session_id = ? WHERE id = ?")
        .run(plannedEndAt, plannedEndAt - LOCK_MS, id, proposal.id);
      reopened.push(proposal.id);
      emit('milestone.reopened', principal.id, { proposalId: proposal.id, sessionId: id, plannedEndAt });
    }
    emit('session.opened', principal.id, { sessionId: id, seq, plannedEndAt });
    return { session: sessionDto(sql('SELECT * FROM sessions WHERE id = ?').get(id)), reopened };
  }

  function closeSession(principal) {
    const room = getRoom();
    if (!room) throw httpError('önce oda açılmalı', 409, { reason: 'no-room' });
    const session = currentSession(room);
    if (!session) throw httpError('açık oturum yok', 409, { reason: 'no-open-session' });
    const ts = now();
    sql('UPDATE sessions SET closed_at = ? WHERE id = ?').run(ts, session.id);
    const swept = sweep(room, session);
    emit('session.closed', principal.id, {
      sessionId: session.id,
      seq: session.seq,
      carried: swept.carried,
      dropped: swept.dropped,
      ratified: swept.ratified,
    });
    return {
      session: sessionDto(sql('SELECT * FROM sessions WHERE id = ?').get(session.id)),
      ...swept,
    };
  }

  function sweepClosed() {
    const rooms = sql('SELECT * FROM rooms').all();
    let carried = 0;
    let dropped = 0;
    let ratified = 0;
    for (const room of rooms) {
      const sessions = sql('SELECT * FROM sessions WHERE room_id = ? AND closed_at IS NOT NULL').all(room.id);
      for (const session of sessions) {
        const pending = Number(sql(
          "SELECT COUNT(*) AS n FROM milestone_proposals WHERE session_id = ? AND state = 'open'",
        ).get(session.id).n);
        if (!pending) continue;
        const swept = sweep(room, session);
        carried += swept.carried.length;
        dropped += swept.dropped.length;
        ratified += swept.ratified.length;
      }
    }
    return { carried, dropped, ratified };
  }

  // --- DTO ---------------------------------------------------------------

  function versionDto(row) {
    if (!row) return null;
    return {
      id: row.id,
      milestoneId: row.milestone_id,
      versionNo: row.version_no,
      contract: parseJson(row.contract_json, {}),
      contractHash: row.contract_hash,
      constitutionVersion: row.constitution_version,
      gatePolicy: parseJson(row.gate_policy, {}),
      state: row.state,
      ratifiedAt: row.ratified_at,
    };
  }

  function proposalRows(proposalId) {
    return sql('SELECT * FROM milestone_votes WHERE proposal_id = ? ORDER BY at, id').all(proposalId);
  }

  function voteCounts(proposal) {
    const voters = new Set((parseJson(proposal.electorate_json, []) || []).map((entry) => entry.humanId));
    const rows = proposalRows(proposal.id);
    const counted = voters.size ? rows.filter((row) => voters.has(row.human_id)) : rows;
    return {
      yes: counted.filter((row) => row.vote === 'yes').length,
      no: counted.filter((row) => row.vote === 'no').length,
      abstain: counted.filter((row) => row.vote === 'abstain').length,
      voteCount: rows.length,
      outsideElectorate: rows.length - counted.length,
      yesHumans: counted.filter((row) => row.vote === 'yes').map((row) => row.human_id),
      votes: rows.map((row) => ({
        humanId: row.human_id,
        principalId: row.principal_id,
        vote: row.vote,
        at: row.at,
        counted: !voters.size || voters.has(row.human_id),
      })),
    };
  }

  function proposalDto(row) {
    const counts = voteCounts(row);
    return {
      id: row.id,
      milestoneId: row.milestone_id,
      kind: row.kind,
      baseVersionId: row.base_version_id,
      contract: parseJson(row.contract_json, {}),
      transition: parseJson(row.transition_json, null),
      reversal: parseJson(row.reversal_json, null),
      cost: parseJson(row.cost_json, null),
      gatePolicy: parseJson(row.gate_policy_json, null),
      state: row.state,
      closesAt: row.closes_at,
      lockAt: row.lock_at,
      sessionId: row.session_id,
      carryCount: row.carry_count,
      authorPrincipalId: row.author_principal_id,
      authorHumanId: row.author_human_id,
      active: (parseJson(row.electorate_json, []) || []).length,
      required: row.required_snapshot,
      createdAt: row.created_at,
      decidedAt: row.decided_at,
      yes: counts.yes,
      no: counts.no,
      abstain: counts.abstain,
      voteCount: counts.voteCount,
      outsideElectorate: counts.outsideElectorate,
      votes: counts.votes,
    };
  }

  function milestoneRows(roomId) {
    return sql('SELECT * FROM milestones WHERE room_id = ? ORDER BY rowid').all(roomId);
  }

  function milestoneDto(row) {
    const versions = sql('SELECT * FROM milestone_versions WHERE milestone_id = ? ORDER BY version_no').all(row.id);
    const current = versions.find((version) => version.id === row.current_version_id) || null;
    const openProposals = sql(
      "SELECT * FROM milestone_proposals WHERE milestone_id = ? AND state IN ('open', 'carried', 'blocked_approval') " +
      'ORDER BY created_at, id',
    ).all(row.id).map(proposalDto);
    const contract = current ? parseJson(current.contract_json, {}) : {};
    return {
      id: row.id,
      slug: row.slug,
      state: row.state,
      currentVersionId: row.current_version_id,
      supersededBy: row.superseded_by,
      archivedAt: row.archived_at,
      currentVersion: versionDto(current),
      versions: versions.map(versionDto),
      openProposals,
      gateEvasion: contract.gate_evasion === true,
    };
  }

  function list() {
    const room = getRoom();
    if (!room) return { roomId: null, bootstrap: null, session: null, milestones: [] };
    const session = currentSession(room);
    return {
      roomId: room.id,
      bootstrap: !hasRatified(room.id),
      session: sessionDto(session),
      milestones: milestoneRows(room.id).map(milestoneDto),
    };
  }

  function stateBlock() {
    return list();
  }

  // --- oluşturma ---------------------------------------------------------

  function createMilestone(principal, body = {}) {
    const room = getRoom();
    if (!room) throw httpError('önce oda açılmalı', 409, { reason: 'no-room' });
    const slug = String(body.slug || '').trim();
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(slug)) {
      throw httpError('milestone slug geçersiz', 400, { reason: 'slug-invalid' });
    }
    if (!isNonEmptyObject(body.contract_json)) {
      throw httpError('contract_json boş olmayan nesne olmalı', 400, { reason: 'contract-invalid' });
    }
    if (sql('SELECT id FROM milestones WHERE room_id = ? AND slug = ?').get(room.id, slug)) {
      throw httpError('bu slug zaten var', 409, { reason: 'slug-taken' });
    }
    const contract = body.contract_json;
    const gatePolicy = isPlainObject(body.gate_policy) ? body.gate_policy : {};
    const constitutionVersion = Number.isInteger(body.constitution_version) ? body.constitution_version : 1;
    const milestoneId = newId('ms');
    const versionId = newId('msv');
    sql('INSERT INTO milestones(id, room_id, slug, state, current_version_id, superseded_by, archived_at) ' +
      "VALUES(?, ?, ?, 'proposed', ?, NULL, NULL)").run(milestoneId, room.id, slug, versionId);
    sql('INSERT INTO milestone_versions(id, milestone_id, version_no, contract_json, contract_hash, ' +
      "constitution_version, gate_policy, state, ratified_at) VALUES(?, ?, 1, ?, ?, ?, ?, 'proposed', NULL)")
      .run(versionId, milestoneId, JSON.stringify(contract), contractHash(contract),
        constitutionVersion, JSON.stringify(gatePolicy));
    emit('milestone.created', principal.id, { milestoneId, versionId, slug });
    return {
      milestone: milestoneDto(sql('SELECT * FROM milestones WHERE id = ?').get(milestoneId)),
      version: versionDto(sql('SELECT * FROM milestone_versions WHERE id = ?').get(versionId)),
    };
  }

  function createProposal(principal, body = {}) {
    const room = getRoom();
    if (!room) throw httpError('önce oda açılmalı', 409, { reason: 'no-room' });
    const milestone = sql('SELECT * FROM milestones WHERE id = ?').get(String(body.milestone_id || ''));
    if (!milestone || milestone.room_id !== room.id) {
      throw httpError('milestone yok', 404, { reason: 'milestone-not-found' });
    }
    const kind = String(body.kind || '');
    if (!['initial', 'supersede'].includes(kind)) {
      throw httpError('kind initial|supersede olmalı', 400, { reason: 'kind-invalid' });
    }
    if (!isNonEmptyObject(body.contract_json)) {
      throw httpError('contract_json boş olmayan nesne olmalı', 400, { reason: 'contract-invalid' });
    }
    if (kind === 'supersede') {
      if (!isNonEmptyObject(body.transition_json)) {
        throw httpError('supersede transition_json ister', 409, { reason: 'transition-required' });
      }
      if (!isNonEmptyObject(body.reversal_json)) {
        throw httpError('supersede reversal_json ister', 409, { reason: 'reversal-required' });
      }
    }
    const base = milestone.current_version_id
      ? sql('SELECT * FROM milestone_versions WHERE id = ?').get(milestone.current_version_id)
      : null;
    if (!base) throw httpError('milestone sürümü yok', 409, { reason: 'version-missing' });
    if (kind === 'initial') {
      if (milestone.state !== 'proposed' || base.state !== 'proposed') {
        throw httpError('milestone zaten yürürlükte', 409, { reason: 'milestone-active' });
      }
      if (contractHash(body.contract_json) !== base.contract_hash) {
        throw httpError('initial öneri mevcut sürüm sözleşmesiyle aynı olmalı', 409, { reason: 'contract-mismatch' });
      }
    } else if (milestone.state !== 'active' || base.state !== 'ratified') {
      throw httpError('supersede için yürürlükte sürüm gerekli', 409, { reason: 'no-ratified-version' });
    }

    const session = ensureSession(room);
    const lockAt = Number(session.planned_end_at) - LOCK_MS;
    const ts = now();
    if (ts >= lockAt) throw httpError('oturum oylamaya kapandı', 409, { reason: 'session-locked' });

    const el = electorate(room);
    const id = newId('mpr');
    sql('INSERT INTO milestone_proposals(id, milestone_id, kind, base_version_id, contract_json, ' +
      'transition_json, reversal_json, cost_json, state, closes_at, lock_at, session_id, carry_count, ' +
      'author_principal_id, author_human_id, electorate_json, required_snapshot, gate_policy_json, ' +
      "created_at, decided_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, NULL)")
      .run(id, milestone.id, kind, base.id, JSON.stringify(body.contract_json),
        body.transition_json === undefined ? null : JSON.stringify(body.transition_json),
        body.reversal_json === undefined ? null : JSON.stringify(body.reversal_json),
        body.cost_json === undefined ? null : JSON.stringify(body.cost_json),
        session.planned_end_at, lockAt, session.id,
        principal.id, principal.human_id || principal.id,
        JSON.stringify(el.voters), el.required,
        isPlainObject(body.gate_policy) ? JSON.stringify(body.gate_policy) : null, ts);
    emit('milestone.proposal.created', principal.id, {
      proposalId: id,
      milestoneId: milestone.id,
      kind,
      required: el.required,
      active: el.active,
      closesAt: session.planned_end_at,
      lockAt,
    });
    return { proposal: proposalDto(sql('SELECT * FROM milestone_proposals WHERE id = ?').get(id)) };
  }

  // --- oy / ratify -------------------------------------------------------

  function proposalFor(proposalId) {
    const proposal = sql('SELECT * FROM milestone_proposals WHERE id = ?').get(String(proposalId || ''));
    if (!proposal) throw httpError('öneri yok', 404, { reason: 'proposal-not-found' });
    return proposal;
  }

  function vote(principal, proposalId, value) {
    const room = getRoom();
    const proposal = proposalFor(proposalId);
    const milestone = sql('SELECT * FROM milestones WHERE id = ?').get(proposal.milestone_id);
    if (!room || !milestone || milestone.room_id !== room.id) {
      throw httpError('öneri yok', 404, { reason: 'proposal-not-found' });
    }
    if (!ELECTORAL_ROLES.includes(principal.role)) {
      throw httpError('bu rolde oy yok', 403, { reason: 'not-elector' });
    }
    if (proposal.state !== 'open') {
      throw httpError('öneri oylamaya kapalı: ' + proposal.state, 409, { reason: 'proposal-closed' });
    }
    const voteValue = String(value || '');
    if (!VOTES.includes(voteValue)) {
      throw httpError('oy yes|no|abstain olmalı', 400, { reason: 'vote-invalid' });
    }
    const ts = now();
    if (proposal.lock_at !== null && proposal.lock_at !== undefined && ts >= proposal.lock_at) {
      throw httpError('oylama kilitlendi', 409, { reason: 'vote-locked', lockAt: proposal.lock_at });
    }
    // Oy ağırlığı human_id başına 1: ikinci principal aynı insanı temsil ediyorsa 409.
    const humanId = principal.human_id || principal.id;
    if (sql('SELECT id FROM milestone_votes WHERE proposal_id = ? AND human_id = ?').get(proposal.id, humanId)) {
      throw httpError('bu human_id zaten oy verdi', 409, { reason: 'duplicate_human' });
    }
    const id = newId('mvt');
    try {
      sql('INSERT INTO milestone_votes(id, proposal_id, human_id, principal_id, vote, at) VALUES(?, ?, ?, ?, ?, ?)')
        .run(id, proposal.id, humanId, principal.id, voteValue, ts);
    } catch (err) {
      if (/UNIQUE/i.test(String(err.message))) {
        throw httpError('bu human_id zaten oy verdi', 409, { reason: 'duplicate_human' });
      }
      throw err;
    }
    emit('milestone.vote', principal.id, {
      proposalId: proposal.id,
      milestoneId: proposal.milestone_id,
      humanId,
      principalId: principal.id,
      vote: voteValue,
    });
    const counts = voteCounts(proposal);
    return {
      vote: { id, proposalId: proposal.id, humanId, principalId: principal.id, vote: voteValue, at: ts },
      counts: { yes: counts.yes, no: counts.no, abstain: counts.abstain, voteCount: counts.voteCount },
    };
  }

  function ratifyResult(proposal, extra) {
    const counts = voteCounts(proposal);
    return {
      ratified: Boolean(extra.ratified),
      required: extra.required === undefined ? proposal.required_snapshot : extra.required,
      yes: counts.yes,
      no: counts.no,
      abstain: counts.abstain,
      active: extra.active,
      reason: extra.reason,
      state: extra.state || proposal.state,
      voteCount: counts.voteCount,
      outsideElectorate: counts.outsideElectorate,
      ...(extra.versionId ? { versionId: extra.versionId, versionNo: extra.versionNo, gateEvasion: extra.gateEvasion } : {}),
    };
  }

  function ratify(principal, proposalId) {
    const room = getRoom();
    let proposal = proposalFor(proposalId);
    const milestone = sql('SELECT * FROM milestones WHERE id = ?').get(proposal.milestone_id);
    if (!room || !milestone || milestone.room_id !== room.id) {
      throw httpError('öneri yok', 404, { reason: 'proposal-not-found' });
    }
    if (proposal.state === 'ratified') {
      return ratifyResult(proposal, {
        ratified: true,
        required: proposal.required_snapshot,
        active: (parseJson(proposal.electorate_json, []) || []).length,
        reason: 'already-ratified',
      });
    }
    if (proposal.state === 'dropped') {
      throw httpError('öneri düştü', 409, { reason: 'proposal-dropped' });
    }
    if (!['open', 'blocked_approval'].includes(proposal.state)) {
      throw httpError('öneri oylamaya açık değil: ' + proposal.state, 409, { reason: 'proposal-not-open' });
    }

    let active = (parseJson(proposal.electorate_json, []) || []).length;
    let required = proposal.required_snapshot;
    if (active < 2) {
      // Bootstrap/aktif taban sonradan oluştuysa seçmeni tazele; aksi halde blocked_approval.
      const fresh = electorate(room);
      if (fresh.active >= 2) {
        sql('UPDATE milestone_proposals SET electorate_json = ?, required_snapshot = ?, state = ? WHERE id = ?')
          .run(JSON.stringify(fresh.voters), fresh.required, 'open', proposal.id);
        proposal = sql('SELECT * FROM milestone_proposals WHERE id = ?').get(proposal.id);
        active = fresh.active;
        required = fresh.required;
      } else {
        if (proposal.state !== 'blocked_approval') {
          sql("UPDATE milestone_proposals SET state = 'blocked_approval' WHERE id = ?").run(proposal.id);
          emit('milestone.blocked', principal.id, {
            proposalId: proposal.id,
            milestoneId: proposal.milestone_id,
            active,
            reason: 'active-below-2',
          });
        }
        return ratifyResult(proposal, {
          ratified: false,
          required: null,
          active,
          reason: 'active-below-2',
          state: 'blocked_approval',
        });
      }
    }

    const counts = voteCounts(proposal);
    const authorHuman = proposal.author_human_id;
    const otherYes = counts.yesHumans.some((humanId) => humanId !== authorHuman);
    // Öneri sahibi tek başına onaylayamaz.
    if (counts.yes > 0 && !otherYes) {
      if (proposal.state === 'blocked_approval') {
        sql("UPDATE milestone_proposals SET state = 'open' WHERE id = ?").run(proposal.id);
      }
      return ratifyResult(proposal, {
        ratified: false,
        required,
        active,
        reason: 'author-sole-approver',
        state: 'open',
      });
    }
    if (counts.yes < required) {
      if (proposal.state === 'blocked_approval') {
        sql("UPDATE milestone_proposals SET state = 'open' WHERE id = ?").run(proposal.id);
      }
      return ratifyResult(proposal, {
        ratified: false,
        required,
        active,
        reason: 'quorum-not-met',
        state: 'open',
      });
    }

    const base = proposal.base_version_id
      ? sql('SELECT * FROM milestone_versions WHERE id = ?').get(proposal.base_version_id)
      : null;
    if (!base) throw httpError('taban sürüm yok', 409, { reason: 'version-missing' });
    const ts = now();
    let versionId;
    let versionNo;
    let gateEvasion = false;
    db.exec('BEGIN IMMEDIATE');
    try {
      if (proposal.kind === 'initial') {
        if (base.state !== 'proposed') throw httpError('sürüm zaten ratify edildi', 409, { reason: 'version-ratified' });
        sql("UPDATE milestone_versions SET state = 'ratified', ratified_at = ? WHERE id = ?").run(ts, base.id);
        sql("UPDATE milestones SET state = 'active' WHERE id = ?").run(milestone.id);
        versionId = base.id;
        versionNo = base.version_no;
      } else {
        const contract = { ...parseJson(proposal.contract_json, {}) };
        gateEvasion = gatePolicyFailed(parseJson(base.gate_policy, {}));
        if (gateEvasion) contract.gate_evasion = true;
        versionNo = Number(sql(
          'SELECT COALESCE(MAX(version_no), 0) AS n FROM milestone_versions WHERE milestone_id = ?',
        ).get(milestone.id).n) + 1;
        versionId = newId('msv');
        sql('INSERT INTO milestone_versions(id, milestone_id, version_no, contract_json, contract_hash, ' +
          "constitution_version, gate_policy, state, ratified_at) VALUES(?, ?, ?, ?, ?, ?, ?, 'ratified', ?)")
          .run(versionId, milestone.id, versionNo, JSON.stringify(contract), contractHash(contract),
            base.constitution_version, proposal.gate_policy_json || '{}', ts);
        sql("UPDATE milestones SET state = 'active', current_version_id = ?, superseded_by = ? WHERE id = ?")
          .run(versionId, versionId, milestone.id);
      }
      sql("UPDATE milestone_proposals SET state = 'ratified', decided_at = ? WHERE id = ?").run(ts, proposal.id);
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {}
      throw err;
    }
    emit('milestone.ratified', principal.id, {
      proposalId: proposal.id,
      milestoneId: milestone.id,
      kind: proposal.kind,
      versionId,
      versionNo,
      required,
      active,
      yes: counts.yes,
      gateEvasion,
      transition: parseJson(proposal.transition_json, null),
      reversal: parseJson(proposal.reversal_json, null),
    });
    return ratifyResult(proposal, {
      ratified: true,
      required,
      active,
      reason: 'ratified',
      state: 'ratified',
      versionId,
      versionNo,
      gateEvasion,
    });
  }

  return {
    ensureSession,
    openSession,
    closeSession,
    sweepClosed,
    createMilestone,
    createProposal,
    vote,
    ratify,
    list,
    stateBlock,
  };
}
