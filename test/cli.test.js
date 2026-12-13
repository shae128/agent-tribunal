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

test('cli: -v, --version and version print the package version', () => {
  const version = JSON.parse(readFileSync(join(HERE, '..', 'package.json'), 'utf8')).version;
  const fake = tmp();
  for (const args of [['-v'], ['--version'], ['version'], ['status', '--version']]) {
    const r = cli(args, { cwd: fake, fake });
    assert.equal(r.status, 0, args.join(' '));
    assert.equal(r.stdout, `tribunal ${version}\n`);
  }
});

test('cli: every command has its own help, by --help, -h or "help <command>"', () => {
  const fake = tmp();
  for (const cmd of ['init', 'run', 'status', 'answer', 'doctor']) {
    for (const args of [[cmd, '--help'], [cmd, '-h'], ['help', cmd], [cmd, 'some-topic', '-h']]) {
      const r = cli(args, { cwd: fake, fake });
      assert.equal(r.status, 0, args.join(' '));
      assert.match(r.stdout, new RegExp(`^tribunal ${cmd}: `), args.join(' '));
      assert.match(r.stdout, /\nUsage\n/);
    }
  }
  const run = cli(['run', '--help'], { cwd: fake, fake }).stdout;
  for (const flag of ['--planner', '--reviewer-model', '--max-rounds', '--confirm-go', '--timeout', '--no-commit']) assert.ok(run.includes(flag), flag);
  assert.match(cli(['init', '-h'], { cwd: fake, fake }).stdout, /What is a topic\?/);
  const main = cli(['--help'], { cwd: fake, fake });
  assert.match(main.stdout, /What is a topic\?/);
  assert.match(main.stdout, /tribunal <command> --help/);
  assert.equal(cli([], { cwd: fake, fake }).stdout, main.stdout);
});

test('cli: a missing or unknown topic explains topics and lists the ones that exist', () => {
  const repo = gitRepo();
  const fake = tmp();
  assert.equal(cli(['init', 'billing-retries', '--brief-text', 'Retry payments.'], { cwd: repo, fake }).status, 0);

  const missing = cli(['run'], { cwd: repo, fake });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /needs a topic/);
  assert.match(missing.stderr, /What is a topic\?/);
  assert.match(missing.stderr, /billing-retries {2}ready/);

  const typo = cli(['status', 'billing-retry'], { cwd: repo, fake });
  assert.equal(typo.status, 1);
  assert.match(typo.stderr, /No topic "billing-retry".*Did you mean "billing-retries"\?/);

  const list = cli(['status'], { cwd: repo, fake });
  assert.equal(list.status, 0);
  assert.match(list.stdout, /Topics in docs\/plans\/:\n {2}billing-retries/);

  assert.match(cli(['init', 'has space'], { cwd: repo, fake }).stderr, /not a valid topic name/);
});

test('cli: unknown commands and options suggest the right one; extra words are refused', () => {
  const fake = tmp();
  const cmd = cli(['stauts'], { cwd: fake, fake });
  assert.equal(cmd.status, 1);
  assert.match(cmd.stderr, /Did you mean "tribunal status"\?/);
  const opt = cli(['run', 'x', '--reviwer', 'agy'], { cwd: fake, fake });
  assert.equal(opt.status, 1);
  assert.match(opt.stderr, /no option --reviwer\. Did you mean --reviewer\?/);
  assert.match(cli(['status', 'x', '--planner', 'claude'], { cwd: fake, fake }).stderr, /"tribunal status" has no option --planner/);
  assert.match(cli(['init', 'my', 'plan'], { cwd: fake, fake }).stderr, /Too many arguments.*plan/);
  assert.match(cli(['run', 'x', '-x'], { cwd: fake, fake }).stderr, /Unknown option -x/);
  assert.match(cli(['run', 'x', '--reviewer'], { cwd: fake, fake }).stderr, /--reviewer needs a value, e\.g\. --reviewer agy/);
});

test('cli: implement builds an approved plan with codex, agy reviews, then status shows it', () => {
  const repo = gitRepo();
  const fake = tmp();
  const devReport = '## Summary\nAdded subtract.\n\n## Files changed\n- sub.js\n\n## Tests\n- none\n\n## Deviations from the plan\nnone\n';
  writeFileSync(join(fake, 'scenario.json'), JSON.stringify({
    planner: [plannerAnswer()],
    reviewer: [review(1), review(1)],
    developer: [{ write: { 'sub.js': 'export const sub = (a, b) => a - b;\n' }, report: devReport }],
  }));
  assert.equal(cli(['init', 'demo', '--brief-text', 'Add subtract'], { cwd: repo, fake }).status, 0);
  const before = cli(['implement', 'demo'], { cwd: repo, fake });
  assert.equal(before.status, 1);
  assert.match(before.stderr, /not approved/);
  const r = cli(['run', 'demo', '--planner', 'claude', '--reviewer', 'agy', '--arbiter', 'codex'], { cwd: repo, fake });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(readFileSync(join(repo, 'docs/plans/demo/tribunal.json'), 'utf8'), /developer/);

  const im = cli(['implement', 'demo', '--developer', 'codex'], { cwd: repo, fake });
  assert.equal(im.status, 0, im.stderr);
  assert.match(im.stderr, /test command: {2}none/);
  assert.match(im.stdout, /implement: done {3}1\/1 steps done {3}branch tribunal\/demo/);
  assert.match(im.stdout, /agent: {3}developer codex/);
  assert.match(im.stderr, /git merge tribunal\/demo/);
  const calls = readFileSync(join(fake, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const dev = calls.find((c) => c.role === 'developer');
  assert.equal(dev.flavor, 'codex');
  assert.ok(dev.args.includes('workspace-write'), 'the developer gets write access');
  const codeReview = calls.filter((c) => c.role === 'reviewer').at(-1);
  assert.equal(codeReview.flavor, 'agy');
  assert.ok(codeReview.args.includes('--settings'), 'the code reviewer stays read-only');
  assert.match(codeReview.promptHead, /CODE REVIEWER/);

  const list = cli(['status'], { cwd: repo, fake });
  assert.match(list.stdout, /demo +implemented/);
  const st = cli(['status', 'demo'], { cwd: repo, fake });
  assert.match(st.stdout, /implement: done/);
  assert.match(st.stdout, /worktree: .*demo/);
});

test('cli: implement help and option checks', () => {
  const repo = gitRepo();
  const fake = tmp();
  const h = cli(['implement', '--help'], { cwd: repo, fake });
  assert.equal(h.status, 0);
  assert.match(h.stdout, /tribunal implement <topic> \[options\]/);
  assert.match(h.stdout, /Nothing is pushed or merged/);
  const typo = cli(['implement', 'demo', '--develper', 'codex'], { cwd: repo, fake });
  assert.equal(typo.status, 1);
  assert.match(typo.stderr, /Did you mean --developer\?/);
  assert.equal(cli(['init', 'demo', '--brief-text', 'x'], { cwd: repo, fake }).status, 0);
  const bad = cli(['implement', 'demo', '--through', 'two'], { cwd: repo, fake });
  assert.equal(bad.status, 1);
});
