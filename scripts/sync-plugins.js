#!/usr/bin/env node
// Copies skill/SKILL.md into each plugin folder (plugins must be self-contained when installed).
// `node scripts/sync-plugins.js --check` exits 1 if any copy is stale.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(join(root, 'skill', 'SKILL.md'), 'utf8');
export const TARGETS = ['plugins/claude/skills/tribunal/SKILL.md', 'plugins/codex/skills/tribunal/SKILL.md', 'plugins/agy/skills/tribunal/SKILL.md'];
const check = process.argv.includes('--check');
let stale = 0;
for (const t of TARGETS) {
  const path = join(root, t);
  const current = existsSync(path) ? readFileSync(path, 'utf8') : null;
  if (current === source) continue;
  stale++;
  if (check) console.error(`stale: ${t}`);
  else {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, source);
    console.log(`wrote ${t}`);
  }
}
process.exit(check && stale ? 1 : 0);
