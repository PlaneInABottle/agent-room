// Olay zinciri: kanonik JSON + sha256(prev_hash + seq). Append-only doğrulama.
import crypto from 'node:crypto';

export function canonicalize(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalize).join(',') + ']';
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return '{' + keys.map((key) => JSON.stringify(key) + ':' + canonicalize(value[key])).join(',') + '}';
  }
  return JSON.stringify(value === undefined ? null : value);
}

export function eventHash({ seq, roomId, type, actor, ts, data, prevHash }) {
  const payload = canonicalize({
    room_id: roomId === undefined ? null : roomId,
    type,
    actor: actor === undefined ? null : actor,
    ts,
    data: data === undefined ? {} : data,
  });
  return crypto.createHash('sha256').update(payload + (prevHash || '') + String(seq)).digest('hex');
}

export function verifyEventRows(rows) {
  const tails = new Map();
  let brokenAt = null;
  for (const row of rows) {
    const key = row.room_id === null || row.room_id === undefined ? '__none__' : row.room_id;
    const prevHash = tails.get(key) || null;
    const storedPrev = row.prev_hash === null || row.prev_hash === undefined ? null : row.prev_hash;
    let data = {};
    try {
      data = JSON.parse(row.data_json);
    } catch {
      data = null;
    }
    const expected = eventHash({
      seq: row.id,
      roomId: row.room_id === undefined ? null : row.room_id,
      type: row.type,
      actor: row.actor,
      ts: row.ts,
      data,
      prevHash,
    });
    if (storedPrev !== prevHash || row.hash !== expected) {
      brokenAt = row.id;
      break;
    }
    tails.set(key, row.hash);
  }
  return {
    ok: brokenAt === null,
    count: rows.length,
    lastHash: rows.length ? rows[rows.length - 1].hash || null : null,
    brokenAt,
  };
}
