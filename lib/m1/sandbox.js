// Gate komutlarını kısıtlı Docker konteynerinde ya da yerelde async çalıştırır.
// Mod seçimi GATE_SANDBOX=auto|docker|none (varsayılan auto): auto, docker
// daemon'ı ayaktaysa ve node:22-alpine imajı çözülebiliyorsa docker'a düşer.
// Kısıtlar: ağ yok, tüm yetenekler düşük, yeni yetki yok, salt-okunur kök,
// 512 MB bellek, 128 pid; yalnız gate worktree'si /work olarak bağlanır.

import { spawn, spawnSync } from 'node:child_process';

const IMAGE = 'node:22-alpine';
const MAX_OUT = 8 * 1024 * 1024;
const MAX_ERR = 64 * 1024;
let detected = null;

function dockerReady() {
  try {
    const info = spawnSync('docker', ['info'], { stdio: ['ignore', 'ignore', 'ignore'], timeout: 5000 });
    if (info.status !== 0) return false;
    const image = spawnSync('docker', ['image', 'inspect', IMAGE], { stdio: ['ignore', 'ignore', 'ignore'], timeout: 5000 });
    return image.status === 0;
  } catch {
    return false;
  }
}

// Mod her çağrıda env'den okunur; auto algılaması süreç içinde bir kez önbelleklenir.
export function sandboxMode() {
  const requested = String(process.env.GATE_SANDBOX || 'auto').trim().toLowerCase();
  if (requested === 'docker' || requested === 'none') return requested;
  if (detected === null) {
    detected = dockerReady() ? 'docker' : 'none';
    console.log('[gate] sandbox otomatik seçim: ' + detected);
  }
  return detected;
}

// tek komut çalıştırır; { status, stdout, stderr, ok } döner. Zaman aşımında
// konteyner (docker modunda 'docker rm -f') sonlandırılır ve stderr'e not düşülür.
export function runGuarded(cmd, argv, { cwd, timeoutMs = 60000 } = {}) {
  const mode = sandboxMode();
  const label = [cmd, ...argv].join(' ');
  console.log('[gate] sandbox=' + mode + ' test=' + label);
  const name = 'agent-room-gate-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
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
    const finish = (status, extra = '') => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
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
