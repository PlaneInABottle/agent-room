#!/usr/bin/env node
// Uzak MCP kabulü: POST /mcp stateless JSON-RPC taşıması.
// Hub'ı PORT=0 ile başlatır; owner + oda HTTP API'sinden kurulur; araçlar
// bearer token ile /mcp üzerinden çağrılır (repo klonu veya stdio yok).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const keep = process.argv.includes('--keep');
const TOTAL = 10;
const dataRoot = '/tmp/opencode';
fs.mkdirSync(dataRoot, { recursive: true });
const dataDir = fs.mkdtempSync(path.join(dataRoot, 'agent-room-mcp-'));
const child = spawn(process.execPath, ['hub.js'], {
  cwd: here,
  env: { ...process.env, PORT: '0', DATA_DIR: dataDir },
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.log = '';
child.stdout.on('data', (c) => { child.log += c; });
child.stderr.on('data', (c) => { child.log += c; });
let base = '';
let owner = '';

function cleanup() {
  if (child.exitCode === null) child.kill('SIGTERM');
  if (!keep) fs.rmSync(dataDir, { recursive: true, force: true });
}
process.on('exit', cleanup);

async function waitFor(regex, timeout = 20000) {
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

async function rpc(message, token, raw = false) {
  const res = await fetch(base + '/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    },
    body: raw ? message : JSON.stringify(message),
  });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text }; }
  return { status: res.status, contentType: res.headers.get('content-type') || '', text, body };
}

function toolPayload(response) {
  const content = response.body?.result?.content;
  if (!Array.isArray(content) || !content[0]?.text) throw new Error('araç içeriği yok: ' + JSON.stringify(response.body));
  return JSON.parse(content[0].text);
}

let passed = 0;
async function step(title, fn) {
  const detail = await fn();
  passed += 1;
  console.log('PASS ' + passed + ' — ' + title + (detail ? ': ' + detail : ''));
}

async function main() {
  const inv = await waitFor(/BOOTSTRAP_INVITE (\S+)/);
  const ready = await waitFor(/HUB_READY (\d+)/);
  base = 'http://127.0.0.1:' + ready[1];
  const login = expect(await api('POST', '/api/auth/login', { invite: inv[1], name: 'MCP HTTP' }), 200, 'login');
  owner = login.token;
  expect(await api('POST', '/api/rooms', { name: 'Uzak MCP Odası' }, owner), 201, 'oda');

  await step('initialize protokolü istemcinin sürümünü yansıtır', async () => {
    const res = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }, owner);
    expect(res, 200, 'initialize');
    if (!res.contentType.includes('application/json')) throw new Error('içerik tipi: ' + res.contentType);
    if (res.body.result.protocolVersion !== '2024-11-05') throw new Error('protokol: ' + res.body.result.protocolVersion);
    if (typeof res.body.result.capabilities.tools !== 'object') throw new Error('capabilities.tools yok');
    return res.body.result.serverInfo.name;
  });

  await step('bilinmeyen protokol sürümü 2025-06-18 döner', async () => {
    const res = await rpc({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } }, owner);
    if (res.body.result.protocolVersion !== '2025-06-18') throw new Error('protokol: ' + res.body.result.protocolVersion);
    return res.body.result.protocolVersion;
  });

  await step('notifications/initialized 202 ve boş gövde', async () => {
    const res = await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, owner);
    if (res.status !== 202 || res.text !== '') throw new Error('gelen ' + res.status + ' ' + JSON.stringify(res.text));
    return '202';
  });

  await step('tools/list beş aracı listeler', async () => {
    const res = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, owner);
    expect(res, 200, 'tools/list');
    const names = res.body.result.tools.map((tool) => tool.name).sort();
    const want = ['candidate_submit', 'review_submit', 'state_get', 'task_claim', 'tasks_list'];
    if (JSON.stringify(names) !== JSON.stringify(want)) throw new Error('araçlar: ' + JSON.stringify(names));
    return names.join(',');
  });

  // 8 KB sınırını aşacak kadar büyük bir spec ki kırpma bayrağı gerçekten tetiklensin.
  const bigTask = expect(await api('POST', '/api/tasks', {
    type: 'deterministic', title: 'buyuk spec gorevi', spec: { note: 'x'.repeat(12000) },
    testCmd: 'node --test', writes: ['src/'],
  }, owner), 201, 'gorev').task;

  await step('tools/call state_get <= 8192 bayt ve truncated', async () => {
    const res = await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'state_get', arguments: {} } }, owner);
    expect(res, 200, 'state_get');
    if (res.body.result.isError !== false) throw new Error('isError: ' + JSON.stringify(res.body.result));
    const text = res.body.result.content[0].text;
    const bytes = Buffer.byteLength(text);
    if (bytes > 8192) throw new Error('state_get ' + bytes + ' bayt');
    const payload = JSON.parse(text);
    if (payload.truncated !== true) throw new Error('truncated yok: ' + Object.keys(payload).join(','));
    const claim = await rpc({
      jsonrpc: '2.0', id: 41, method: 'tools/call',
      params: { name: 'task_claim', arguments: { taskId: bigTask.id } },
    }, owner);
    expect(claim, 200, 'task_claim');
    const claimText = claim.body.result.content[0].text;
    const claimBytes = Buffer.byteLength(claimText);
    if (claimBytes > 8192) throw new Error('task_claim ' + claimBytes + ' bayt');
    const claimBody = Buffer.byteLength(JSON.stringify(claim.body));
    if (claimBody > 8192) throw new Error('task_claim gövde ' + claimBody + ' bayt');
    if (JSON.parse(claimText).truncated !== true) throw new Error('task_claim truncated yok');
    return bytes + ' bayt state_get, ' + claimBytes + ' bayt task_claim';
  });

  await step('tools/call tasks_list oda ve görevleri döner', async () => {
    const res = await rpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'tasks_list', arguments: {} } }, owner);
    expect(res, 200, 'tasks_list');
    const payload = toolPayload(res);
    if (payload.room.name !== 'Uzak MCP Odası') throw new Error('oda: ' + JSON.stringify(payload.room));
    if (!payload.tasks.some((task) => task.title === 'buyuk spec gorevi')) throw new Error('görev listede yok');
    return payload.tasks.length + ' görev';
  });

  await step('candidate_submit hatası JSON-RPC isError döner, hub ayakta kalır', async () => {
    const res = await rpc({
      jsonrpc: '2.0', id: 6, method: 'tools/call',
      params: { name: 'candidate_submit', arguments: { taskId: 't_yok', files: { 'objects/a.json': '{}' } } },
    }, owner);
    expect(res, 200, 'candidate_submit');
    if (res.body.result.isError !== true) throw new Error('isError beklenirdi: ' + JSON.stringify(res.body.result));
    if (!res.body.result.content[0].text.includes('görev yok')) {
      throw new Error('auth/validasyon metni yok: ' + res.body.result.content[0].text);
    }
    const ping = await rpc({ jsonrpc: '2.0', id: 7, method: 'ping' }, owner);
    if (ping.status !== 200 || !ping.body.result) throw new Error('ping: ' + JSON.stringify(ping.body));
    return 'isError + ping';
  });

  await step('bilinmeyen araç -32602', async () => {
    const res = await rpc({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'yok_boyle_arac', arguments: {} } }, owner);
    if (res.body.error?.code !== -32602) throw new Error('hata: ' + JSON.stringify(res.body));
    return '-32602';
  });

  await step('token yoksa 401 / -32001', async () => {
    const res = await rpc({ jsonrpc: '2.0', id: 9, method: 'tools/list' }, null);
    if (res.status !== 401) throw new Error('durum: ' + res.status);
    if (res.body.error?.code !== -32001) throw new Error('hata: ' + JSON.stringify(res.body));
    return '401 -32001';
  });

  await step('bozuk JSON -32700', async () => {
    const res = await rpc('{bozuk', owner, true);
    if (res.body.error?.code !== -32700) throw new Error('hata: ' + JSON.stringify(res.body));
    return res.status + ' -32700';
  });
}

main()
  .then(() => {
    if (passed !== TOTAL) {
      console.error('FAIL — beklenen ' + TOTAL + ' adım, geçen ' + passed);
      cleanup();
      process.exit(1);
    }
    console.log('PASS ' + passed + '/' + TOTAL + ' — uzak MCP hazır');
    cleanup();
    process.exit(0);
  })
  .catch((err) => {
    console.error('FAIL — ' + err.message);
    console.error(child.log.slice(-1500));
    cleanup();
    process.exit(1);
  });
