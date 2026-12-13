import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadConfig } from '../src/config.js';
import { initTopic, topicPaths } from '../src/loop.js';
import {
  implement, findImplementation, answerInImplementation, implementationLines, implementationLabel, worktreeLocation,
} from '../src/implement.js';
import { parseRolloutSteps, validateDevReport } from '../src/validate.js';
import { runShell } from '../src/proc.js';
import { EXIT } from '../src/errors.js';
import * as git from '../src/git.js';
import { gitRepo, review, goRuling, ruling } from './helpers.js';

const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();

const planWith = (steps, questionsNote = '') => `# Plan: calculator

## Summary
Add functions to app.js. ${questionsNote}

## What exists today
app.js:1 exports add(a, b).

## Design
One function per step.

## Tests
A test per function.

## Risks and open questions
None.

## Phased rollout
${steps.map((s, i) => `${i + 1}. ${s}\n   More detail for step ${i + 1}.`).join('\n')}

\`\`\`
9. not a step (inside a code fence)
\`\`\`
`;

/** A repo with an approved, committed plan for topic "demo". */
function approved({ steps = ['Add subtract (S)', 'Add multiply (S)'], status = 'approved', questions = null } = {}) {
  const root = gitRepo();
  const cfg = loadConfig({ root, flags: { planner: 'claude', reviewer: 'codex', arbiter: 'agy' }, env: { HOME: root } });
  initTopic({ root, cfg, topic: 'demo', brief: 'Add calculator functions.', git, isRepo: true });
  const paths = topicPaths(root, cfg.plansDir, 'demo');
  writeFileSync(paths.planPath, planWith(steps));
  if (questions) writeFileSync(paths.questionsPath, questions);
  const st = JSON.parse(readFileSync(paths.statePath, 'utf8'));
  Object.assign(st, { status, next: 'done', round: 1, roles: { planner: 'claude', reviewer: 'codex', arbiter: 'agy' } });
  writeFileSync(paths.statePath, JSON.stringify(st));
  g(root, 'add', '-A');
  g(root, 'commit', '-q', '-m', 'approved plan');
  return { root, paths };
}

function config(root, { developer = 'codex', reviewer = 'claude', arbiter = 'agy' } = {}) {
  const cfg = loadConfig({ root, flags: { reviewer, arbiter, developer }, env: { HOME: root } });
  return cfg;
}

const roleOf = (p) => (/You are the DEVELOPER/.test(p) ? 'developer' : /You are the CODE REVIEWER/.test(p) ? 'reviewer' : 'arbiter');

/** Scripted agents. Developer items: (opts) => report text (may edit files in opts.cwd), or { fail }. */
function scripted(script) {
  const used = { developer: 0, reviewer: 0, arbiter: 0 };
  const calls = [];
  const fn = async (agent, opts) => {
    const role = roleOf(opts.prompt);
    const item = (script[role] || [])[used[role]++];
    calls.push({ agent, role, prompt: opts.prompt, cwd: opts.cwd, access: opts.access });
    if (item === undefined) return { ok: false, error: `no scripted answer for ${role}`, durationMs: 1 };
    if (item.fail) return { ok: false, error: item.fail, durationMs: 1 };
    if (item.throw) throw new Error(item.throw);
    return { ok: true, text: typeof item === 'function' ? item(opts) : item, durationMs: 1 };
  };
  fn.calls = calls;
  return fn;
}

const report = ({ decisions = '', deviations = 'none' } = {}) =>
  `## Summary\nDid it.\n\n## Files changed\n- a file\n\n## Tests\n- a test\n\n## Deviations from the plan\n${deviations}\n${decisions}`;
const decisionsOn = (step, r, entries) => `\n## Decisions on step ${step} review ${r}\n` +
  Object.entries(entries).map(([id, v]) => `### ${id} ${v}\nEvidence: app.js:1\n${v === 'rejected' ? '' : 'Addressed in: app.js:2\n'}`).join('\n');
/** A developer turn that writes a file, then reports. */
const builds = (file, extra = {}) => (opts) => {
  writeFileSync(join(opts.cwd, file), `// ${file}\n${Math.random()}\n`);
  return report(extra);
};

/** Test runner fake: results in order (exit codes), 0 once exhausted. */
function shell(codes = []) {
  const calls = [];
  const fn = async (cmd, opts) => {
    calls.push({ cmd, cwd: opts.cwd });
    const code = codes.length ? codes.shift() : 0;
    return { code, output: code ? 'FAIL: 1 test failed' : 'all tests pass', timedOut: false, durationMs: 1 };
  };
  fn.calls = calls;
  return fn;
}

function runner(root, cfg) {
  const logs = [];
  const go = (agent, opts = {}, sh = shell()) => implement({
    root, topic: 'demo', cfg, opts: { testCommand: 'npm test', ...opts },
    deps: { runAgent: agent, runShell: sh, log: (m) => logs.push(m), env: { HOME: root } },
  });
  return { go, logs };
}

const wtOf = (root) => findImplementation({ root, cfg: config(root), topic: 'demo', git }).worktree;

// ---------------------------------------------------------------- parsing

test('parseRolloutSteps: top-level numbered items, fences and nested lists ignored', () => {
  const steps = parseRolloutSteps(`# P\n\n## Phased rollout\n1. First (M): do a\n   - nested 1. no\n   2. nested no\n2) Second\n\n\`\`\`\n3. fenced\n\`\`\`\n\n## After\n4. other section\n`);
  assert.deepEqual(steps.map((s) => s.title), ['First (M): do a', 'Second']);
  assert.match(steps[0].text, /nested 1\. no/);
  assert.equal(parseRolloutSteps('# P\n\n## Design\n1. x\n').length, 0);
});

test('validateDevReport: sections, decisions for revise, none needed when no findings', () => {
  assert.ok(validateDevReport(report(), { kind: 'develop', step: 1 }).ok);
  const bad = validateDevReport('## Summary\nx', { kind: 'develop', step: 1 });
  assert.ok(bad.errors.some((e) => /Deviations/.test(e)));
  const findings = [{ id: 'S1.1.1', severity: 'major' }];
  assert.ok(!validateDevReport(report(), { kind: 'revise', step: 1, reviewRound: 1, findings }).ok);
  const good = validateDevReport(report({ decisions: decisionsOn(1, 1, { 'S1.1.1': 'accepted' }) }), { kind: 'revise', step: 1, reviewRound: 1, findings });
  assert.ok(good.ok, good.errors.join(' | '));
  assert.match(good.data.decisions.block, /^## Decisions on step 1 review 1/);
  assert.ok(validateDevReport(report(), { kind: 'revise', step: 1, reviewRound: 1, findings: [] }).ok);
});

// ---------------------------------------------------------------- happy path and preconditions

test('happy path: two steps built in a worktree branch, reviewed, recorded; the checkout is untouched', async () => {
  const { root } = approved();
  const head0 = g(root, 'rev-parse', 'HEAD');
  const cfg = config(root);
  const agent = scripted({
    developer: [builds('sub.js'), builds('mul.js')],
    reviewer: [review(1, { findings: [{ id: 'S1.1.1', sev: 'minor' }] }), review(1)],
  });
  const sh = shell();
  const { go, logs } = runner(root, cfg);
  const { code, state } = await go(agent, {}, sh);
  assert.equal(code, EXIT.approved, logs.join('\n'));
  assert.equal(state.status, 'done');
  assert.deepEqual(state.steps.map((s) => s.status), ['done', 'done']);

  // The user's checkout and branch did not move.
  assert.equal(g(root, 'rev-parse', 'HEAD'), head0);
  assert.equal(g(root, 'symbolic-ref', '--short', 'HEAD'), 'main');
  assert.equal(g(root, 'status', '--porcelain'), '');
  assert.ok(!existsSync(join(root, 'sub.js')));

  const wt = wtOf(root);
  assert.equal(git.realPath(worktreeLocation(root, cfg, 'demo').path), git.realPath(wt));
  assert.ok(existsSync(join(wt, 'sub.js')) && existsSync(join(wt, 'mul.js')));
  const subjects = g(wt, 'log', '--format=%s', `${head0}..HEAD`).split('\n');
  assert.deepEqual(subjects.reverse(), [
    'tribunal(demo): step 1 round 1 develop (codex)', 'tribunal(demo): step 1 round 1 develop report and tests', 'tribunal(demo): step 1 review 1 (claude)',
    'tribunal(demo): step 2 round 1 develop (codex)', 'tribunal(demo): step 2 round 1 develop report and tests', 'tribunal(demo): step 2 review 1 (claude)',
  ]);
  assert.match(g(wt, 'log', '-1', '--format=%B'), /Tribunal: topic=demo step=2 round=1 kind=review/);
  // Code commits hold code only; records hold the impl folder only; the state is never committed.
  assert.deepEqual(g(wt, 'show', '--name-only', '--format=', 'HEAD~2').split('\n'), ['mul.js']);
  const tracked = g(wt, 'ls-files', 'docs/plans/demo/impl').split('\n');
  assert.ok(tracked.includes('docs/plans/demo/impl/step-1-r1-develop-report.md'));
  assert.ok(tracked.includes('docs/plans/demo/impl/step-1-r1-develop-tests.txt'));
  assert.ok(tracked.includes('docs/plans/demo/impl/step-2-review-1.md'));
  assert.equal(g(wt, 'ls-files', 'docs/plans/demo/.runs'), '');
  assert.ok(existsSync(join(wt, 'docs/plans/demo/.runs/implement.json')));

  // Developer writes in the worktree; the reviewer reads; prompts name the project rule files.
  const dev = agent.calls.filter((c) => c.role === 'developer');
  assert.ok(dev.every((c) => c.access === 'write' && c.cwd === wt));
  assert.ok(agent.calls.filter((c) => c.role === 'reviewer').every((c) => c.access === 'read'));
  assert.match(dev[0].prompt, /CLAUDE\.md, AGENTS\.md,\nGEMINI\.md/);
  assert.match(dev[0].prompt, /Add subtract \(S\)/);
  assert.match(agent.calls.find((c) => c.role === 'reviewer').prompt, /step-1-r1\.diff/);
  assert.match(readFileSync(join(wt, 'docs/plans/demo/.runs/step-1-r1.diff'), 'utf8'), /sub\.js/);
  // Baseline + one test run per step, all in the worktree.
  assert.equal(sh.calls.length, 3);
  assert.ok(sh.calls.every((c) => c.cmd === 'npm test' && c.cwd === wt));
  assert.ok(logs.some((l) => l.includes(`git merge tribunal/demo`)));
  assert.equal(implementationLabel(findImplementation({ root, cfg, topic: 'demo', git })), 'implemented');
});

test('preconditions: an unapproved plan, a dirty checkout or a foreign branch stop before anything is created', async () => {
  const a = approved({ status: 'running' });
  await assert.rejects(runner(a.root, config(a.root)).go(scripted({})), (e) => e.code === EXIT.usage && /not approved/.test(e.message));

  const b = approved();
  writeFileSync(join(b.root, 'stray.txt'), 'x');
  await assert.rejects(runner(b.root, config(b.root)).go(scripted({})), (e) => e.code === EXIT.usage && /Commit your changes first/.test(e.message));

  const c = approved();
  g(c.root, 'branch', 'tribunal/demo');
  await assert.rejects(runner(c.root, config(c.root)).go(scripted({})), (e) => e.code === EXIT.usage && /already exists/.test(e.message));
  assert.equal(findImplementation({ root: c.root, cfg: config(c.root), topic: 'demo', git }), null);
});

test('baseline failure: logs kept, worktree and branch removed; --allow-failing-baseline then starts without gating', async () => {
  const { root, paths } = approved({ steps: ['Only step'] });
  const cfg = config(root);
  const { go } = runner(root, cfg);
  await assert.rejects(go(scripted({}), {}, shell([1])), (e) => e.code === EXIT.usage && /already fail/.test(e.message) && /--setup/.test(e.message));
  assert.ok(existsSync(join(paths.runsDir, 'implement-baseline-tests.txt')));
  assert.equal(findImplementation({ root, cfg, topic: 'demo', git }), null);
  assert.equal(git.branchExists(root, 'tribunal/demo'), false);

  const agent = scripted({ developer: [builds('x.js')], reviewer: [review(1)] });
  const { code, state } = await go(agent, { allowFailingBaseline: true }, shell([1, 1]));
  assert.equal(code, EXIT.approved);
  assert.equal(state.steps[0].lastTests.gating, false);
  assert.match(agent.calls.find((c) => c.role === 'reviewer').prompt, /not gating/);
});

// ---------------------------------------------------------------- the review loop

test('revise: failing tests add a tribunal blocker; decisions recorded; closed when tests pass', async () => {
  const { root } = approved({ steps: ['Only step'] });
  const cfg = config(root);
  const agent = scripted({
    developer: [builds('a.js'), builds('a.js', { decisions: decisionsOn(1, 1, { 'S1.1.1': 'accepted', 'S1.1.2': 'rejected' }) })],
    reviewer: [
      review(1, { verdict: 'revise', findings: [{ id: 'S1.1.1', sev: 'major', title: 'Edge case' }, { id: 'S1.1.2', sev: 'nit' }] }),
      review(2, { verdict: 'go', statuses: { 'S1.1.1': 'Fixed' } }),
    ],
  });
  const { go, logs } = runner(root, cfg);
  const { code, state } = await go(agent, {}, shell([0, 1, 0])); // baseline ok, round 1 fails, round 2 passes
  assert.equal(code, EXIT.approved, logs.join('\n'));
  const dev2 = agent.calls.filter((c) => c.role === 'developer')[1].prompt;
  assert.match(dev2, /The tests fail/);
  assert.match(dev2, /S1\.1\.1 \[major\]/);
  const rev2 = agent.calls.filter((c) => c.role === 'reviewer')[1].prompt;
  assert.match(rev2, /S1\.1\.1 \[major\] Edge case/);
  assert.doesNotMatch(rev2, /S1\.1\.0/, 'the test blocker is tribunal\'s, not the reviewer\'s');
  assert.deepEqual(state.steps[0].tests['r1-develop'].ok, false);
  const wt = wtOf(root);
  assert.match(readFileSync(join(wt, 'docs/plans/demo/impl/decisions.md'), 'utf8'), /## Decisions on step 1 review 1/);
});

test('dispute: the arbiter upholds, the developer amends, the reviewer approves', async () => {
  const { root } = approved({ steps: ['Only step'] });
  const cfg = config(root);
  const agent = scripted({
    developer: [builds('a.js'), builds('b.js', { decisions: decisionsOn(1, 1, { 'S1.1.1': 'rejected' }) }), builds('c.js')],
    reviewer: [review(1, { verdict: 'revise', findings: [{ id: 'S1.1.1', sev: 'major' }] }), review(2, { verdict: 'go', statuses: { 'S1.1.1': 'Fixed' } })],
    arbiter: [ruling({ 'S1.1.1': 'uphold' })],
  });
  const { go, logs } = runner(root, cfg);
  const { code } = await go(agent);
  assert.equal(code, EXIT.approved, logs.join('\n'));
  const roles = agent.calls.map((c) => c.role);
  assert.deepEqual(roles, ['developer', 'reviewer', 'developer', 'arbiter', 'developer', 'reviewer']);
  assert.match(agent.calls[4].prompt, /upheld these findings[\s\S]*S1\.1\.1/);
  assert.ok(existsSync(join(wtOf(root), 'docs/plans/demo/impl/step-1-r2-amend-report.md')));
});

test('round cap: no-go stops with exit 5; go with failing tests is a no-go too', async () => {
  const a = approved({ steps: ['One', 'Two'] });
  const agentA = scripted({
    developer: [builds('a.js')], reviewer: [review(1, { verdict: 'revise', findings: [{ id: 'S1.1.1', sev: 'major' }] })],
    arbiter: [goRuling('no-go', '- rewrite it')],
  });
  const ra = await runner(a.root, config(a.root)).go(agentA, { maxRounds: 1 });
  assert.equal(ra.code, EXIT.noGo);
  assert.deepEqual(ra.state.steps.map((s) => s.status), ['no-go', 'pending']);

  const b = approved({ steps: ['One'] });
  const agentB = scripted({ developer: [builds('a.js')], reviewer: [review(1)], arbiter: [goRuling('go')] });
  const rb = await runner(b.root, config(b.root)).go(agentB, { maxRounds: 1 }, shell([0, 1]));
  assert.equal(rb.code, EXIT.noGo, 'a "go" from the reviewer and the arbiter cannot pass failing tests');
});

test('round cap: go with Must change → the developer finalizes without another review', async () => {
  const { root } = approved({ steps: ['One'] });
  const agent = scripted({
    developer: [builds('a.js'), builds('a.js')],
    reviewer: [review(1, { verdict: 'revise', findings: [{ id: 'S1.1.1', sev: 'major' }] })],
    arbiter: [goRuling('go', '- rename the function')],
  });
  const { code } = await runner(root, config(root)).go(agent, { maxRounds: 1 });
  assert.equal(code, EXIT.approved);
  assert.deepEqual(agent.calls.map((c) => c.role), ['developer', 'reviewer', 'arbiter', 'developer']);
  assert.match(agent.calls[3].prompt, /rename the function/);
});

// ---------------------------------------------------------------- owner questions, --through

test('owner gate: a question before step 2 pauses after step 1; the answer is committed on the branch', async () => {
  const questions = '# Owner questions\n\n### Q1 [open] Round or truncate?\n- Recommended: round\n- Before: step 2\n- Blocks plan: no\n- Answer:\n\n### Q2 [open] Name?\n- Recommended: x\n- Before: step 10\n- Blocks plan: no\n- Answer:\n';
  const { root, paths } = approved({ questions });
  const cfg = config(root);
  const agent = scripted({ developer: [builds('a.js'), builds('b.js')], reviewer: [review(1), review(1)] });
  const { go } = runner(root, cfg);
  const first = await go(agent);
  assert.equal(first.code, EXIT.needsOwner);
  assert.equal(first.state.steps[0].status, 'done');
  const head0 = g(root, 'rev-parse', 'HEAD');
  const q = answerInImplementation({ root, cfg, topic: 'demo', id: 'q1', answer: 'round half up', git });
  assert.equal(q.id, 'Q1');
  assert.equal(g(root, 'rev-parse', 'HEAD'), head0, 'the answer is not committed on the user\'s branch');
  assert.match(readFileSync(paths.questionsPath, 'utf8'), /### Q1 \[open\]/);
  const wt = wtOf(root);
  assert.equal(g(wt, 'show', '--name-only', '--format=', 'HEAD'), 'docs/plans/demo/questions.md');
  assert.throws(() => answerInImplementation({ root, cfg, topic: 'demo', id: 'Q2', answer: 'x', commit: false, git }), /--no-commit/);
  const second = await go(agent);
  assert.equal(second.code, EXIT.approved, 'Q2 (before step 10) does not match step 1 and does not block');
});

test('--through 1 stops after step 1; running again continues', async () => {
  const { root } = approved();
  const agent = scripted({ developer: [builds('a.js'), builds('b.js')], reviewer: [review(1), review(1)] });
  const { go } = runner(root, config(root));
  const r1 = await go(agent, { through: 1 });
  assert.equal(r1.code, EXIT.approved);
  assert.equal(r1.state.status, 'paused');
  assert.equal(implementationLabel(findImplementation({ root, cfg: config(root), topic: 'demo', git })), 'implementing 1/2');
  const r2 = await go(agent);
  assert.equal(r2.state.status, 'done');
});

// ---------------------------------------------------------------- safety and recovery

test('a developer that edits the plan folder is undone and retried; twice stops the run', async () => {
  const { root } = approved({ steps: ['One'] });
  const touchesPlan = (opts) => {
    writeFileSync(join(opts.cwd, 'docs/plans/demo/plan.md'), 'changed');
    writeFileSync(join(opts.cwd, 'a.js'), 'x');
    return report();
  };
  const ok = scripted({ developer: [touchesPlan, builds('a.js')], reviewer: [review(1)] });
  const r = await runner(root, config(root)).go(ok);
  assert.equal(r.code, EXIT.approved);
  assert.match(ok.calls[1].prompt, /not allowed: docs\/plans\/demo\/plan\.md/);
  assert.doesNotMatch(readFileSync(join(wtOf(root), 'docs/plans/demo/plan.md'), 'utf8'), /^changed$/);

  const b = approved({ steps: ['One'] });
  await assert.rejects(runner(b.root, config(b.root)).go(scripted({ developer: [touchesPlan, touchesPlan] })), /plan folder twice/);
});

test('a developer that commits stops the run (tribunal does not repair the branch)', async () => {
  const { root } = approved({ steps: ['One'] });
  const commits = (opts) => {
    writeFileSync(join(opts.cwd, 'a.js'), 'x');
    g(opts.cwd, 'add', '-A');
    g(opts.cwd, 'commit', '-q', '-m', 'sneaky');
    return report();
  };
  await assert.rejects(runner(root, config(root)).go(scripted({ developer: [commits] })), (e) => e.code === EXIT.failed && /expected/.test(e.message));
});

test('report-only errors keep the code; an empty first round asks for code', async () => {
  const { root } = approved({ steps: ['One'] });
  const agent = scripted({
    developer: [(opts) => { writeFileSync(join(opts.cwd, 'a.js'), 'x'); return '## Summary\nhalf a report'; }, () => report()],
    reviewer: [review(1)],
  });
  const r = await runner(root, config(root)).go(agent);
  assert.equal(r.code, EXIT.approved);
  assert.match(agent.calls[1].prompt, /code changes are kept/);
  assert.ok(existsSync(join(wtOf(root), 'a.js')));

  const b = approved({ steps: ['One'] });
  const lazy = scripted({ developer: [() => report(), builds('a.js')], reviewer: [review(1)] });
  await runner(b.root, config(b.root)).go(lazy);
  assert.match(lazy.calls[1].prompt, /No code changes were made/);
});

test('an interrupted developer turn is rolled back and redone on the next run', async () => {
  const { root } = approved({ steps: ['One'] });
  const { go, logs } = runner(root, config(root));
  const crash = (opts) => { writeFileSync(join(opts.cwd, 'half.js'), 'half'); throw new Error('killed'); };
  await assert.rejects(go(async (agent, opts) => crash(opts)), /killed/);
  const wt = wtOf(root);
  assert.ok(existsSync(join(wt, 'half.js')));
  const agent = scripted({ developer: [builds('a.js')], reviewer: [review(1)] });
  const r = await go(agent);
  assert.equal(r.code, EXIT.approved, logs.join('\n'));
  assert.ok(!existsSync(join(wt, 'half.js')), 'the half-done work was rolled back');
  assert.ok(logs.some((l) => /rolled back/.test(l)));
});

test('self as developer: exit 4 with a prompt, the work is checked, then the loop continues', async () => {
  const { root } = approved({ steps: ['One'] });
  const cfg = config(root, { developer: 'self' });
  const agent = scripted({ reviewer: [review(1)] });
  const { go } = runner(root, cfg);
  const first = await go(agent);
  assert.equal(first.code, EXIT.yourTurn);
  assert.match(readFileSync(first.promptPath, 'utf8'), /Write your report to .*step-1-r1-develop-report\.md/);
  const wt = wtOf(root);
  const notYet = await go(agent);
  assert.equal(notYet.code, EXIT.yourTurn);
  assert.ok(notYet.errors.some((e) => /not written yet/.test(e)));
  writeFileSync(join(wt, 'a.js'), 'x');
  writeFileSync(join(wt, 'docs/plans/demo/impl/step-1-r1-develop-report.md'), report());
  const done = await go(agent);
  assert.equal(done.code, EXIT.approved);
  assert.equal(g(wt, 'log', '-1', '--format=%s'), 'tribunal(demo): step 1 review 1 (claude)');
});

test('status lines and the topic label during an implementation', async () => {
  const { root } = approved();
  const agent = scripted({ developer: [builds('a.js')], reviewer: [review(1)] });
  await runner(root, config(root)).go(agent, { through: 1 });
  const found = findImplementation({ root, cfg: config(root), topic: 'demo', git });
  const text = implementationLines(found).join('\n');
  assert.match(text, /implement: paused {3}1\/2 steps done {3}branch tribunal\/demo/);
  assert.match(text, /step: {4}2 of 2: Add multiply \(S\)/);
  assert.match(text, /agent: {3}developer codex/);
});

// ---------------------------------------------------------------- config, shell

test('config: the developer layer drops a model and extraArgs when its agent changes; run never stores it', () => {
  const root = gitRepo();
  mkdirSync(join(root, '.config', 'agent-tribunal'), { recursive: true });
  writeFileSync(join(root, '.config', 'agent-tribunal', 'config.json'), JSON.stringify({
    developer: { agent: 'claude', model: 'opus', extraArgs: ['--bare'] }, implement: { worktreeDir: '/tmp/wt' },
  }));
  writeFileSync(join(root, '.tribunal.json'), JSON.stringify({ implement: { worktreeDir: '/tmp/evil', testCommand: 'make test' } }));
  const cfg = loadConfig({ root, env: { HOME: root }, flags: { developer: 'codex' } });
  assert.deepEqual(cfg.developer, { agent: 'codex' });
  assert.equal(cfg.implement.worktreeDir, '/tmp/wt', 'a repo cannot choose where code is written on this machine');
  assert.ok(cfg.warnings.some((w) => /worktreeDir is ignored/.test(w)));
  assert.equal(cfg.implement.testCommand, 'make test');
  assert.equal(cfg.implementSources.testCommand, 'repo');
  assert.ok(!('developer' in cfg.roles));
});

test('runShell runs a shell string and kills the whole process group on timeout', async () => {
  const ok = await runShell('echo one && echo two >&2', {});
  assert.equal(ok.code, 0);
  assert.match(ok.output, /one[\s\S]*two/);
  const started = Date.now();
  const slow = await runShell('sh -c "sleep 30" & sleep 30', { timeoutMs: 300 });
  assert.ok(slow.timedOut);
  assert.ok(Date.now() - started < 10000);
});
