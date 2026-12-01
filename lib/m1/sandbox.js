// Gate komutlarını kısıtlı Docker konteynerinde, Microsandbox mikroVM'inde ya da
// yalnız operatör açıkça isterse yerelde async çalıştırır.
// Mod seçimi GATE_SANDBOX=auto|docker|microvm|none (varsayılan auto): her backend
// aday kodu koşmadan önce kısa bir canary ile izolasyon sözleşmesini kanıtlar.
// auto yalnız kanıtlanmış mikroVM/docker backend'ini seçer; ikisi de kanıtlanamazsa
// seçim ok:false döner ve gate 'sandbox-untrusted' ile kapanır — aday kodu asla
// 'none'a düşmez. 'none' yalnız GATE_SANDBOX=none ile açık operatör tercihidir.
// Probe'lar asenkron koşar (tek uçuş promise moda göre önbelleklenir); hub'ın
// olay döngüsü probe boyunca serbest kalır.
// Docker kısıtları: ağ yok, tüm yetenekler düşük, yeni yetki yok, salt-okunur kök,
// 512 MB bellek, 128 pid; yalnız gate worktree'si /work olarak bağlanır.
// microVM: --no-net, --security restricted, uid/gid 1000, 512 MB, 2 cpu; yalnız
// gate worktree'si uid=1000,gid=1000 eşlemesiyle /work olarak bağlanır.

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
let selectionPromise = null;

function rand() {
  return Math.random().toString(36).slice(2, 8);
}

function shellQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

function short(text, size = 160) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > size ? value.slice(-size) : value;
}

function probeText(result) {
  return String(result.stdout || '') + String(result.stderr || '');
}

// Async süreç: probe boyunca olay döngüsünü bloke etmez; süre aşımında SIGKILL.
function runProcess(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    const out = [];
    const err = [];
    let outSize = 0;
    let errSize = 0;
    let settled = false;
    let timedOut = false;
    let child = null;
    let timer = null;
    const finish = (status, extra = '') => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({
        status,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8') + extra,
        timedOut,
      });
    };
    try {
      child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      finish(null, '\n' + error.message);
      return;
    }
    child.stdout.on('data', (chunk) => {
      if (outSize > MAX_OUT) return;
      outSize += chunk.length;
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
        try { if (child) child.kill('SIGKILL'); } catch {}
      }, timeoutMs);
    }
  });
}

async function binaryReady(cmd, args) {
  return (await runProcess(cmd, args, 5000)).status === 0;
}

// Sızıntı kazanır: CANARY_UP önce aranır; DOWN yalnız çıkış 0 ise kabul edilir.
function canaryVerdict(result, mode) {
  const text = probeText(result);
  const up = /CANARY_UP:(\S+)/.exec(text);
  if (up) return { mode, ok: false, status: 'untrusted', reason: 'ağ açık: ' + up[1] };
  if (result.status === 0 && /CANARY_DOWN/.test(text)) {
    return { mode, ok: true, status: 'ok', reason: 'ağ kapalı, canary düştü' };
  }
  return {
    mode,
    ok: false,
    status: 'untrusted',
    reason: 'canary kanıtlanamadı: ' + short(text || 'çıktı yok'),
  };
}

async function probeDocker() {
  if (!(await binaryReady('docker', ['--version']))) {
    return { mode: 'docker', ok: false, status: 'yok', reason: 'docker yok' };
  }
  if ((await runProcess('docker', ['info'], 5000)).status !== 0) {
    return { mode: 'docker', ok: false, status: 'untrusted', reason: 'docker daemon yok' };
  }
  if ((await runProcess('docker', ['image', 'inspect', IMAGE], 5000)).status !== 0) {
    return { mode: 'docker', ok: false, status: 'untrusted', reason: 'imaj yok: ' + IMAGE };
  }
  const name = 'agent-room-probe-' + process.pid + '-' + rand();
  try {
    const run = await runProcess('docker', [
      'run', '--rm', '--name', name, '--network', 'none', '--cap-drop', 'ALL',
      IMAGE, 'node', '-e', CANARY,
    ], 30000);
    return canaryVerdict(run, 'docker');
  } finally {
    await runProcess('docker', ['rm', '-f', name], 10000);
  }
}

function microvmVerdict(result) {
  const verdict = canaryVerdict(result, 'microvm');
  if (!verdict.ok) return verdict;
  const uid = /CANARY_UID=(\d+)/.exec(probeText(result));
  if (!uid) return { mode: 'microvm', ok: false, status: 'untrusted', reason: 'guest uid kanıtlanamadı' };
  if (uid[1] === '0') return { mode: 'microvm', ok: false, status: 'untrusted', reason: 'guest root (uid 0)' };
  return { ...verdict, uid: Number(uid[1]) };
}

async function probeMicrovm() {
  if (!(await binaryReady('msb', ['--version']))) {
    return { mode: 'microvm', ok: false, status: 'yok', reason: 'msb yok' };
  }
  const name = 'agent-room-probe-' + process.pid + '-' + rand();
  try {
    const guest = 'echo CANARY_UID=$(id -u); node -e ' + shellQuote(CANARY);
    const run = await runProcess('msb', [
      'run', IMAGE, '--no-tty', '--no-net', '--security', 'restricted', '-u', '1000:1000',
      '-n', name, '--timeout', '20s', '--', 'sh', '-c', guest,
    ], 45000);
    return microvmVerdict(run);
  } finally {
    await runProcess('msb', ['rm', '-f', name], 10000);
  }
}

// İzolasyon sözleşmesini canary ile kanıtlar; uçuş halindeki promise moda göre
// önbelleklenir, böylece eşzamanlı çağıranlar tek probe'u paylaşır.
export function probeSandbox(mode) {
  if (mode !== 'docker' && mode !== 'microvm' && mode !== 'none') {
    return Promise.resolve({ mode: String(mode), ok: false, status: 'yok', reason: 'bilinmeyen mod' });
  }
  if (!PROBES.has(mode)) {
    PROBES.set(mode, (async () => {
      let result;
      if (mode === 'docker') result = await probeDocker();
      else if (mode === 'microvm') result = await probeMicrovm();
      else result = { mode: 'none', ok: true, status: 'ok', reason: 'sanboxsuz' };
      const clean = result.status === 'ok' && mode !== 'none';
      console.log('[gate] sandbox-probe ' + mode + '=' + result.status +
        (clean ? '' : ' (' + result.reason + ')'));
      return result;
    })());
  }
  return PROBES.get(mode);
}

// auto: mikroVM → docker sırasıyla ilk kanıtlanmış backend; ikisi de yoksa
// fail-closed (none'a düşmez). explicit: yalnız o backend; probe düşerse ok:false.
async function selectSandbox() {
  const requested = String(process.env.GATE_SANDBOX || 'auto').trim().toLowerCase();
  if (requested === 'none') {
    console.log('[gate] sandbox otomatik seçim: none (sanboxsuz, explicit)');
    return { mode: 'none', ok: true, reason: 'sanboxsuz' };
  }
  if (requested === 'docker' || requested === 'microvm') {
    const probe = await probeSandbox(requested);
    console.log('[gate] sandbox seçim: ' + requested +
      (probe.ok ? ' (probe ok)' : ' (güvenilmez: ' + probe.reason + ')'));
    return { mode: requested, ok: probe.ok, reason: probe.reason };
  }
  for (const mode of ['microvm', 'docker']) {
    const probe = await probeSandbox(mode);
    if (probe.ok) {
      console.log('[gate] sandbox otomatik seçim: ' + mode);
      return { mode, ok: true, reason: 'probe ok' };
    }
  }
  const reason = 'doğrulanmış backend yok; explicit GATE_SANDBOX=none gerekli';
  console.log('[gate] sandbox otomatik seçim: fail-closed (' + reason + ')');
  return { mode: 'none', ok: false, reason };
}

export function sandboxSelection() {
  if (!selectionPromise) selectionPromise = selectSandbox();
  return selectionPromise;
}

export async function sandboxMode() {
  return (await sandboxSelection()).mode;
}

// tek komut çalıştırır; { status, stdout, stderr, ok } döner. Zaman aşımında
// konteyner/sandbox (docker 'docker rm -f', microvm 'msb rm -f') sonlandırılır
// ve stderr'e not düşülür.
export async function runGuarded(cmd, argv, { cwd, timeoutMs = 60000 } = {}) {
  const state = await sandboxSelection();
  const mode = state.mode;
  const label = [cmd, ...argv].join(' ');
  if (!state.ok) {
    console.log('[gate] sandbox-untrusted test=' + label + ' (' + state.reason + ')');
    return {
      status: null,
      stdout: '',
      stderr: 'sandbox-untrusted: ' + state.reason,
      ok: false,
      timedOut: false,
      sandbox: mode,
    };
  }
  console.log('[gate] sandbox=' + mode + ' test=' + label);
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
    const line = [inner, ...argv].map(shellQuote).join(' ');
    const guestTimeout = Math.max(5, Math.ceil(timeoutMs / 1000)) + 's';
    file = 'msb';
    args = [
      'run', IMAGE, '--no-tty', '--no-net', '--security', 'restricted', '-u', '1000:1000',
      '-n', name, '-m', '512M', '-c', '2', '--timeout', guestTimeout,
      '-v', cwd + ':/work:uid=1000,gid=1000',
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
