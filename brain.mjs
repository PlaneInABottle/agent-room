#!/usr/bin/env node
// Örnek beyan ("example brain"): deterministik görevler için aday üretir.
// Yürütmez; yalnız aday gönderir. Token env'den: AGENT_ROOM_TOKEN.

const args = (() => {
  const out = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--')) continue;
    const eq = argv[i].indexOf('=');
    if (eq !== -1) out[argv[i].slice(2, eq)] = argv[i].slice(eq + 1);
    else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) out[argv[i].slice(2)] = argv[++i];
    else out[argv[i].slice(2)] = true;
  }
  return out;
})();

const hub = String(args.hub || process.env.AGENT_ROOM_HUB || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const token = String(args.token || process.env.AGENT_ROOM_TOKEN || '');

if (!token) {
  console.error('example brain: AGENT_ROOM_TOKEN gerekli');
  process.exit(1);
}

async function api(method, pathname, body) {
  const res = await fetch(hub + pathname, {
    method,
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + token,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(method + ' ' + pathname + ' -> ' + res.status + ' ' + (parsed?.error || ''));
  return parsed;
}

const state = await api('GET', '/api/state');
if (!state.room) {
  console.error('example brain: oda yok');
  process.exit(1);
}
const baseSha = state.room.repo.mainSha;
const wanted = args.task
  ? state.tasks.filter((task) => task.id === args.task)
  : state.tasks.filter((task) => task.type === 'deterministic' && task.status === 'open' && task.candidateCount === 0);

let submitted = 0;
for (const task of wanted) {
  if (task.type !== 'deterministic') continue;
  const object = structuredClone(task.spec.template);
  const file = 'objects/' + task.spec.objectId + '.json';
  const files = {};
  files[file] = JSON.stringify(object, null, 2) + '\n';
  const result = await api('POST', '/api/candidates', {
    taskId: task.id,
    baseSha,
    brain: 'example-brain',
    files,
  });
  submitted += 1;
  console.log('example brain: ' + task.title + ' -> ' + result.candidate.id + ' (' + file + ')');
}

if (args.dup) {
  const task = wanted[wanted.length - 1];
  if (task && task.type === 'deterministic') {
    const object = structuredClone(task.spec.template);
    const palette = state.config.palette;
    const next = palette[(palette.indexOf(object.color.toLowerCase()) + 1) % palette.length];
    object.color = next;
    const files = {};
    files['objects/' + task.spec.objectId + '.json'] = JSON.stringify(object, null, 2) + '\n';
    const result = await api('POST', '/api/candidates', {
      taskId: task.id,
      baseSha,
      brain: 'example-brain-dup',
      files,
    });
    submitted += 1;
    console.log('example brain: ikinci aday ' + result.candidate.id + ' (' + next + ')');
  }
}

console.log('example brain: ' + submitted + ' aday gönderildi');
