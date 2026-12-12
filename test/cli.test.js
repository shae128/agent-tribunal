import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmp, gitRepo, gitLog, plannerAnswer, review, decisions, ruling, plan } from './helpers.js';
import { parseArgs } from '../src/cli.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, 'fixtures', 'bin');
const TRIBUNAL = join(HERE, '..', 'bin', 'tribunal.js');

function cli(args, { cwd, fake }) {
  const env = {
    ...process.env, HOME: fake, FAKE_DIR: fake, XDG_CONFIG_HOME: join(fake, 'cfg'),
    TRIBUNAL_CLAUDE_BIN: join(BIN, 'claude'), TRIBUNAL_CODEX_BIN: join(BIN, 'codex'), TRIBUNAL_AGY_BIN: join(BIN, 'agy'),
  };
  return spawnSync(process.execPath, [TRIBUNAL, ...args], { cwd, env, encoding: 'utf8' });
}

test('parseArgs', () => {
  assert.deepEqual(parseArgs(['run', 'x', '--reviewer', 'agy', '--max-rounds=3', '--no-commit']), {
    _: ['run', 'x'], flags: { reviewer: 'agy', 'max-rounds': '3', 'no-commit': true },
  });
});

test('cli: init, full headless run with claude / agy / codex mocks, status', () => {
  const repo = gitRepo();
  const fake = tmp();
  writeFileSync(join(fake, 'scenario.json'), JSON.stringify({
    planner: [
      plannerAnswer(),
      plannerAnswer({ planText: plan('Add subtract', 'Revised.'), decisionsText: decisions(1, { 'F1.1': 'accepted', 'F1.2': 'rejected' }) }),
    ],
    reviewer: [
      review(1, { verdict: 'revise', findings: [{ id: 'F1.1', sev: 'major' }, { id: 'F1.2', sev: 'major' }] }),
      review(2, { statuses: { 'F1.1': 'Fixed' } }),
    ],
    arbiter: [ruling({ 'F1.2': 'overturn' })],
  }));
  const init = cli(['init', 'demo', '--brief-text', 'Add subtract to app.js'], { cwd: repo, fake });
  assert.equal(init.status, 0, init.stderr);
  const r = cli(['run', 'demo'], { cwd: repo, fake });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /status:  approved/);
  assert.match(r.stdout, /roles:   planner=claude  reviewer=agy  arbiter=codex/);
  const calls = readFileSync(join(fake, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(calls.map((c) => `${c.role}:${c.flavor}`), [
    'planner:claude', 'reviewer:agy', 'planner:claude', 'arbiter:codex', 'reviewer:agy',
  ]);
  const agyCall = calls.find((c) => c.flavor === 'agy');
  assert.ok(agyCall.args.includes('--settings'));
  assert.notEqual(agyCall.cwd, repo, 'agy ran in a snapshot');
  assert.ok(calls.find((c) => c.flavor === 'codex').args.includes('read-only'));
  assert.deepEqual(gitLog(repo).slice(0, 5), [
    'tribunal(demo): review 2 (agy)',
    'tribunal(demo): arbiter rulings on review 1 (codex)',
    'tribunal(demo): plan r2 (claude)',
    'tribunal(demo): review 1 (agy)',
    'tribunal(demo): plan r1 (claude)',
  ]);
  const st = cli(['status', 'demo'], { cwd: repo, fake });
  assert.match(st.stdout, /review 1 \(agy\): revise; 0 blocker, 2 major/);
});

test('cli: usage errors exit 1; bad agent name rejected', () => {
  const repo = gitRepo();
  const fake = tmp();
  assert.equal(cli(['run'], { cwd: repo, fake }).status, 1);
  assert.equal(cli(['init', 'demo', '--brief-text', 'x'], { cwd: repo, fake }).status, 0);
  const bad = cli(['run', 'demo', '--reviewer', 'gemini'], { cwd: repo, fake });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /reviewer: "gemini" is not one of claude, codex, agy/);
  assert.equal(cli(['init', 'demo'], { cwd: repo, fake }).status, 1, 'topic exists');
});

test('plugin copies of the skill are in sync with skill/SKILL.md', () => {
  const r = spawnSync(process.execPath, [join(HERE, '..', 'scripts', 'sync-plugins.js'), '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + ' (run: node scripts/sync-plugins.js)');
});

test('package and plugin manifests carry the same version', () => {
  const j = (p) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
  const v = j('package.json').version;
  assert.equal(j('.claude-plugin/marketplace.json').metadata.version, v);
  for (const p of ['plugins/claude/.claude-plugin/plugin.json', 'plugins/codex/.codex-plugin/plugin.json', 'plugins/agy/plugin.json']) {
    assert.equal(j(p).version, v, p);
  }
});
