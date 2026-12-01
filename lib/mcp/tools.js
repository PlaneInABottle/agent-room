// MCP araç tanımları ve yürütme: stdio (mcp.mjs) ve HTTP (/mcp) aynı modülü kullanır.
// ctx = { get(path), post(path, body) } kimlikli hub HTTP API çağrısı yapar.

export const TOOLS = [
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
    description: 'Oda özetini (görevler, runnerlar, olay sayacı) döner; aday/inceleme listeleri için tasks_list kullan.',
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

async function executeTool(name, args, ctx) {
  if (name === 'state_get') {
    const state = await ctx.get('/api/state');
    return capToolResult({
      room: state.room ? { name: state.room.name, mainSha: state.room.repo && state.room.repo.mainSha } : null,
      counts: { tasks: (state.tasks || []).length, runners: (state.runners || []).length, events: state.eventCount || 0 },
      tasks: state.tasks || [],
      runners: state.runners || [],
      eventCount: state.eventCount,
    });
  }
  if (name === 'tasks_list') {
    const state = await ctx.get('/api/state');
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
      })),
    };
  }
  if (name === 'task_claim') {
    return ctx.post('/api/tasks/' + encodeURIComponent(args.taskId) + '/claim', {});
  }
  if (name === 'candidate_submit') {
    let baseSha = args.baseSha;
    if (!baseSha) {
      const state = await ctx.get('/api/state');
      baseSha = state.room?.repo?.mainSha;
    }
    return ctx.post('/api/candidates', {
      taskId: args.taskId,
      files: args.files,
      baseSha,
      brain: args.brain || 'mcp',
    });
  }
  if (name === 'review_submit') {
    return ctx.post('/api/reviews', {
      candidateId: args.candidateId,
      scores: args.scores,
      comment: args.comment || '',
    });
  }
  throw new Error('bilinmeyen araç: ' + name);
}

// I10: taşıma ne olursa olsun her araç yanıtı 8 KB ile sınırlıdır.
// Bayt bazında keser; UTF-16 kod birimi değil, envelope dahil.
function bytePrefix(text, limit) {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= limit) return text;
  return buf.subarray(0, limit).toString('utf8');
}

function capAny(value) {
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) <= MAX_TOOL_BYTES) return value;
  const note = 'yanıt 8 KB sınırını aştı; daraltılmış önizleme';
  let budget = 2048;
  let out = { truncated: true, note, preview: bytePrefix(text, budget) };
  while (Buffer.byteLength(JSON.stringify(out)) > MAX_TOOL_BYTES && budget > 256) {
    budget -= 256;
    out = { truncated: true, note, preview: bytePrefix(text, budget) };
  }
  return out;
}

export async function callTool(name, args, ctx) {
  return capAny(await executeTool(name, args, ctx));
}
