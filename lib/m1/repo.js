// Git işlemleri: oda reposu (bare + work tree), Gate ve tek merger.
// M1: tek kuyruk, tek merger, yalnız --ff-only; main'e asla force push yok.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
export function gateAndMerge(repo, { candidateId, baseSha, files }) {
  const current = mainSha(repo);
  if (!hasSha(repo, baseSha)) return { ok: false, reason: 'base-missing' };
  if (!isAncestor(repo, baseSha, current)) return { ok: false, reason: 'base-not-ancestor' };
  for (const file of Object.keys(files)) {
    if (!/^(objects|reports)\//.test(file)) return { ok: false, reason: 'path-not-allowed' };
  }
  const dir = path.join(path.dirname(repo.bare), 'gate', candidateId);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const branch = 'cand/' + candidateId;
  try {
    git(['-C', repo.bare, 'branch', '-D', branch]);
  } catch {}
  git(['-C', repo.bare, 'worktree', 'add', '-b', branch, dir, current]);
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
    const build = run(process.execPath, ['scripts/build-scene.mjs'], dir);
    if (!build.ok) {
      return { ok: false, reason: 'manifest-failed', baseSha: current, output: build.output };
    }
    const tests = run(process.execPath, ['--test'], dir);
    if (!tests.ok) {
      return { ok: false, reason: 'tests-failed', baseSha: current, output: tests.output };
    }
    git(['-C', dir, 'add', '-A']);
    git(['-C', dir, 'commit', '-m', 'merge: ' + candidateId]);
    const sha = git(['-C', dir, 'rev-parse', 'HEAD']).trim();
    git(['-C', repo.work, 'fetch', '--no-tags', 'origin', branch]);
    git(['-C', repo.work, 'merge', '--ff-only', 'FETCH_HEAD']);
    git(['-C', repo.work, 'push', 'origin', 'main']);
    return { ok: true, sha, baseSha: current, tests: parseTests(tests.output) };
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
