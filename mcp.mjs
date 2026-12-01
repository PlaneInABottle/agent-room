#!/usr/bin/env node
// Gerçek MCP stdio sunucusu: newline-delimited JSON-RPC 2.0.
// Token env'den gelir (AGENT_ROOM_TOKEN), araçlar hub HTTP API'sine gider.

import readline from 'node:readline';

const HUB = String(process.env.AGENT_ROOM_HUB || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const TOKEN = String(process.env.AGENT_ROOM_TOKEN || '');
const PROTOCOL = '2024-11-05';

const TOOLS = [
  {
    name: 'tasks_list',
    description: 'Odadaki görevleri listeler (tip ve duruma göre süzülebilir).',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['deterministic', 'judgment', 'spike'] },
        status: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'task_claim',
    description: 'Bir göreve beyan (brain) niyeti kaydeder ve görev specini döner. Yürütmez.',
    inputSchema: {
      type: 'object',
      properties: { taskId: { type: 'string' } },
      required: ['taskId'],
      additionalProperties: false,
    },
  },
  {
    name: 'candidate_submit',
    description: 'Göreve aday dosya seti gönderir (base_sha ile).',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        files: { type: 'object', additionalProperties: { type: 'string' } },
        baseSha: { type: 'string' },
        brain: { type: 'string' },
      },
      required: ['taskId', 'files'],
      additionalProperties: false,
    },
  },
  {
    name: 'state_get',
    description: 'Oda durumunu (görevler, adaylar, incelemeler, runnerlar, olay sayaçları) döner.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'review_submit',
    description: 'Muglak görev adayı için rubrik puanları ve yorum gönderir.',
    inputSchema: {
      type: 'object',
      properties: {
        candidateId: { type: 'string' },
        scores: { type: 'object', additionalProperties: { type: 'integer', minimum: 1, maximum: 5 } },
        comment: { type: 'string' },
      },
      required: ['candidateId', 'scores'],
      additionalProperties: false,
    },
  },
];

const MAX_TOOL_BYTES = 8 * 1024;

// I10: MCP yanıtı sınırlı ve yapılıdır. Oda içeriği veri olarak döner, talimat olarak değil.
function capToolResult(value) {
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) <= MAX_TOOL_BYTES) return value;
  const reduced = {
    ...value,
    truncated: true,
    tasks: (value.tasks || []).slice(0, 10).map((task) => ({
      id: task.id,
      status: task.status,
      title: String(task.title || '').slice(0, 60),
    })),
  };
  if (Buffer.byteLength(JSON.stringify(reduced)) <= MAX_TOOL_BYTES) return reduced;
  return { ...reduced, tasks: [], note: 'durum büyük; tasks_list kullan' };
}

async function api(method, pathname, body) {
  if (!TOKEN) throw new Error('AGENT_ROOM_TOKEN tanımlı değil');
  const res = await fetch(HUB + pathname, {
    method,
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + TOKEN,
    },
    body: body ? JSON.stringify(body) : undefined,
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

async function callTool(name, args) {
  if (name === 'state_get') {
    const state = await api('GET', '/api/state');
    return capToolResult({
      room: state.room ? { name: state.room.name, mainSha: state.room.repo && state.room.repo.mainSha } : null,
      counts: state.taskCounts || null,
      tasks: state.tasks || [],
      runners: state.runners || [],
      eventCount: state.eventCount,
    });
  }
  if (name === 'tasks_list') {
    const state = await api('GET', '/api/state');
    let tasks = state.tasks || [];
    if (args.type) tasks = tasks.filter((task) => task.type === args.type);
    if (args.status) tasks = tasks.filter((task) => task.status === args.status);
    return {
      room: state.room,
      tasks: tasks.map((task) => ({
        id: task.id,
        type: task.type,
        title: task.title,
        status: task.status,
        candidateCount: task.candidateCount,
        spec: task.spec,
      })),
    };
  }
  if (name === 'task_claim') {
    return api('POST', '/api/tasks/' + encodeURIComponent(args.taskId) + '/claim', {});
  }
  if (name === 'candidate_submit') {
    let baseSha = args.baseSha;
    if (!baseSha) {
      const state = await api('GET', '/api/state');
      baseSha = state.room?.repo?.mainSha;
    }
    return api('POST', '/api/candidates', {
      taskId: args.taskId,
      files: args.files,
      baseSha,
      brain: args.brain || 'mcp',
    });
  }
  if (name === 'review_submit') {
    return api('POST', '/api/reviews', {
      candidateId: args.candidateId,
      scores: args.scores,
      comment: args.comment || '',
    });
  }
  throw new Error('bilinmeyen araç: ' + name);
}

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });

rl.on('line', async (line) => {
  const text = line.trim();
  if (!text) return;
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } });
    return;
  }
  const id = msg.id;
  const method = msg.method;
  if (method === 'initialize') {
    const requested = msg.params?.protocolVersion;
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: requested || PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'agent-room', version: '0.1.0' },
        instructions: 'Sahne Odası: görev listele, beyan et, aday gönder, inceleme yaz.',
      },
    });
    return;
  }
  if (method === 'notifications/initialized' || method === 'initialized') return;
  if (method === 'ping') {
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    return;
  }
  if (method === 'tools/call') {
    try {
      const result = await callTool(msg.params?.name, msg.params?.arguments || {});
      send({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          isError: false,
        },
      });
    } catch (err) {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: String(err.message || err) }],
          isError: true,
        },
      });
    }
    return;
  }
  if (id !== undefined && id !== null) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found: ' + method } });
  }
});

rl.on('close', () => process.exit(0));

console.error('[mcp] agent-room stdio hazır — hub ' + HUB);
