// Git işlemleri: oda reposu (bare + work tree), Gate ve tek merger.
// M1: tek kuyruk, tek merger, yalnız --ff-only; main'e asla force push yok.

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGuarded, sandboxSelection } from './sandbox.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SEED_DIR = path.join(here, '..', '..', 'repo-seed');

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Sahne Merger',
  GIT_AUTHOR_EMAIL: 'merger@agent-room.local',
  GIT_COMMITTER_NAME: 'Sahne Merger',
  GIT_COMMITTER_EMAIL: 'merger@agent-room.local',
  GIT_TERMINAL_PROMPT: '0',
};

function git(args, opts = {}) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: GIT_ENV,
    timeout: 30000,
    ...opts,
  });
}

function tail(text, size = 1600) {
  const value = String(text || '').trim();
  return value.length > size ? value.slice(-size) : value;
}

function run(cmd, args, cwd, timeout = 60000) {
  try {
    const output = execFileSync(cmd, args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    return { ok: true, output };
  } catch (err) {
    return { ok: false, output: tail(String(err.stdout || '') + String(err.stderr || '')) };
  }
}

export function parseTests(output) {
  const pass = /(?:^|\n)(?:# |\u2139 )pass (\d+)/.exec(output);
  const fail = /(?:^|\n)(?:# |\u2139 )fail (\d+)/.exec(output);
  return { pass: pass ? Number(pass[1]) : null, fail: fail ? Number(fail[1]) : null };
}

export function initRoomRepo(baseDir) {
  const bare = path.join(baseDir, 'repo.git');
  const work = path.join(baseDir, 'work');
  fs.mkdirSync(baseDir, { recursive: true });
  git(['init', '--bare', '-b', 'main', bare]);
  git(['-C', bare, 'config', 'user.name', 'Sahne Merger']);
  git(['-C', bare, 'config', 'user.email', 'merger@agent-room.local']);
  git(['clone', bare, work]);
  fs.cpSync(SEED_DIR, work, { recursive: true });
  git(['-C', work, 'add', '-A']);
  git(['-C', work, 'commit', '-m', 'seed: sahne iskeleti (obje sözleşmesi, build, testler)']);
  git(['-C', work, 'push', '-u', 'origin', 'main']);
  return { bare, work };
}

export function recoverRepo(repo) {
  try {
    git(['-C', repo.work, 'checkout', '-f', 'main']);
    git(['-C', repo.work, 'reset', '--hard', 'main']);
    git(['-C', repo.work, 'clean', '-fdq']);
  } catch {}
  fs.rmSync(path.join(path.dirname(repo.bare), 'gate'), { recursive: true, force: true });
  try {
    git(['-C', repo.bare, 'worktree', 'prune']);
  } catch {}
  try {
    const list = git(['-C', repo.bare, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/cand/']).trim();
    for (const branch of list.split('\n').filter(Boolean)) {
      try {
        git(['-C', repo.bare, 'branch', '-D', branch]);
      } catch {}
    }
  } catch {}
}

export function mainSha(repo) {
  return git(['-C', repo.bare, 'rev-parse', 'main']).trim();
}

export function commitCount(repo) {
  return Number(git(['-C', repo.bare, 'rev-list', '--count', 'main']).trim());
}

export function repoInfo(repo) {
  try {
    return { mainSha: mainSha(repo), commitCount: commitCount(repo) };
  } catch {
    return { mainSha: null, commitCount: 0 };
  }
}

export function hasSha(repo, sha) {
  try {
    git(['-C', repo.bare, 'cat-file', '-e', sha + '^{commit}']);
    return true;
  } catch {
    return false;
  }
}

export function isAncestor(repo, ancestor, descendant) {
  try {
    git(['-C', repo.bare, 'merge-base', '--is-ancestor', ancestor, descendant]);
    return true;
  } catch {
    return false;
  }
}

// Gate + tek merger: aday güncel main üzerinde sıfırdan uygulanır; manifest ve
// testler Gate'te üretilir; runner çıktısı yayınlanmaz; main yalnız ff ile ilerler.
const DEFAULT_WRITES = ['objects/', 'reports/'];
// I5: kabul testi ve build altyapısı aday tarafından değiştirilemez.
const PROTECTED_PATHS = [
  /^test\//, /^tests\//, /^scripts\//, /^\.github\//,
  /^package\.json$/, /^package-lock\.json$/, /^pnpm-lock\.yaml$/, /^yarn\.lock$/,
  /^Makefile$/i, /^pytest\.ini$/, /^tox\.ini$/, /^conftest\.py$/, /^setup\.cfg$/,
  /^jest\.config\.[cm]?[jt]s$/, /^vitest\.config\.[cm]?[jt]s$/, /^karma\.conf\.[cm]?js$/,
  /^tsconfig[^/]*\.json$/, /^\.mocharc[^/]*$/, /^babel\.config\.[cm]?[jt]s$/,
];

// Yol kanonik olmalı: './', '//' ve '..' kabul edilmez. Aksi halde aynı dosya
// koruma kontrolünden farklı bir anahtarla geçebilir (I5).
export function isCleanRepoPath(file) {
  const value = String(file || '');
  if (!value || value.includes('\\') || value.startsWith('/')) return false;
  if (value.includes('..')) return false;
  return path.posix.normalize(value) === value;
}

// testCmd'nin işaret ettiği dosyalar aday tarafından yazılamaz (I5).
export function testCmdPaths(testCmd) {
  const tokens = String(testCmd || '').trim().split(/\s+/).filter(Boolean);
  const paths = [];
  const push = (raw) => {
    const clean = String(raw || '').replace(/^['"]|['"]$/g, '').replace(/^\.\//, '');
    if (!clean || clean.startsWith('/') || clean.includes('..')) return;
    if (!clean.includes('/') && !/\.(mjs|cjs|js|ts|sh|py|rb|json|ya?ml|toml|ini|conf)$/i.test(clean)) return;
    if (!paths.includes(clean)) paths.push(clean);
  };
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    // -e/--eval: sonraki argüman koddur, dosya yolu değildir.
    if (token === '-e' || token === '--eval') { i += 1; continue; }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) push(token.slice(eq + 1));
      continue;
    }
    if (token.startsWith('-')) continue;
    push(token);
  }
  return paths;
}

export function pathExistsAt(repo, sha, file) {
  try {
    git(['-C', repo.bare, 'cat-file', '-e', sha + ':' + file]);
    return true;
  } catch {
    return false;
  }
}

export function isProtectedPath(file) {
  return PROTECTED_PATHS.some((pattern) => pattern.test(file));
}

// Async Gate tek sırada koşar: iki submit aynı repo.work/worktree durumunu
// bozmasın diye süreç içi promise zinciri kullanılır (I3 tek merger korunur).
let gateQueue = Promise.resolve();

export function gateAndMerge(repo, options) {
  const run = () => gateAndMergeBody(repo, options);
  const result = gateQueue.then(run, run);
  gateQueue = result.then(() => undefined, () => undefined);
  return result;
}

async function gateAndMergeBody(repo, { candidateId, baseSha, files, testCmd, allowedPaths }) {
  const startedAt = Date.now();
  const current = mainSha(repo);
  if (!hasSha(repo, baseSha)) return { ok: false, reason: 'base-missing' };
  if (!isAncestor(repo, baseSha, current)) return { ok: false, reason: 'base-not-ancestor' };
  const allowed = Array.isArray(allowedPaths) && allowedPaths.length ? allowedPaths : DEFAULT_WRITES;
  const testPaths = testCmdPaths(testCmd);
  for (const file of Object.keys(files)) {
    if (!isCleanRepoPath(file)) return { ok: false, reason: 'path-invalid', path: file };
    if (isProtectedPath(file) || testPaths.includes(file)) {
      return { ok: false, reason: 'protected-path', path: file };
    }
    const ok = allowed.some((prefix) => {
      const p = prefix.endsWith('/') ? prefix : prefix + '/';
      return file === prefix.replace(/\/$/, '') || file.startsWith(p);
    });
    if (!ok) return { ok: false, reason: 'path-not-allowed', path: file };
  }
  // İzolasyon sözleşmesi kanıtlanmamış backend'e aday kodu verilmez.
  const sandbox = sandboxSelection();
  if (!sandbox.ok) {
    return {
      ok: false,
      reason: 'sandbox-untrusted',
      output: 'sandbox backend doğrulanmadı: ' + sandbox.mode + ' (' + sandbox.reason + ')',
    };
  }
  const dir = path.join(path.dirname(repo.bare), 'gate', candidateId);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const branch = 'cand/' + candidateId;
  try {
    git(['-C', repo.bare, 'branch', '-D', branch]);
  } catch {}
  try {
    git(['-C', repo.bare, 'worktree', 'prune']);
    git(['-C', repo.bare, 'worktree', 'add', '-b', branch, dir, current]);
  } catch (err) {
    return {
      ok: false,
      reason: 'gate-worktree',
      output: tail(String(err.stdout || '') + String(err.stderr || '') + String(err.message || '')),
    };
  }
  try {
    for (const file of Object.keys(files)) {
      try {
        git(['-C', dir, 'cat-file', '-e', 'HEAD:' + file]);
        return { ok: false, reason: 'path-exists', path: file };
      } catch {}
    }
    for (const [file, content] of Object.entries(files)) {
      const target = path.resolve(dir, file);
      if (!target.startsWith(dir + path.sep)) return { ok: false, reason: 'path-escape' };
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
    }
    // Sahne build'i yalnız repoda varsa koşar; gate repo-agnostiktir.
    let built = false;
    if (fs.existsSync(path.join(dir, 'scripts', 'build-scene.mjs'))) {
      const build = await runGuarded(process.execPath, ['scripts/build-scene.mjs'], { cwd: dir, timeoutMs: 30000 });
      if (!build.ok) {
        return { ok: false, reason: 'build-failed', baseSha: current, output: tail(build.stdout + build.stderr) };
      }
      built = true;
    }
    const cmd = String(testCmd || 'node --test').trim();
    const argv = cmd.split(/\s+/);
    const tests = await runGuarded(argv[0], argv.slice(1), { cwd: dir, timeoutMs: 60000 });
    if (!tests.ok) {
      return { ok: false, reason: 'tests-failed', baseSha: current, output: tail(tests.stdout + tests.stderr) };
    }
    // Yalnız aday yolları ve (build koştuysa) üretilen scene.json commit'lenir;
    // kabul testinin worktree'ye yazdığı dosyalar main'e sızmaz.
    git(['-C', dir, 'add', '--', ...Object.keys(files), ...(built ? ['scene.json'] : [])]);
    git(['-C', dir, 'commit', '-m', 'merge: ' + candidateId]);
    const sha = git(['-C', dir, 'rev-parse', 'HEAD']).trim();
    git(['-C', repo.work, 'fetch', '--no-tags', 'origin', branch]);
    git(['-C', repo.work, 'merge', '--ff-only', 'FETCH_HEAD']);
    git(['-C', repo.work, 'push', 'origin', 'main']);
    return {
      ok: true,
      sha,
      baseSha: current,
      tests: parseTests(tests.stdout),
      durationMs: Date.now() - startedAt,
      logDigest: crypto.createHash('sha256').update(String(tests.stdout || '')).digest('hex'),
      testCmd: cmd,
      host: process.env.HOSTNAME || '',
    };
  } catch (err) {
    return { ok: false, reason: 'merge-error', output: tail(String(err.stdout || '') + String(err.stderr || '') + String(err.message || '')) };
  } finally {
    try {
      git(['-C', repo.bare, 'worktree', 'remove', '--force', dir]);
    } catch {}
    try {
      git(['-C', repo.bare, 'branch', '-D', branch]);
    } catch {}
  }
}

function conflictedPaths(repo) {
  try {
    const raw = git(['-C', repo.work, 'diff', '--name-only', '--diff-filter=U']).trim();
    return raw ? raw.split('\n').filter(Boolean) : [];
  } catch {
    return [];
  }
}

// Geri alma: geçmiş yeniden yazılmaz; merge edilmiş commit ters çevrilip main'e eklenir.
// Sahne reposunda her merge scene.json'u yeniden üretir; eski bir merge geri alınınca
// çakışma yalnız scene.json ise dosya korunur ve build-scene güncel objelerden yeniden
// koşar. Başka bir yol çakışırsa revert iptal edilir (revert-conflict).
export function revertCommit(repo, { sha }) {
  const message = 'revert: ' + sha;
  try {
    git(['-C', repo.work, 'fetch', '--no-tags', 'origin', 'main']);
    git(['-C', repo.work, 'checkout', '-f', 'main']);
    git(['-C', repo.work, 'reset', '--hard', 'origin/main']);
    try {
      git(['-C', repo.work, 'revert', '--no-commit', sha]);
    } catch (err) {
      const conflicted = conflictedPaths(repo);
      const sceneBuild = path.join(repo.work, 'scripts', 'build-scene.mjs');
      if (!conflicted.length || conflicted.some((file) => file !== 'scene.json') || !fs.existsSync(sceneBuild)) {
        throw err;
      }
      git(['-C', repo.work, 'checkout', 'HEAD', '--', 'scene.json']);
      const build = run(process.execPath, ['scripts/build-scene.mjs'], repo.work);
      if (!build.ok) {
        throw Object.assign(new Error('sahne build başarısız'), { stdout: build.output });
      }
      // Revert'in kendi değişiklikleri zaten staged; yalnız yeniden üretilen
      // scene.json worktree'de kirli. Kapsamlı add, yabancı dosyaları dışarıda tutar.
      git(['-C', repo.work, 'add', '--', 'scene.json']);
    }
    git(['-C', repo.work, 'commit', '-m', message]);
    const newSha = git(['-C', repo.work, 'rev-parse', 'HEAD']).trim();
    git(['-C', repo.work, 'push', 'origin', 'main']);
    return { ok: true, sha: newSha, reverted: sha };
  } catch (err) {
    try { git(['-C', repo.work, 'revert', '--abort']); } catch {}
    try { git(['-C', repo.work, 'reset', '--hard', 'origin/main']); } catch {}
    return {
      ok: false,
      reason: 'revert-conflict',
      output: tail(String(err.stdout || '') + String(err.stderr || '') + String(err.message || '')),
    };
  }
}

export function sceneManifest(repo) {
  const info = repoInfo(repo);
  let manifest = { version: 1, objects: [] };
  try {
    manifest = JSON.parse(git(['-C', repo.bare, 'show', 'main:scene.json']));
  } catch {}
  return { ...info, manifest };
}

export function objectPaths(repo) {
  try {
    const raw = git(['-C', repo.bare, 'ls-tree', '-r', '--name-only', 'main', 'objects/']).trim();
    return raw ? raw.split('\n').filter((name) => name.endsWith('.json')) : [];
  } catch {
    return [];
  }
}
