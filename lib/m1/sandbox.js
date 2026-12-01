// Gate komutlarını kısıtlı Docker konteynerinde, Microsandbox mikroVM'inde ya da
// yerelde async çalıştırır.
// Mod seçimi GATE_SANDBOX=auto|docker|microvm|none (varsayılan auto): her backend
// aday kodu koşmadan önce kısa bir canary ile izolasyon sözleşmesini kanıtlar.
// Kanıtlanamayan backend'e aday kodu asla verilmez (fail-closed).
// Docker kısıtları: ağ yok, tüm yetenekler düşük, yeni yetki yok, salt-okunur kök,
// 512 MB bellek, 128 pid; yalnız gate worktree'si /work olarak bağlanır.
// microVM: --no-net, 512 MB, 2 cpu, yalnız worktree /work olarak bağlanır.

import { spawn, spawnSync } from 'node:child_process';

const IMAGE = 'node:22-alpine';
const MAX_OUT = 8 * 1024 * 1024;
const MAX_ERR = 64 * 1024;

// Guest içinde ~2 sn'de biter: iki hedefe TCP dener; biri açılırsa ağ sızdığını
// CANARY_UP:<host> ile bildirir, ikisi de hata/zaman aşımıysa CANARY_DOWN yazar.
const CANARY = [
  "const net=require('net');",
  'const t=[["1.1.1.1",80],["192.168.1.1",80]];',
  'let left=t.length,done=false;',
  "const end=(v)=>{if(done)return;done=true;console.log(v);process.exit(0)};",
  "setTimeout(()=>end('CANARY_DOWN'),2000);",
  'for(const [h,p] of t){',
  'const s=net.connect({host:h,port:p});',
  "s.on('connect',()=>end('CANARY_UP:'+h));",
  "s.on('error',()=>{left-=1;if(!left)end('CANARY_DOWN')});",
  '}',
].join('');

const PROBES = new Map();
let selection = null;

function rand() {
  return Math.random().toString(36).slice(2, 8);
}

function binaryReady(cmd, args) {
  try {
    return spawnSync(cmd, args, { stdio: ['ignore', 'ignore', 'ignore'], timeout: 5000 }).status === 0;
  } catch {
    return false;
  }
}

function spawnProbe(cmd, args, timeout) {
  try {
    return spawnSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout });
  } catch (error) {
    return { status: null, stdout: '', stderr: String(error.message || error) };
  }
}

function probeText(result) {
  return String(result.stdout || '') + String(result.stderr || '');
}

function short(text, size = 160) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > size ? value.slice(-size) : value;
}

function canaryVerdict(result, mode) {
  const text = probeText(result);
  if (result.status === 0 && /CANARY_DOWN/.test(text)) {
    return { mode, ok: true, status: 'ok', reason: 'ağ kapalı, canary düştü' };
  }
  const up = /CANARY_UP:(\S+)/.exec(text);
  if (up) return { mode, ok: false, status: 'untrusted', reason: 'ağ açık: ' + up[1] };
  return {
    mode,
    ok: false,
    status: 'untrusted',
    reason: 'canary kanıtlanamadı: ' + short(text || 'çıktı yok'),
  };
}

function probeDocker() {
  if (!binaryReady('docker', ['--version'])) {
    return { mode: 'docker', ok: false, status: 'yok', reason: 'docker yok' };
  }
  if (spawnProbe('docker', ['info'], 5000).status !== 0) {
    return { mode: 'docker', ok: false, status: 'untrusted', reason: 'docker daemon yok' };
  }
  if (spawnProbe('docker', ['image', 'inspect', IMAGE], 5000).status !== 0) {
    return { mode: 'docker', ok: false, status: 'untrusted', reason: 'imaj yok: ' + IMAGE };
  }
  const run = spawnProbe('docker', [
    'run', '--rm', '--network', 'none', '--cap-drop', 'ALL', IMAGE, 'node', '-e', CANARY,
  ], 30000);
  return canaryVerdict(run, 'docker');
}

function probeMicrovm() {
  if (!binaryReady('msb', ['--version'])) {
    return { mode: 'microvm', ok: false, status: 'yok', reason: 'msb yok' };
  }
  const name = 'agent-room-probe-' + process.pid + '-' + rand();
  try {
    const run = spawnProbe('msb', [
      'run', IMAGE, '--no-tty', '--no-net', '-n', name, '--timeout', '20s',
      '--', 'node', '-e', CANARY,
    ], 45000);
    return canaryVerdict(run, 'microvm');
  } finally {
    try { spawnSync('msb', ['rm', '-f', name], { stdio: 'ignore', timeout: 10000 }); } catch {}
  }
}

// İzolasyon sözleşmesini canary ile kanıtlar; sonuç süreç içinde moda göre
// önbelleklenir (bir gate çalışması bir kez probe eder).
export function probeSandbox(mode) {
  if (mode !== 'docker' && mode !== 'microvm' && mode !== 'none') {
    return { mode: String(mode), ok: false, status: 'yok', reason: 'bilinmeyen mod' };
  }
  if (PROBES.has(mode)) return PROBES.get(mode);
  let result;
  if (mode === 'docker') result = probeDocker();
  else if (mode === 'microvm') result = probeMicrovm();
  else result = { mode: 'none', ok: true, status: 'ok', reason: 'sanboxsuz' };
  PROBES.set(mode, result);
  const clean = result.status === 'ok' && mode !== 'none';
  console.log('[gate] sandbox-probe ' + mode + '=' + result.status +
    (clean ? '' : ' (' + result.reason + ')'));
  return result;
}

// auto: microvm → docker → none sırasıyla ilk kanıtlanmış backend.
// explicit: yalnız o backend; probe düşerse seçim ok:false döner (fail-closed).
export function sandboxSelection() {
  if (selection) return selection;
  const requested = String(process.env.GATE_SANDBOX || 'auto').trim().toLowerCase();
  if (requested === 'none') {
    selection = { mode: 'none', ok: true, reason: 'sanboxsuz' };
    console.log('[gate] sandbox otomatik seçim: none (sanboxsuz)');
  } else if (requested === 'docker' || requested === 'microvm') {
    const probe = probeSandbox(requested);
    selection = { mode: requested, ok: probe.ok, reason: probe.reason };
    console.log('[gate] sandbox seçim: ' + requested +
      (probe.ok ? ' (probe ok)' : ' (güvenilmez: ' + probe.reason + ')'));
  } else {
    let chosen = null;
    for (const mode of ['microvm', 'docker']) {
      if (probeSandbox(mode).ok) { chosen = { mode, ok: true, reason: 'probe ok' }; break; }
    }
    if (!chosen) {
      probeSandbox('none');
      chosen = { mode: 'none', ok: true, reason: 'sanboxsuz' };
    }
    selection = chosen;
    console.log('[gate] sandbox otomatik seçim: ' + selection.mode +
      (selection.mode === 'none' ? ' (sanboxsuz)' : ''));
  }
  return selection;
}

export function sandboxMode() {
  return sandboxSelection().mode;
}

// tek komut çalıştırır; { status, stdout, stderr, ok } döner. Zaman aşımında
// konteyner/sandbox (docker 'docker rm -f', microvm 'msb rm -f') sonlandırılır
// ve stderr'e not düşülür.
export function runGuarded(cmd, argv, { cwd, timeoutMs = 60000 } = {}) {
  const state = sandboxSelection();
  const mode = state.mode;
  const label = [cmd, ...argv].join(' ');
  console.log('[gate] sandbox=' + mode + ' test=' + label);
  if (!state.ok) {
    return Promise.resolve({
      status: null,
      stdout: '',
      stderr: 'sandbox-untrusted: ' + state.reason,
      ok: false,
      timedOut: false,
      sandbox: mode,
    });
  }
  const name = 'agent-room-gate-' + process.pid + '-' + rand();
  let file = cmd;
  let args = argv;
  if (mode === 'docker') {
    // Yerel node yolu konteynerde yok; imajdaki 'node' kullanılır.
    const inner = cmd === process.execPath ? 'node' : cmd;
    file = 'docker';
    args = [
      'run', '--rm', '--name', name,
      '--network', 'none', '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges',
      '--memory', '512m', '--pids-limit', '128', '--read-only',
      '-v', cwd + ':/work', '-w', '/work', '-u', '1000:1000',
      IMAGE, inner, ...argv,
    ];
  } else if (mode === 'microvm') {
    const inner = cmd === process.execPath ? 'node' : cmd;
    // sh -c tek argv alır; argümanları tek tırnakla kapla ki testCmd içindeki
    // çift tırnaklar kabuk tarafından yorumlanmasın.
    const quote = (value) => "'" + String(value).replace(/'/g, "'\\''") + "'";
    const line = [inner, ...argv].map(quote).join(' ');
    const guestTimeout = Math.max(5, Math.ceil(timeoutMs / 1000)) + 's';
    file = 'msb';
    args = [
      'run', IMAGE, '--no-tty', '--no-net', '-n', name, '-m', '512M', '-c', '2',
      '--timeout', guestTimeout, '-v', cwd + ':/work',
      '--', 'sh', '-c', 'cd /work && ' + line,
    ];
  }
  return new Promise((resolve) => {
    const out = [];
    const err = [];
    let outSize = 0;
    let errSize = 0;
    let settled = false;
    let timedOut = false;
    let note = '';
    let timer = null;
    let child = null;
    const cleanSandbox = () => {
      if (mode !== 'microvm') return;
      try { spawnSync('msb', ['rm', '-f', name], { stdio: 'ignore', timeout: 10000 }); } catch {}
    };
    const finish = (status, extra = '') => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      cleanSandbox();
      const timeoutNote = timedOut ? '\nzaman aşımı (' + timeoutMs + ' ms); süreç sonlandırıldı' : '';
      resolve({
        status,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8') + note + timeoutNote + extra,
        ok: status === 0 && !timedOut,
        timedOut,
        sandbox: mode,
      });
    };
    const stop = () => {
      if (mode === 'docker') {
        try { spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore', timeout: 10000 }); } catch {}
      }
      cleanSandbox();
      try { if (child) child.kill('SIGKILL'); } catch {}
    };
    child = spawn(file, args, { cwd: mode === 'none' ? cwd : undefined, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (chunk) => {
      outSize += chunk.length;
      if (outSize > MAX_OUT) { note = '\nçıktı sınırı aşıldı'; stop(); finish(null); return; }
      out.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      if (errSize > MAX_ERR) return;
      errSize += chunk.length;
      err.push(chunk);
    });
    child.on('error', (error) => finish(null, '\n' + error.message));
    child.on('close', (status) => finish(status));
    if (timeoutMs) {
      timer = setTimeout(() => {
        timedOut = true;
        stop();
      }, timeoutMs);
    }
  });
}
