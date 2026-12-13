import { execFileSync } from 'node:child_process';
import { mkdtempSync, cpSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

function git(cwd, args, opts = {}) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });
}

export function repoRoot(cwd) {
  try {
    return git(cwd, ['rev-parse', '--show-toplevel']).trim();
  } catch {
    return null;
  }
}

export function head(root) {
  try {
    return git(root, ['rev-parse', 'HEAD']).trim();
  } catch {
    return null;
  }
}

/** Commit only `path` (a folder or file). Returns the new sha, or null when nothing changed. Throws on git errors. */
// git refuses a pathspec that goes through a symlink, so name the real folder (a repo's docs/ may be a link).
const real = (path) => { try { return realpathSync(path); } catch { return path; } };

export function commitPath(root, path, message) {
  path = real(path);
  git(root, ['add', '-A', '--', path]);
  const staged = git(root, ['diff', '--cached', '--name-only', '--', path]).trim();
  if (!staged) return null;
  git(root, ['commit', '-q', '-m', message, '--', path]);
  return head(root);
}

export function diff(root, from, to, path) {
  path = real(path);
  return git(root, ['diff', from, to, '--', path], { maxBuffer: 64 * 1024 * 1024 });
}

/** Uncommitted changes outside `exceptPath`, as porcelain lines. */
export function dirtyOutside(root, exceptPath) {
  const rel = relative(root, exceptPath);
  return git(root, ['status', '--porcelain'])
    .split('\n')
    .filter((l) => l.trim() && !l.slice(3).startsWith(rel));
}

export function status(cwd) {
  return git(cwd, ['status', '--porcelain']);
}

/**
 * A throwaway worktree at HEAD with the current topic folder copied in, for agents that have no real
 * read-only mode. Returns { dir, cleanup(): string[] } where cleanup returns any changes the agent made.
 */
export function createSnapshot(root, topicDir) {
  const base = mkdtempSync(join(tmpdir(), 'tribunal-snap-'));
  const dir = join(base, 'repo');
  git(root, ['worktree', 'add', '--detach', '-q', dir, 'HEAD']);
  const rel = relative(root, topicDir);
  cpSync(topicDir, join(dir, rel), { recursive: true, filter: (src) => !src.includes('/.runs') });
  const before = status(dir);
  return {
    dir,
    cleanup() {
      let changes = [];
      try {
        const after = status(dir);
        if (after !== before) changes = after.split('\n').filter((l) => l.trim() && !before.includes(l)).map((l) => l.trim());
      } catch { /* report nothing */ }
      try { git(root, ['worktree', 'remove', '--force', dir]); } catch { /* fall through */ }
      rmSync(base, { recursive: true, force: true });
      try { git(root, ['worktree', 'prune']); } catch { /* ignore */ }
      return changes;
    },
  };
}
