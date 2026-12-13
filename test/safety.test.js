import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, validateConfig, DEFAULTS } from '../src/config.js';
import { assertSafePath } from '../src/paths.js';
import { initTopic, run, topicPaths, TribunalError, EXIT } from '../src/loop.js';
import * as git from '../src/git.js';
import { tmp, gitRepo, gitLog, plannerAnswer } from './helpers.js';

const AGENTS = ['claude', 'codex', 'agy'];
const withRole = (role, value) => ({ ...structuredClone(DEFAULTS), roles: { ...structuredClone(DEFAULTS.roles), [role]: value } });
const errs = (role, value) => validateConfig(withRole(role, value), AGENTS);

test('extraArgs: permission, tool and model flags are refused', () => {
  for (const arg of ['--dangerously-skip-permissions', '--sandbox=danger-full-access', '--permission-mode', '--approve-for-me',
    '--dangerously-bypass-approvals-and-sandbox', '--add-dir', '--profile']) {
    assert.equal(errs('reviewer', { agent: 'codex', extraArgs: [arg] }).length, 1, arg);
  }
  assert.match(errs('reviewer', { agent: 'claude', extraArgs: ['--model', 'x'] })[0], /use "reviewer": \{ "model"/);
  assert.match(errs('reviewer', { agent: 'claude', extraArgs: 'nope' })[0], /array of strings/);
});

test('extraArgs: codex -c only for the reasoning and verbosity keys; -p means --profile only for codex', () => {
  assert.deepEqual(errs('reviewer', { agent: 'codex', extraArgs: ['-c', 'model_reasoning_effort=high'] }), []);
  assert.deepEqual(errs('reviewer', { agent: 'codex', extraArgs: ['--config=model_verbosity=low'] }), []);
  assert.match(errs('reviewer', { agent: 'codex', extraArgs: ['-c', 'sandbox_mode=danger-full-access'] })[0], /cannot set Codex config "sandbox_mode"/);
  assert.match(errs('reviewer', { agent: 'codex', extraArgs: ['-c'] })[0], /needs key=value/);
  assert.equal(errs('reviewer', { agent: 'codex', extraArgs: ['-p', 'yolo'] }).length, 1);
  assert.deepEqual(errs('reviewer', { agent: 'agy', extraArgs: ['-p'] }), []);
});

test('config: plansDir must stay inside the repo; a model must be a non-empty name', () => {
  for (const plansDir of ['/abs/plans', '../plans', 'docs/../../x', '']) {
    assert.match(validateConfig({ ...structuredClone(DEFAULTS), plansDir }, AGENTS)[0], /plansDir/, plansDir);
  }
  assert.match(errs('arbiter', { agent: 'codex', model: ' ' })[0], /model must be a non-empty/);
});

test('loadConfig does not leak one call into the next', () => {
  const root = tmp();
  loadConfig({ root, flags: { reviewer: 'codex', reviewerModel: 'x' }, env: { HOME: root } });
  const fresh = loadConfig({ root, env: { HOME: root } });
  assert.equal(fresh.roles.reviewer.agent, DEFAULTS.roles.reviewer.agent);
  assert.equal(fresh.roles.reviewer.model, undefined);
});

test('paths: a symlink above the topic folder is fine inside the repo, refused when it leaves the repo', () => {
  const root = tmp();
  mkdirSync(join(root, 'documentation'));
  symlinkSync('documentation', join(root, 'docs'));
  assert.doesNotThrow(() => assertSafePath({ root, target: join(root, 'docs/plans/t/plan.md'), strictFrom: join(root, 'docs/plans/t') }));

  const outside = tmp();
  const root2 = tmp();
  symlinkSync(outside, join(root2, 'docs'));
  assert.throws(() => assertSafePath({ root: root2, target: join(root2, 'docs/plans/t/plan.md'), strictFrom: join(root2, 'docs/plans/t') }),
    (e) => e instanceof TribunalError && e.code === EXIT.usage && /outside/.test(e.message));
});

test('paths: nothing from the topic folder down may be a symlink', () => {
  const root = tmp();
  mkdirSync(join(root, 'docs/plans/t'), { recursive: true });
  mkdirSync(join(root, 'elsewhere'));
  symlinkSync(join(root, 'elsewhere'), join(root, 'docs/plans/t/.runs'));
  assert.throws(() => assertSafePath({ root, target: join(root, 'docs/plans/t/.runs/x.md'), strictFrom: join(root, 'docs/plans/t') }),
    (e) => e.code === EXIT.usage && /through a symlink/.test(e.message));
  assert.throws(() => assertSafePath({ root, target: '/etc/passwd' }), (e) => e.code === EXIT.usage);
});

test('a repo whose docs/ links to another folder in it works, commits included', async () => {
  const root = gitRepo();
  mkdirSync(join(root, 'documentation'));
  symlinkSync('documentation', join(root, 'docs'));
  const cfg = loadConfig({ root, flags: { planner: 'claude', reviewer: 'codex', arbiter: 'claude' }, env: { HOME: root } });
  initTopic({ root, cfg, topic: 'demo', brief: 'Add subtract.', git });
  assert.ok(existsSync(join(root, 'documentation/plans/demo/brief.md')));
  assert.equal(gitLog(root)[0], 'tribunal(demo): start');
});

test('agy as reviewer outside a git repo is refused instead of running unisolated', async () => {
  const root = tmp();
  const cfg = loadConfig({ root, flags: { planner: 'claude', reviewer: 'agy', arbiter: 'claude' }, env: { HOME: root } });
  cfg.commit = false;
  initTopic({ root, cfg, topic: 'demo', brief: 'Add subtract.', git, isRepo: false });
  const agent = async () => ({ ok: true, text: plannerAnswer(), durationMs: 1 });
  await assert.rejects(run({ root, topic: 'demo', cfg, deps: { runAgent: agent, log: () => {}, isRepo: false } }),
    (e) => e instanceof TribunalError && /requires a Git repository/.test(e.message));
  assert.ok(existsSync(topicPaths(root, cfg.plansDir, 'demo').planPath), 'the planner step before it still ran');
});
