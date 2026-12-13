import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { initTopic, run, answerQuestion, describe, topicPaths, agentUsageLines, TribunalError, EXIT } from '../src/loop.js';
import * as git from '../src/git.js';
import { tmp, gitRepo, gitLog, plan, review, decisions, plannerAnswer, ruling, goRuling } from './helpers.js';

const roleOf = (prompt) => (/You are the PLANNER/.test(prompt) ? 'planner' : /You are the ARBITER/.test(prompt) ? 'arbiter' : 'reviewer');

/** In-memory agents: script = { planner: [...], reviewer: [...], arbiter: [...] }. Items: string | { fail } | (opts) => string */
function scripted(script) {
  const used = { planner: 0, reviewer: 0, arbiter: 0 };
  const calls = [];
  const fn = async (agent, opts) => {
    const role = roleOf(opts.prompt);
    const item = (script[role] || [])[used[role]++];
    calls.push({ agent, role, prompt: opts.prompt, cwd: opts.cwd, access: opts.access });
    if (item === undefined) return { ok: false, error: `no scripted answer for ${role}`, durationMs: 1 };
    if (item.fail) return { ok: false, error: item.fail, durationMs: 1 };
    const text = typeof item === 'function' ? item(opts) : item;
    return { ok: true, text, durationMs: 1 };
  };
  fn.calls = calls;
  return fn;
}

function setup({ repo = false, flags = {}, brief = 'Add a subtract function to app.js.' } = {}) {
  const root = repo ? gitRepo() : tmp();
  const cfg = loadConfig({ root, flags: { planner: 'claude', reviewer: 'codex', arbiter: 'claude', ...flags }, env: { HOME: root } });
  if (!repo) cfg.commit = false;
  initTopic({ root, cfg, topic: 'demo', brief, git, isRepo: repo });
  const paths = topicPaths(root, cfg.plansDir, 'demo');
  const logs = [];
  const go = (agent) => run({ root, topic: 'demo', cfg, deps: { runAgent: agent, log: (m) => logs.push(m), isRepo: repo } });
  return { root, cfg, paths, logs, go };
}

test('happy path: plan, one clean review, approved, with commits', async () => {
  const t = setup({ repo: true });
  const agent = scripted({ planner: [plannerAnswer()], reviewer: [review(1)] });
  const { code, state } = await t.go(agent);
  assert.equal(code, EXIT.approved);
  assert.equal(state.status, 'approved');
  assert.equal(state.round, 1);
  assert.ok(existsSync(join(t.paths.topicDir, 'review-1.md')));
  assert.deepEqual(gitLog(t.root).slice(0, 3), ['tribunal(demo): review 1 (codex)', 'tribunal(demo): plan r1 (claude)', 'tribunal(demo): start']);
  assert.ok(agent.calls.every((c) => c.access === 'read'), 'every headless role runs read-only');
  assert.equal(git.status(t.root).trim(), '', 'nothing left uncommitted');
});

test('revise path: findings, decisions, re-review with status table, final touch-up', async () => {
  const t = setup({ repo: true });
  const agent = scripted({
    planner: [
      plannerAnswer(),
      plannerAnswer({ planText: plan('Add subtract', 'Handles NaN.'), decisionsText: decisions(1, { 'F1.1': 'accepted', 'F1.2': 'accepted' }) }),
      plannerAnswer({ planText: plan('Add subtract', 'Handles NaN. Typo fixed.'), decisionsText: decisions(2, { 'F2.1': 'accepted' }) }),
    ],
    reviewer: [
      review(1, { verdict: 'revise', findings: [{ id: 'F1.1', sev: 'major', title: 'NaN' }, { id: 'F1.2', sev: 'minor' }] }),
      review(2, { verdict: 'go', statuses: { 'F1.1': 'Fixed' }, findings: [{ id: 'F2.1', sev: 'nit' }] }),
    ],
  });
  const { code, state } = await t.go(agent);
  assert.equal(code, EXIT.approved);
  assert.equal(state.round, 3);
  assert.deepEqual(state.openItems, []);
  const second = agent.calls.filter((c) => c.role === 'reviewer')[1].prompt;
  assert.match(second, /F1\.1 \[major\] NaN/);
  assert.match(second, /plan-r1-to-r2\.diff/);
  assert.match(readFileSync(join(t.paths.runsDir, 'plan-r1-to-r2.diff'), 'utf8'), /Handles NaN/);
  const dec = readFileSync(t.paths.decisionsPath, 'utf8');
  assert.match(dec, /## Decisions on review 1/);
  assert.match(dec, /## Decisions on review 2/);
  assert.match(agent.calls.filter((c) => c.role === 'planner')[2].prompt, /final touch-up/);
  assert.equal(gitLog(t.root)[0], 'tribunal(demo): plan r3 final touch-up (claude)');
});

test('"go" with a new major is not approved', async () => {
  const t = setup({ flags: { maxRounds: 1, arbiter: 'codex' } });
  const agent = scripted({
    planner: [plannerAnswer()],
    reviewer: [review(1, { verdict: 'go', findings: [{ id: 'F1.1', sev: 'major' }] })],
    arbiter: [goRuling('no-go', '- fix F1.1')],
  });
  const { code, state } = await t.go(agent);
  assert.equal(code, EXIT.noGo);
  assert.equal(state.status, 'no-go');
  assert.match(readFileSync(t.paths.decisionsPath, 'utf8'), /Arbiter ruling at the round cap/);
});

test('dispute: planner rejects a major, arbiter upholds, planner amends, reviewer confirms', async () => {
  const t = setup();
  const agent = scripted({
    planner: [
      plannerAnswer(),
      plannerAnswer({ decisionsText: decisions(1, { 'F1.1': 'rejected' }) }),
      plannerAnswer({ planText: plan('Add subtract', 'Amended for F1.1.') }),
    ],
    reviewer: [
      review(1, { verdict: 'revise', findings: [{ id: 'F1.1', sev: 'major' }] }),
      review(2, { statuses: { 'F1.1': 'Fixed' } }),
    ],
    arbiter: [ruling({ 'F1.1': 'uphold' })],
  });
  const { code, state } = await t.go(agent);
  assert.equal(code, EXIT.approved);
  assert.equal(state.round, 2, 'an amendment keeps the revision number');
  const amend = agent.calls.filter((c) => c.role === 'planner')[2].prompt;
  assert.match(amend, /AMENDMENT of revision 2/);
  assert.match(amend, /F1\.1/);
  assert.match(readFileSync(t.paths.decisionsPath, 'utf8'), /## Arbiter rulings on review 1 \(claude\)/);
  assert.match(readFileSync(t.paths.planPath, 'utf8'), /Amended for F1\.1/);
});

test('dispute: arbiter overturns, the finding is closed without a status row', async () => {
  const t = setup();
  const agent = scripted({
    planner: [plannerAnswer(), plannerAnswer({ decisionsText: decisions(1, { 'F1.1': 'rejected' }) })],
    reviewer: [review(1, { verdict: 'revise', findings: [{ id: 'F1.1', sev: 'blocker' }] }), review(2)],
    arbiter: [ruling({ 'F1.1': 'overturn' })],
  });
  const { code, state } = await t.go(agent);
  assert.equal(code, EXIT.approved);
  assert.deepEqual(state.openItems, []);
  assert.doesNotMatch(agent.calls.filter((c) => c.role === 'reviewer')[1].prompt, /Status of the previous review/);
});

test('round cap: arbiter go ends approved-by-arbiter', async () => {
  const t = setup({ flags: { maxRounds: 2 } });
  const agent = scripted({
    planner: [plannerAnswer(), plannerAnswer({ decisionsText: decisions(1, { 'F1.1': 'accepted' }) })],
    reviewer: [
      review(1, { verdict: 'revise', findings: [{ id: 'F1.1', sev: 'major' }] }),
      review(2, { verdict: 'revise', statuses: { 'F1.1': 'Partly fixed' } }),
    ],
    arbiter: [goRuling('go')],
  });
  const { code, state } = await t.go(agent);
  assert.equal(code, EXIT.approved);
  assert.equal(state.status, 'approved-by-arbiter');
  assert.match(agent.calls.filter((c) => c.role === 'reviewer')[1].prompt, /last review round/);
});

test('round cap: a conditional go sends its Must change list to a final planner pass', async () => {
  const t = setup({ flags: { maxRounds: 2 } });
  const agent = scripted({
    planner: [plannerAnswer(), plannerAnswer({ decisionsText: decisions(1, { 'F1.1': 'accepted' }) }), plannerAnswer({ decisionsText: decisions(2, { 'F2.1': 'accepted' }) })],
    reviewer: [
      review(1, { verdict: 'revise', findings: [{ id: 'F1.1', sev: 'major' }] }),
      review(2, { verdict: 'revise', statuses: { 'F1.1': 'Fixed' }, findings: [{ id: 'F2.1', sev: 'major' }] }),
    ],
    arbiter: [goRuling('go', '1. Replace the stale helper reference in undo().')],
  });
  const { code, state } = await t.go(agent);
  assert.equal(code, EXIT.approved);
  assert.equal(state.status, 'approved-by-arbiter');
  assert.equal(state.round, 3);
  assert.equal(state.arbiterGoChanges, undefined);
  const last = agent.calls.filter((c) => c.role === 'planner')[2].prompt;
  assert.match(last, /Replace the stale helper reference/);
  assert.match(last, /approved the plan on condition/);
});

test('run settings are kept in state, and a resume without flags uses them', async () => {
  const t = setup({ flags: { maxRounds: 2, confirmGo: true, timeoutMinutes: 7 } });
  const agent = scripted({ planner: [plannerAnswer()], reviewer: [review(1)], arbiter: [goRuling('go')] });
  const { state } = await t.go(agent);
  const { models, ...rest } = state.settings;
  assert.deepEqual(rest, { maxRounds: 2, confirmGo: true, timeoutMinutes: 7, commit: false });
  assert.deepEqual(models.reviewer, { agent: 'codex', model: null });
  const resumed = loadConfig({ root: t.root, flags: {}, pinnedSettings: state.settings, env: { HOME: t.root } });
  assert.equal(resumed.maxRounds, 2);
  assert.equal(resumed.arbiter.confirmGo, true);
  assert.equal(resumed.timeoutMinutes, 7);
  const overridden = loadConfig({ root: t.root, flags: { maxRounds: 5 }, pinnedSettings: state.settings, env: { HOME: t.root } });
  assert.equal(overridden.maxRounds, 5);
});

test('a role model is kept with its agent on resume, and dropped when the role switches agent', async () => {
  const t = setup({ flags: { reviewerModel: 'gpt-x', arbiterModel: 'opus-y' } });
  const seen = [];
  const agent = scripted({ planner: [plannerAnswer()], reviewer: [review(1)] });
  const spy = (name, opts) => { seen.push([opts.prompt.match(/REVIEWER|PLANNER/)?.[0], opts.model]); return agent(name, opts); };
  const { state } = await t.go(spy);
  assert.ok(seen.some(([role, model]) => role === 'REVIEWER' && model === 'gpt-x'), 'the reviewer got its model');
  assert.deepEqual(state.settings.models.reviewer, { agent: 'codex', model: 'gpt-x' });
  const env = { HOME: t.root };
  const resumed = loadConfig({ root: t.root, flags: {}, pinnedRoles: { reviewer: { agent: 'codex' } }, pinnedSettings: state.settings, env });
  assert.equal(resumed.roles.reviewer.model, 'gpt-x');
  const switched = loadConfig({ root: t.root, flags: { reviewer: 'agy' }, pinnedSettings: state.settings, env });
  assert.equal(switched.roles.reviewer.model, undefined, 'a codex model is not sent to agy');
  const both = loadConfig({ root: t.root, flags: { reviewer: 'agy', reviewerModel: 'gem' }, pinnedSettings: state.settings, env });
  assert.equal(both.roles.reviewer.model, 'gem');
});

test('status shows one line per role with the model source, and cost only when a CLI reported it', () => {
  const s = {
    roles: { planner: 'self', reviewer: 'codex', arbiter: 'agy' },
    settings: { models: { reviewer: { agent: 'codex', model: null }, arbiter: { agent: 'agy', model: null } } },
    history: [
      { role: 'reviewer', agent: 'codex', ms: 30000, model: 'gpt-test', modelSource: 'reported', usage: {} },
      { role: 'reviewer', agent: 'codex', ms: 40000, model: 'gpt-test', modelSource: 'reported', usage: {} },
      { role: 'arbiter', agent: 'agy', ms: 100000, model: null, modelSource: 'not reported', usage: {} },
    ],
  };
  const lines = agentUsageLines(s);
  assert.deepEqual(lines, [
    'agent:   planner  self (the calling agent)',
    'agent:   reviewer codex  model: gpt-test (reported)  calls: 2  time: 1m10s',
    'agent:   arbiter  agy  model: CLI default, not reported  calls: 1  time: 1m40s',
  ]);
  s.history.unshift({ role: 'reviewer', agent: 'claude', ms: 5000, model: 'claude-x', modelSource: 'reported', usage: {} });
  assert.equal(agentUsageLines(s)[1], 'agent:   reviewer codex  model: gpt-test (reported)  calls: 2  time: 1m10s',
    'calls by an earlier agent in the same role are not counted');
  assert.deepEqual(agentUsageLines({ roles: null, history: [] }), [], 'nothing before the first run');
  s.history.push({ role: 'arbiter', agent: 'claude', ms: 1, usage: { costUsd: 0.25 } });
  assert.match(agentUsageLines(s).at(-1), /^cost: {4}\$0\.25 reported by claude/);
});

test('structure check: one retry with the errors, then success', async () => {
  const t = setup();
  const agent = scripted({ planner: [plannerAnswer()], reviewer: ['I think it is fine.', review(1)] });
  const { code, state } = await t.go(agent);
  assert.equal(code, EXIT.approved);
  const retry = agent.calls.filter((c) => c.role === 'reviewer')[1].prompt;
  assert.match(retry, /rejected by the structure check/);
  assert.match(retry, /Missing section "## Verdict"/);
  assert.equal(state.history.filter((h) => !h.ok).length, 1);
});

test('two bad answers fail the run; the next run resumes at the failed step', async () => {
  const t = setup();
  await assert.rejects(t.go(scripted({ planner: [plannerAnswer()], reviewer: ['bad', { fail: 'agy: ERROR quota' }] })), (e) => {
    assert.ok(e instanceof TribunalError);
    assert.equal(e.code, EXIT.failed);
    return true;
  });
  const after = describe({ root: t.root, cfg: t.cfg, topic: 'demo' });
  assert.equal(after.state.status, 'failed');
  assert.equal(after.state.next, 'review');
  const resumed = scripted({ reviewer: [review(1)] });
  const { code } = await t.go(resumed);
  assert.equal(code, EXIT.approved);
  assert.equal(resumed.calls.length, 1, 'the plan is not rewritten');
});

test('a blocking owner question pauses before review; an answer resumes', async () => {
  const t = setup();
  const q = '### Q1 [open] Which region?\n- Recommended: EU\n- Before: step 1\n- Blocks plan: yes\n- Answer:\n';
  const first = await t.go(scripted({ planner: [plannerAnswer({ questionsText: q })] }));
  assert.equal(first.code, EXIT.needsOwner);
  assert.match(t.logs.join('\n'), /tribunal answer demo/);
  answerQuestion({ root: t.root, cfg: t.cfg, topic: 'demo', id: 'q1', answer: 'EU only', git, isRepo: false });
  const second = await t.go(scripted({ reviewer: [review(1)] }));
  assert.equal(second.code, EXIT.approved);
  assert.match(readFileSync(t.paths.questionsPath, 'utf8'), /### Q1 \[answered\] Which region\?[\s\S]*Answer: EU only/);
});

test('self planner: pauses with a prompt, validates the files the calling agent wrote, continues', async () => {
  const t = setup({ flags: { planner: 'self' } });
  const p1 = await t.go(scripted({}));
  assert.equal(p1.code, EXIT.yourTurn);
  assert.match(readFileSync(p1.promptPath, 'utf8'), /Write the files yourself/);
  const p2 = await t.go(scripted({}));
  assert.equal(p2.code, EXIT.yourTurn);
  assert.match(p2.errors.join(), /not written yet/);
  writeFileSync(t.paths.planPath, plan());
  const agent = scripted({ reviewer: [review(1, { verdict: 'revise', findings: [{ id: 'F1.1', sev: 'major' }] })] });
  const p3 = await t.go(agent);
  assert.equal(p3.code, EXIT.yourTurn, 'paused for the revision');
  assert.match(readFileSync(p3.promptPath, 'utf8'), /APPEND the block "## Decisions on review 1"/);
  writeFileSync(t.paths.planPath, plan('Add subtract', 'Fixed.'));
  writeFileSync(t.paths.decisionsPath, readFileSync(t.paths.decisionsPath, 'utf8') + '\n' + decisions(1, { 'F1.1': 'accepted' }));
  const p4 = await t.go(scripted({ reviewer: [review(2, { statuses: { 'F1.1': 'Fixed' } })] }));
  assert.equal(p4.code, EXIT.approved);
  assert.equal(p4.state.round, 2);
});

test('agy reviewer runs in a disposable snapshot; stray writes are reported and discarded', async () => {
  const t = setup({ repo: true, flags: { reviewer: 'agy' } });
  const agent = scripted({
    planner: [plannerAnswer()],
    reviewer: [(opts) => {
      assert.notEqual(opts.cwd, t.root);
      assert.ok(existsSync(join(opts.cwd, 'docs/plans/demo/plan.md')), 'the snapshot has the current plan');
      writeFileSync(join(opts.cwd, 'app.js'), 'oops');
      return review(1);
    }],
  });
  const { code } = await t.go(agent);
  assert.equal(code, EXIT.approved);
  assert.equal(readFileSync(join(t.root, 'app.js'), 'utf8'), 'export const add = (a, b) => a + b;\n');
  assert.match(t.logs.join('\n'), /changed files in its snapshot \(discarded\): M app\.js/);
  assert.match(agent.calls.find((c) => c.role === 'reviewer').prompt, new RegExp(agent.calls.find((c) => c.role === 'reviewer').cwd));
});

test('confirm-go: arbiter refuses, the planner revises with the binding changes', async () => {
  const t = setup({ flags: { confirmGo: true } });
  const agent = scripted({
    planner: [plannerAnswer(), plannerAnswer({ decisionsText: decisions(1, {}) })],
    reviewer: [review(1), review(2)],
    arbiter: [goRuling('no-go', '- add a rollback step'), goRuling('go')],
  });
  const { code, state } = await t.go(agent);
  assert.equal(code, EXIT.approved);
  assert.match(agent.calls.filter((c) => c.role === 'planner')[1].prompt, /add a rollback step/);
  assert.equal(state.round, 2);
});

test('a brief placeholder stops the run', async () => {
  const t = setup({ brief: '' });
  await assert.rejects(t.go(scripted({})), /Write the brief first/);
});
