#!/usr/bin/env node
// Gerçek MCP stdio sunucusu: newline-delimited JSON-RPC 2.0.
// Token env'den gelir (AGENT_ROOM_TOKEN), araçlar hub HTTP API'sine gider.
// Araç tanımları/yürütme lib/mcp/tools.js ile HTTP (/mcp) taşımasıyla ortaktır.

import readline from 'node:readline';
import { TOOLS, callTool } from './lib/mcp/tools.js';

const HUB = String(process.env.AGENT_ROOM_HUB || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const TOKEN = String(process.env.AGENT_ROOM_TOKEN || '');
const PROTOCOL = '2024-11-05';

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

const ctx = {
  get: (pathname) => api('GET', pathname),
  post: (pathname, body) => api('POST', pathname, body),
};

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
      const result = await callTool(msg.params?.name, msg.params?.arguments || {}, ctx);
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
