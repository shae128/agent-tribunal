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

// ---------------------------------------------------------------- implement phase

/** Run git and return trimmed stdout. Throws on a non-zero exit. */
export function run(cwd, args) {
  return git(cwd, args, { maxBuffer: 64 * 1024 * 1024 }).trim();
}

export function realPath(path) {
  return real(path);
}

export function currentBranch(cwd) {
  try { return git(cwd, ['symbolic-ref', '-q', 'HEAD']).trim(); } catch { return null; }
}

export function branchExists(root, branch) {
  try { git(root, ['show-ref', '--verify', '-q', `refs/heads/${branch}`]); return true; } catch { return false; }
}

/** [{ path, head, branch }] from `git worktree list --porcelain`. */
export function worktrees(root) {
  const out = [];
  let cur = null;
  for (const line of git(root, ['worktree', 'list', '--porcelain']).split('\n')) {
    if (line.startsWith('worktree ')) { cur = { path: line.slice(9) }; out.push(cur); }
    else if (cur && line.startsWith('HEAD ')) cur.head = line.slice(5);
    else if (cur && line.startsWith('branch ')) cur.branch = line.slice(7);
  }
  return out;
}

export function addWorktree(root, path, branch) {
  git(root, ['worktree', 'add', '-q', '-b', branch, path, 'HEAD']);
}

export function removeWorktree(root, path, branch) {
  try { git(root, ['worktree', 'remove', '--force', path]); } catch { /* already gone */ }
  try { git(root, ['worktree', 'prune']); } catch { /* ignore */ }
  if (branch) try { git(root, ['branch', '-D', branch]); } catch { /* ignore */ }
}

/** Porcelain lines (untracked files listed one by one), limited to pathspecs. */
export function statusLines(cwd, pathspecs = []) {
  return git(cwd, ['status', '--porcelain', '--untracked-files=all', '--', ...pathspecs])
    .split('\n').filter((l) => l.trim());
}

/** Stage pathspecs and commit them with a message and a trailer line. Returns the sha, or null if nothing staged. */
export function commitStaged(cwd, pathspecs, message, trailer) {
  git(cwd, ['add', '-A', '--', ...pathspecs]);
  const staged = git(cwd, ['diff', '--cached', '--name-only']).trim();
  if (!staged) return null;
  const args = ['commit', '-q', '-m', message];
  if (trailer) args.push('-m', trailer);
  git(cwd, args);
  return head(cwd);
}

export function resetHard(cwd, sha) {
  git(cwd, ['reset', '-q', '--hard', sha]);
  git(cwd, ['clean', '-q', '-fd']);
}

export function commitInfo(cwd, sha) {
  const [parent, ...msg] = git(cwd, ['log', '-1', '--format=%P%n%B', sha]).split('\n');
  return { parents: parent.trim().split(' ').filter(Boolean), message: msg.join('\n') };
}
