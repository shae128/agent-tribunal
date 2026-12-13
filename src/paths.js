import { lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { EXIT, TribunalError } from './errors.js';

const inside = (base, path) => {
  const rel = relative(base, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

/** realpath of the deepest part of `path` that exists, with the missing rest appended. */
export function realpathOfExisting(path) {
  let head = resolve(path);
  const tail = [];
  for (;;) {
    try {
      return join(realpathSync(head), ...tail);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      let dangling = false;
      try { dangling = lstatSync(head).isSymbolicLink(); } catch { /* really missing */ }
      if (dangling) throw new TribunalError(`Refusing to write through a broken symlink: ${head}`, EXIT.usage);
      const parent = dirname(head);
      if (parent === head) return join(head, ...tail);
      tail.unshift(head.slice(parent.length).replace(/^[\\/]/, ''));
      head = parent;
    }
  }
}

/**
 * Refuse a file tribunal is about to write when it would land outside `root`, or when anything from
 * `strictFrom` down to the file is a symlink. Above `strictFrom` a symlink is allowed (a repo's `docs/` may link
 * to another folder in the same repo) as long as the real path still ends up inside the real `root`.
 */
export function assertSafePath({ root, target, strictFrom = root }) {
  const rootPath = resolve(root);
  const targetPath = resolve(target);
  const strictPath = resolve(strictFrom);
  if (!inside(rootPath, targetPath)) {
    throw new TribunalError(`Refusing to write outside ${rootPath}: ${targetPath}`, EXIT.usage);
  }
  if (!inside(realpathOfExisting(rootPath), realpathOfExisting(targetPath))) {
    throw new TribunalError(`Refusing to write ${targetPath}: a symlink takes it outside ${rootPath}`, EXIT.usage);
  }
  let current = strictPath;
  const parts = relative(strictPath, targetPath).split(sep).filter(Boolean);
  for (const part of [null, ...parts]) {
    if (part) current = join(current, part);
    let stat;
    try {
      stat = lstatSync(current);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    if (stat.isSymbolicLink()) throw new TribunalError(`Refusing to write through a symlink: ${current}`, EXIT.usage);
  }
}

/** Shorthand for the adapter call sites, where the folder itself is the strict root. */
export function assertNoSymlinkPath(dir, target) {
  assertSafePath({ root: dir, target, strictFrom: dir });
}
