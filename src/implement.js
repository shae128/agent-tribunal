// tribunal implement: build an approved plan step by step in its own git worktree, with an independent code
// review of every step. See docs/design.md, "Implement phase".
//
// Where things live:
//   <worktree>/                          branch tribunal/<topic>, a second checkout of the same repository
//   <worktree>/<plansDir>/<topic>/impl/  committed records: reports, test logs, reviews, decisions
//   <worktree>/<plansDir>/<topic>/.runs/ ignored: implement.json (the state), prompts, raw agent output, diffs
// Tribunal makes every commit itself; agents never commit. The root checkout is never written, except the
// logs of a failed setup or baseline, under its ignored .runs/.

import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, copyFileSync } from 'node:fs';
import { join, relative, dirname, basename, isAbsolute } from 'node:path';
import { runAgent as defaultRunAgent } from './adapters/index.js';
import * as defaultGit from './git.js';
import { runShell as defaultRunShell } from './proc.js';
import { assertSafePath, assertNoSymlinkPath, realpathOfExisting } from './paths.js';
import { render, retryNote } from './prompts.js';
import { topicPaths, loadState, callRole, hasChanges, agentUsageLines, MODEL_SOURCE } from './loop.js';
import {
  parseRolloutSteps, validateReview, validateRulings, validateGoRuling, validateDevReport, parseQuestions,
  renderQuestions, saysSomething, SERIOUS, CLOSING_STATUSES,
} from './validate.js';
import { EXIT, TribunalError } from './errors.js';

export const IMPL_ROLES = ['developer', 'reviewer', 'arbiter'];
const STEP_ID = 'S\\d+\\.\\d+\\.\\d+';
const read = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : '');
const usage = (msg) => new TribunalError(msg, EXIT.usage);
export const branchFor = (topic) => `tribunal/${topic}`;

export function implPaths(worktree, plansDir, topic) {
  const p = topicPaths(worktree, plansDir, topic);
  const implDir = join(p.topicDir, 'impl');
  return {
    ...p,
    implDir,
    statePathImpl: join(p.runsDir, 'implement.json'),
    implDecisionsPath: join(implDir, 'decisions.md'),
    report: (n, r, kind) => join(implDir, `step-${n}-r${r}-${kind}-report.md`),
    tests: (n, r, kind) => join(implDir, `step-${n}-r${r}-${kind}-tests.txt`),
    review: (n, r) => join(implDir, `step-${n}-review-${r}.md`),
  };
}

/** Where a new implementation worktree goes: <parent>/<repo>-<topic>. */
export function worktreeLocation(root, cfg, topic) {
  const parent = cfg.implement?.worktreeDir || join(dirname(root), `${basename(root)}.tribunal`);
  return { parent, path: join(parent, `${basename(root)}-${topic}`) };
}

/** The implementation of a topic, if one exists: { worktree, paths, state } (state null if unreadable). */
export function findImplementation({ root, cfg, topic, git = defaultGit }) {
  let list;
  try { list = git.worktrees(root); } catch { return null; }
  const wt = list.find((w) => w.branch === `refs/heads/${branchFor(topic)}`);
  if (!wt) return null;
  if (git.realPath(wt.path) === git.realPath(root)) {
    throw usage(`Branch ${branchFor(topic)} is checked out in your main checkout (${root}). Switch to another branch first.`);
  }
  const paths = implPaths(wt.path, cfg.plansDir, topic);
  let state = null;
  try { state = JSON.parse(readFileSync(paths.statePathImpl, 'utf8')); } catch { /* none */ }
  return { worktree: wt.path, paths, state };
}

/** The test and setup commands for a new implementation, and where each came from. */
function resolveCommands(cfg, opts, worktree) {
  const sourceName = (k) => (cfg.implementSources?.[k] === 'repo' ? '.tribunal.json' : 'your user config');
  let test = null;
  let testSource = 'none found';
  if (opts.noTests) testSource = '--no-tests';
  else if (opts.testCommand) [test, testSource] = [opts.testCommand, '--test'];
  else if (cfg.implement?.testCommand) [test, testSource] = [cfg.implement.testCommand, sourceName('testCommand')];
  else {
    try {
      const pkg = JSON.parse(readFileSync(join(worktree, 'package.json'), 'utf8'));
      const script = pkg.scripts?.test;
      if (script && !/no test specified/.test(script)) [test, testSource] = ['npm test', 'package.json'];
    } catch { /* no package.json */ }
  }
  let setup = null;
  let setupSource = 'none';
  if (opts.setupCommand) [setup, setupSource] = [opts.setupCommand, '--setup'];
  else if (cfg.implement?.setupCommand) [setup, setupSource] = [cfg.implement.setupCommand, sourceName('setupCommand')];
  return { test, testSource, setup, setupSource };
}

// ---------------------------------------------------------------- entry point

/**
 * Run the implementation of an approved plan from wherever its state says it is, until it ends or pauses.
 * cfg: as loaded by cli.js (cfg.developer, cfg.roles.reviewer/arbiter resolved). opts: per-run overrides
 * { testCommand, noTests, setupCommand, allowFailingBaseline, maxRounds, through }.
 * deps (for tests): { runAgent, git, runShell, log, env }.
 */
export async function implement({ root, topic, cfg, opts = {}, deps = {} }) {
  const ctx = {
    mainRoot: root, topic, cfg, opts,
    runAgent: deps.runAgent ?? defaultRunAgent,
    git: deps.git ?? defaultGit,
    runShell: deps.runShell ?? defaultRunShell,
    log: deps.log ?? ((m) => process.stderr.write(`[tribunal] ${m}\n`)),
    env: deps.env ?? process.env,
    seq: 0,
    isRepo: true,
  };
  if (!ctx.git.repoRoot(root)) throw usage('"tribunal implement" needs a git repository: the code is built on its own branch.');
  const found = findImplementation({ root, cfg, topic, git: ctx.git });
  if (found && !found.state) {
    throw usage(`Branch ${branchFor(topic)} exists in ${found.worktree} but has no tribunal state. Remove it (git worktree remove ${found.worktree}; git branch -D ${branchFor(topic)}) or rename it, then run again.`);
  }
  if (!found && ctx.git.branchExists(root, branchFor(topic))) {
    throw usage(`Branch ${branchFor(topic)} already exists and is not a tribunal implementation. Delete or rename it first.`);
  }
  if (found) attach(ctx, found);
  else await start(ctx);
  ctx.seq = ctx.state.history.length;

  try {
    recover(ctx);
    for (;;) {
      const s = ctx.state;
      if (s.next === 'done') return finish(ctx);
      const step = s.steps[s.current - 1];
      s.status = 'running';
      let pause = null;
      switch (s.next) {
        case 'gate': pause = gate(ctx, step); break;
        case 'develop': case 'revise': case 'amend': case 'finalize': pause = await developerTurn(ctx, step, s.next); break;
        case 'review': pause = await codeReview(ctx, step); break;
        case 'arbitrate': await disputes(ctx, step); break;
        case 'cap': pause = await cap(ctx, step); break;
        default: throw new TribunalError(`Unknown next step "${s.next}" in ${ctx.paths.statePathImpl}.`);
      }
      save(ctx);
      if (pause) return pause;
    }
  } catch (e) {
    if (ctx.state) {
      ctx.state.status = 'failed';
      ctx.state.lastError = e.message;
      save(ctx);
    }
    throw e;
  }
}

function attach(ctx, found) {
  ctx.worktree = found.worktree;
  ctx.paths = found.paths;
  ctx.state = found.state;
  ctx.rel = relTopic(ctx);
  const s = ctx.state;
  // Roles: cli.js resolved them with the pinned ones as a layer, so flags still win.
  s.roles = currentRoles(ctx.cfg);
  if (ctx.opts.maxRounds != null) s.settings.maxRounds = Number(ctx.opts.maxRounds);
  if (ctx.cfg.timeoutMinutes) s.settings.timeoutMinutes = ctx.cfg.timeoutMinutes;
  if (ctx.opts.testCommand || ctx.opts.noTests) {
    ctx.log('note: the test command is fixed when an implementation starts; --test / --no-tests are ignored now.');
  }
}

const currentRoles = (cfg) => ({
  developer: pick(cfg.developer),
  reviewer: pick(cfg.roles.reviewer),
  arbiter: pick(cfg.roles.arbiter),
});
const pick = (r) => ({ agent: r.agent, model: r.model ?? null, ...(r.extraArgs?.length ? { extraArgs: r.extraArgs } : {}) });

const relTopic = (ctx) => relative(ctx.git.realPath(ctx.worktree), ctx.git.realPath(ctx.paths.topicDir));

// ---------------------------------------------------------------- first run

async function start(ctx) {
  const { mainRoot: root, cfg, topic, git } = ctx;
  const rootPaths = topicPaths(root, cfg.plansDir, topic);
  if (!existsSync(rootPaths.statePath)) throw usage(`No topic "${topic}" here. Plan it first: tribunal init ${topic}, then tribunal run ${topic}.`);
  const plan = loadState(rootPaths);
  if (!['approved', 'approved-by-arbiter'].includes(plan.status)) {
    throw usage(`The plan for "${topic}" is ${plan.status}, not approved. Finish it first: tribunal run ${topic}`);
  }
  const steps = parseRolloutSteps(read(rootPaths.planPath));
  if (!steps.length) throw usage(`${rootPaths.planPath} has no numbered steps in its rollout section ("1. …"), so there is nothing to build step by step.`);
  const dirty = git.statusLines(root);
  if (dirty.length) {
    throw usage(`Commit your changes first (the plan folder included): the implementation branch starts from your last commit.\n  ${dirty.slice(0, 10).join('\n  ')}`);
  }
  const { parent, path } = worktreeLocation(root, cfg, topic);
  if (existsSync(path)) throw usage(`${path} already exists. Move it away, or set implement.worktreeDir in your user config.`);
  const realRoot = git.realPath(root);
  const relToRoot = relative(realRoot, realpathOfExisting(path));
  if (!relToRoot.startsWith('..') && !isAbsolute(relToRoot)) {
    throw usage(`The implementation worktree must be outside the repository, not ${path}. Set implement.worktreeDir in your user config.`);
  }
  mkdirSync(parent, { recursive: true });
  assertSafePath({ root: parent, target: path, strictFrom: parent });

  const branch = branchFor(topic);
  git.addWorktree(root, path, branch);
  // The same spelling git worktree list gives on later runs (on macOS /var is /private/var).
  ctx.worktree = git.realPath(path);
  ctx.paths = implPaths(ctx.worktree, cfg.plansDir, topic);
  ctx.rel = relTopic(ctx);
  mkdirSync(ctx.paths.runsDir, { recursive: true });
  const cmds = resolveCommands(cfg, ctx.opts, ctx.worktree);
  const base = git.head(ctx.worktree);
  ctx.state = {
    version: 1, topic, branch, worktree: ctx.worktree, base, createdAt: new Date().toISOString(),
    roles: currentRoles(cfg),
    settings: {
      testCommand: cmds.test, setupCommand: cmds.setup, maxRounds: Number(ctx.opts.maxRounds ?? cfg.implement?.maxRounds ?? 2),
      allowFailingBaseline: Boolean(ctx.opts.allowFailingBaseline), timeoutMinutes: cfg.timeoutMinutes,
    },
    baseline: null, expectedHead: base, turn: null, awaiting: null,
    steps: steps.map((s) => ({
      n: s.n, title: s.title, text: s.text, status: 'pending', round: 0, base: null,
      openItems: [], disputed: [], upheld: [], reviews: {}, tests: {},
    })),
    current: 1, next: 'gate', status: 'starting', history: [],
  };
  save(ctx);
  ctx.log(`implementation worktree: ${ctx.worktree} (branch ${branch}, from ${base.slice(0, 8)})`);
  ctx.log(`roles: ${IMPL_ROLES.map((r) => `${r}=${ctx.state.roles[r].agent}`).join('  ')}`);
  if (ctx.state.roles.developer.agent === ctx.state.roles.reviewer.agent) {
    ctx.log(`warning: the developer and the reviewer are both ${ctx.state.roles.reviewer.agent}; a different reviewer gives a more independent review.`);
  }
  ctx.log(`setup command: ${cmds.setup ? `${cmds.setup}  (from ${cmds.setupSource})` : 'none'}`);
  ctx.log(`test command:  ${cmds.test ? `${cmds.test}  (from ${cmds.testSource})` : `none (${cmds.testSource}); steps are not gated on tests`}`);
  for (const w of cfg.warnings || []) ctx.log(`warning: ${w}`);

  const timeoutMs = cfg.timeoutMinutes * 60000;
  if (cmds.setup) {
    ctx.log(`setup: ${cmds.setup}…`);
    const r = await ctx.runShell(cmds.setup, { cwd: ctx.worktree, timeoutMs, env: testEnv(ctx.env) });
    const log = writeLog(ctx, 'setup.txt', cmds.setup, r);
    if (r.code !== 0 || r.timedOut) abortStart(ctx, rootPaths, [log], `The setup command failed (exit ${r.code}${r.timedOut ? ', timed out' : ''}).`);
  }
  if (cmds.test) {
    ctx.log(`baseline tests: ${cmds.test}…`);
    const r = await ctx.runShell(cmds.test, { cwd: ctx.worktree, timeoutMs, env: testEnv(ctx.env) });
    const log = writeLog(ctx, 'baseline-tests.txt', cmds.test, r);
    const ok = r.code === 0 && !r.timedOut;
    ctx.state.baseline = { ran: true, ok, log: relative(ctx.worktree, log) };
    if (!ok && !ctx.state.settings.allowFailingBaseline) {
      abortStart(ctx, rootPaths, [log], `The tests already fail before any change (exit ${r.code}${r.timedOut ? ', timed out' : ''}).`);
    }
    if (!ok) ctx.log('warning: the baseline tests fail; with --allow-failing-baseline the results are shown to reviewers but do not gate steps.');
    else ctx.log('baseline tests pass');
  } else {
    ctx.state.baseline = { ran: false, ok: true };
  }
  ctx.state.status = 'running';
  save(ctx);
}

const testEnv = (env) => ({ ...env, CI: env.CI ?? '1' });

function writeLog(ctx, name, command, r) {
  const path = join(ctx.paths.runsDir, name);
  assertNoSymlinkPath(ctx.paths.runsDir, path);
  writeFileSync(path, `$ ${command}\nexit: ${r.code}${r.timedOut ? ' (timed out)' : ''}\n\n${r.output}`);
  return path;
}

/** Setup or baseline failed on the first run: keep the logs, remove what this run created, explain. */
function abortStart(ctx, rootPaths, logs, why) {
  mkdirSync(rootPaths.runsDir, { recursive: true });
  const kept = logs.map((l) => {
    const dest = join(rootPaths.runsDir, `implement-${basename(l)}`);
    assertNoSymlinkPath(rootPaths.runsDir, dest);
    copyFileSync(l, dest);
    return dest;
  });
  ctx.git.removeWorktree(ctx.mainRoot, ctx.worktree, ctx.state.branch);
  ctx.state = null;
  throw usage(`${why} Nothing was built; the worktree and branch were removed.
Log: ${kept.join(', ')}
Then either:
  - install dependencies first: tribunal implement ${ctx.topic} --setup "npm ci"   (or your project's install command)
  - fix the failing tests, commit, and run again
  - or start anyway: tribunal implement ${ctx.topic} --allow-failing-baseline   (tests then do not gate steps)`);
}

// ---------------------------------------------------------------- state, commits, recovery

function save(ctx) {
  if (!ctx.state) return;
  assertNoSymlinkPath(ctx.paths.runsDir, ctx.paths.statePathImpl);
  mkdirSync(ctx.paths.runsDir, { recursive: true });
  writeFileSync(ctx.paths.statePathImpl, JSON.stringify(ctx.state, null, 2) + '\n');
}

const trailer = (ctx, n, r, kind) => `Tribunal: topic=${ctx.topic} step=${n} round=${r} kind=${kind}`;

/** Commit pathspecs in the worktree and move expectedHead. Returns the sha or null (nothing to commit). */
function commit(ctx, pathspecs, message, tr) {
  let sha;
  try {
    sha = ctx.git.commitStaged(ctx.worktree, pathspecs, `tribunal(${ctx.topic}): ${message}`, tr);
  } catch (e) {
    throw new TribunalError(`git commit failed in ${ctx.worktree}: ${String(e.stderr || e.message).trim().split('\n').slice(0, 5).join(' | ')}`);
  }
  if (sha) {
    ctx.state.expectedHead = sha;
    save(ctx);
  }
  return sha;
}

const codeSpecs = (ctx) => ['.', `:(exclude)${ctx.rel}`];
const implSpec = (ctx) => join(ctx.rel, 'impl');

/**
 * The worktree is on its branch and at the commit tribunal last made. adopt: accept one tribunal commit made
 * just before a crash (its parent is the expected head and it carries this topic's trailer).
 */
function assertWorktree(ctx, { adopt = false } = {}) {
  const s = ctx.state;
  const branch = ctx.git.currentBranch(ctx.worktree);
  if (branch !== `refs/heads/${s.branch}`) {
    throw new TribunalError(`The worktree ${ctx.worktree} is not on ${s.branch} (it is on ${branch || 'a detached HEAD'}). Tribunal does not repair this: check it out again, then run again.`);
  }
  const head = ctx.git.head(ctx.worktree);
  if (head === s.expectedHead) return;
  if (adopt) {
    const info = ctx.git.commitInfo(ctx.worktree, head);
    if (info.parents[0] === s.expectedHead && info.message.includes(`Tribunal: topic=${ctx.topic} `)) {
      ctx.log(`note: adopting tribunal's own commit ${head.slice(0, 8)} made before an interruption`);
      s.expectedHead = head;
      return;
    }
  }
  throw new TribunalError(`The worktree ${ctx.worktree} is at ${head?.slice(0, 8)}, but tribunal expected ${s.expectedHead.slice(0, 8)}: something committed, reset or rebased it. Tribunal does not repair this; restore ${s.branch} to ${s.expectedHead.slice(0, 8)} or start a new topic.`);
}

/** Start of every run: roll back an interrupted headless developer turn; otherwise the worktree must be clean. */
function recover(ctx) {
  const s = ctx.state;
  if (s.turn && !s.awaiting) {
    const branch = ctx.git.currentBranch(ctx.worktree);
    if (branch !== `refs/heads/${s.branch}`) assertWorktree(ctx);
    ctx.log(`note: an interrupted developer turn (step ${s.turn.step} ${s.turn.kind}) is rolled back to ${s.turn.startHead.slice(0, 8)} and redone`);
    ctx.git.resetHard(ctx.worktree, s.turn.startHead);
    s.expectedHead = s.turn.startHead;
    s.turn = null;
    save(ctx);
    return;
  }
  assertWorktree(ctx, { adopt: !s.awaiting });
  if (s.awaiting) return; // the calling agent's edits are waiting to be checked: never touch them
  const dirty = ctx.git.statusLines(ctx.worktree);
  if (dirty.length) {
    throw new TribunalError(`The worktree ${ctx.worktree} has uncommitted changes tribunal did not make:\n  ${dirty.slice(0, 10).join('\n  ')}\nCommit or discard them there, then run again.`);
  }
}

function pushHistory(ctx, entry) {
  ctx.state.history.push({ at: new Date().toISOString(), ...entry });
}

// ---------------------------------------------------------------- owner gate

const beforeStep = (q, n) => new RegExp(`\\bstep\\s*${n}\\b`, 'i').test(q.before);

function gate(ctx, step) {
  const s = ctx.state;
  const open = parseQuestions(read(ctx.paths.questionsPath)).filter((q) => q.status === 'open');
  const blocking = open.filter((q) => beforeStep(q, step.n));
  if (blocking.length) {
    s.status = 'needs-owner';
    ctx.log(`paused before step ${step.n}: the owner must answer ${blocking.map((q) => q.id).join(', ')} first.`);
    for (const q of blocking) ctx.log(`  ${q.id}: ${q.question}  [recommended: ${q.recommended}]`);
    ctx.log(`Answer with: tribunal answer ${ctx.topic} <Qid> "<answer>", then: tribunal implement ${ctx.topic}`);
    return { code: EXIT.needsOwner, state: s };
  }
  if (step.n === 1) {
    const loose = open.filter((q) => !/\bstep\s*\d+\b/i.test(q.before));
    for (const q of loose) ctx.log(`note: open question ${q.id} ("before ${q.before}") names no step, so it does not pause the build.`);
  }
  step.status = 'active';
  step.base = s.expectedHead;
  step.round = 0;
  s.next = 'develop';
  ctx.log(`step ${step.n} of ${s.steps.length}: ${step.title}`);
  return null;
}

// ---------------------------------------------------------------- developer turns

const relPath = (ctx, abs) => relative(ctx.worktree, abs);

function testNote(ctx) {
  const s = ctx.state;
  if (!s.settings.testCommand) return 'No test command is configured, so no automated tests run: say in your report how you checked your work.';
  const gating = s.baseline?.ok || !s.settings.allowFailingBaseline;
  return `After your turn tribunal runs "${s.settings.testCommand}" and shows the result to the reviewer${gating ? '; failing tests block the step' : ' (tests do not gate steps: they already failed before the build)'}.`;
}

function reportContract(ctx, step, kind, R, reviewRound, findings, self, reportPath) {
  const lines = [];
  if (self) {
    lines.push(`Output. Write your report to ${reportPath} (a new file), in this structure, then run:`, `  tribunal implement ${ctx.topic}`, 'Do not commit: tribunal tests and commits your work.', '');
  } else {
    lines.push('Your final answer is ONLY your report, in this structure (headings verbatim, nothing before it):', '');
  }
  lines.push(
    '## Summary', 'What you built or changed, in a few sentences.', '',
    '## Files changed', 'One line per file: path and what changed.', '',
    '## Tests', 'Tests you added or changed, and how you checked the work.', '',
    '## Deviations from the plan', 'Anything you did differently from the plan or the step, and why (a project rule that conflicted, for', 'example); or "none".',
  );
  if (kind === 'revise') {
    lines.push(
      '', `## Decisions on step ${step.n} review ${reviewRound}`,
      `### S${step.n}.${reviewRound}.1 accepted`, 'Evidence: what you checked (file:line).', 'Addressed in: what you changed (file:line).',
      `### S${step.n}.${reviewRound}.2 rejected`, 'Evidence: why the finding does not hold (file:line).',
      `One entry per finding of review ${reviewRound}, each "accepted", "partly" or "rejected": ${findings.map((f) => `${f.id} [${f.severity}]`).join(', ') || '(none)'}.`,
    );
  }
  return lines.join('\n');
}

function developerPrompt(ctx, step, kind, R, { self, retry = '', reportPath }) {
  const s = ctx.state;
  const p = ctx.paths;
  const reviewRound = kind === 'revise' ? step.round : null;
  const findings = kind === 'revise' ? step.reviews[reviewRound].findings : [];
  const failing = step.openItems.find((o) => o.tribunal);
  const failingNote = failing ? `\nThe tests fail (log: ${join(ctx.worktree, failing.log)}): make them pass. Tribunal tracks this itself.\n` : '';
  let task;
  let extraFiles = '';
  let kindSection = '';
  if (kind === 'develop') {
    task = `build step ${step.n} of the plan.`;
  } else if (kind === 'revise') {
    task = `fix step ${step.n} after code review ${reviewRound} (this is round ${R}).`;
    extraFiles = `- Code review ${reviewRound} (the findings to address): ${p.review(step.n, reviewRound)}\n`;
    kindSection = `\nThe reviewer found problems. For EVERY finding of review ${reviewRound}: check it against the code yourself, then fix it
(accepted), fix the part that holds (partly), or reject it with evidence (rejected). Reviewers are sometimes
wrong: do not accept blindly, and do not reject without evidence.\n${failingNote}`;
  } else if (kind === 'amend') {
    task = `apply the arbiter's rulings to step ${step.n}.`;
    extraFiles = `- Arbiter rulings (see "Arbiter rulings on step ${step.n}"): ${p.implDecisionsPath}\n`;
    kindSection = `\nThe arbiter upheld these findings against your earlier decision; fix them now (binding):\n${step.upheld.map((id) => `- ${id}`).join('\n')}\n${failingNote}`;
  } else {
    task = `make the arbiter's last required changes to step ${step.n}.`;
    kindSection = `\nThe arbiter will accept the step once these changes are made (binding; there is no further review):\n${step.mustChange}\n${failingNote}`;
  }
  return render('developer', {
    task, root: ctx.worktree, branch: s.branch, briefPath: p.briefPath, planPath: p.planPath, decisionsPath: p.decisionsPath,
    implDecisions: existsSync(p.implDecisionsPath) ? `\n- Decisions during this build (verdicts, arbiter rulings): ${p.implDecisionsPath}` : '',
    questionsPath: p.questionsPath, extraFiles, step: step.n, stepCount: s.steps.length, stepText: step.text, kindSection,
    testNote: testNote(ctx), topicDir: ctx.rel,
    outputContract: reportContract(ctx, step, kind, R, reviewRound, findings, self, reportPath),
    retryNote: retry,
  });
}

function topicChanges(ctx) {
  return ctx.git.statusLines(ctx.worktree, [ctx.rel]).map((l) => l.slice(3).replace(/^"|"$/g, ''));
}
const hasCodeChanges = (ctx) => ctx.git.statusLines(ctx.worktree, codeSpecs(ctx)).length > 0;

function rollback(ctx, sha) {
  ctx.git.resetHard(ctx.worktree, sha);
  ctx.state.expectedHead = sha;
}

async function developerTurn(ctx, step, kind) {
  const s = ctx.state;
  const R = kind === 'develop' ? 1 : kind === 'revise' ? step.round + 1 : step.round;
  const reviewRound = kind === 'revise' ? step.round : null;
  const findings = kind === 'revise' ? step.reviews[reviewRound].findings : [];
  const dev = s.roles.developer;
  const reportPath = ctx.paths.report(step.n, R, kind);
  const checkReport = (text) => {
    const v = validateDevReport(text, { kind, step: step.n, reviewRound, findings });
    const errors = [...v.errors];
    if (kind === 'develop' && !hasCodeChanges(ctx) && !saysSomething(v.data.deviations)) {
      errors.push('No code changes were made. Implement the step, or explain under "## Deviations from the plan" why it needs no code change.');
    }
    return { errors, data: v.data };
  };

  if (dev.agent === 'self') {
    const a = s.awaiting;
    if (!a || a.kind !== kind || a.step !== step.n || a.round !== R) {
      assertWorktree(ctx);
      if (existsSync(reportPath)) throw new TribunalError(`${reportPath} already exists; it must be written new in this turn.`);
      mkdirSync(ctx.paths.implDir, { recursive: true });
      const prompt = developerPrompt(ctx, step, kind, R, { self: true, reportPath });
      const promptPath = join(ctx.paths.runsDir, `self-step-${step.n}-r${R}-${kind}.prompt.md`);
      assertNoSymlinkPath(ctx.paths.runsDir, promptPath);
      writeFileSync(promptPath, prompt);
      s.turn = { kind, step: step.n, round: R, startHead: s.expectedHead };
      s.awaiting = { kind, step: step.n, round: R, promptPath, reportPath };
      s.status = 'your-turn';
      ctx.log(`your turn (developer = self): follow ${promptPath}; edit code in ${ctx.worktree}; then run "tribunal implement ${ctx.topic}" again`);
      return { code: EXIT.yourTurn, state: s, promptPath };
    }
    assertWorktree(ctx);
    const errors = [];
    const own = relPath(ctx, reportPath);
    const others = topicChanges(ctx).filter((f) => f !== own);
    if (others.length) errors.push(`Only ${own} may change in the plan folder; undo your changes to: ${others.join(', ')}.`);
    let data = {};
    if (!existsSync(reportPath)) errors.push(`The report is not written yet: ${reportPath}.`);
    else {
      const c = checkReport(read(reportPath));
      errors.push(...c.errors);
      data = c.data;
    }
    if (errors.length) {
      a.errors = errors;
      s.status = 'your-turn';
      ctx.log(`your turn: the developer work is not ready:\n  - ${errors.join('\n  - ')}`);
      return { code: EXIT.yourTurn, state: s, errors, promptPath: a.promptPath };
    }
    pushHistory(ctx, { step: `step${step.n}-${kind}-r${R}`, role: 'developer', agent: 'self', attempt: 1, ok: true, ms: 0, model: null, modelSource: MODEL_SOURCE.none, usage: null });
    return completeTurn(ctx, step, kind, R, read(reportPath), data, { self: true });
  }

  assertWorktree(ctx);
  s.turn = { kind, step: step.n, round: R, startHead: s.expectedHead };
  save(ctx);
  let errors = [];
  let violations = 0;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const callId = `${String(++ctx.seq).padStart(3, '0')}-step${step.n}-r${R}-${kind}-developer-${dev.agent}-a${attempt}`;
    const prompt = developerPrompt(ctx, step, kind, R, { self: false, retry: retryNote(errors) });
    ctx.log(`step ${step.n} ${kind}: developer = ${dev.agent}${attempt > 1 ? ' (retry)' : ''}…`);
    const res = await ctx.runAgent(dev.agent, {
      prompt, cwd: ctx.worktree, access: 'write', runDir: ctx.paths.runsDir, callId,
      timeoutMs: s.settings.timeoutMinutes * 60000, model: dev.model, extraArgs: dev.extraArgs ?? [],
    });
    pushHistory(ctx, {
      step: `step${step.n}-${kind}-r${R}`, role: 'developer', agent: dev.agent, attempt, ok: res.ok, ms: res.durationMs,
      model: res.modelReported || dev.model || null,
      modelSource: res.modelReported ? MODEL_SOURCE.reported : dev.model ? MODEL_SOURCE.requested : MODEL_SOURCE.none,
      usage: res.usage ?? null, error: res.error,
    });
    assertWorktree(ctx); // an agent that committed, reset or switched branches stops the run
    if (!res.ok) {
      ctx.log(`step ${step.n} ${kind}: ${dev.agent} failed: ${res.error}`);
      rollback(ctx, s.turn.startHead);
      errors = [`The previous attempt did not complete (${res.error}); its changes were undone. Do the whole task again.`];
      continue;
    }
    const touched = topicChanges(ctx);
    if (touched.length) {
      violations++;
      ctx.log(`step ${step.n} ${kind}: ${dev.agent} changed the plan folder (${touched.join(', ')}); undone`);
      rollback(ctx, s.turn.startHead);
      if (violations >= 2) throw new TribunalError(`The developer (${dev.agent}) changed files in the plan folder twice (${touched.join(', ')}). Step ${step.n} stopped.`);
      errors = [`You changed files under ${ctx.rel}, which is not allowed: ${touched.join(', ')}. All your changes were undone; do the task again without touching that folder.`];
      continue;
    }
    const c = checkReport(res.text);
    if (!c.errors.length) return completeTurn(ctx, step, kind, R, res.text, c.data, { self: false });
    s.history[s.history.length - 1].ok = false;
    s.history[s.history.length - 1].structureErrors = c.errors;
    ctx.log(`step ${step.n} ${kind}: the report failed the structure check: ${c.errors.slice(0, 4).join(' | ')}`);
    const codeOnly = c.errors.every((e) => e.startsWith('No code changes'));
    errors = codeOnly ? c.errors : ['Your code changes are kept. Answer again with only a corrected report (same task, same code).', ...c.errors];
  }
  throw new TribunalError(`The developer (${dev.agent}) failed twice at step ${step.n} (${kind}). Raw output in ${ctx.paths.runsDir}. Last problems: ${errors.join(' | ')}. Run again to retry this turn from the start.`);
}

async function runTests(ctx, step, R, kind) {
  const s = ctx.state;
  const path = ctx.paths.tests(step.n, R, kind);
  mkdirSync(ctx.paths.implDir, { recursive: true });
  assertSafePath({ root: ctx.worktree, target: path, strictFrom: ctx.paths.topicDir });
  const cmd = s.settings.testCommand;
  if (!cmd) {
    writeFileSync(path, 'No automated tests were run: no test command is configured.\n');
    return { ran: false, ok: true, gating: false, log: relPath(ctx, path) };
  }
  ctx.log(`step ${step.n} ${kind}: tests: ${cmd}…`);
  const r = await ctx.runShell(cmd, { cwd: ctx.worktree, timeoutMs: s.settings.timeoutMinutes * 60000, env: testEnv(ctx.env) });
  writeFileSync(path, `$ ${cmd}\nexit: ${r.code}${r.timedOut ? ' (timed out)' : ''}\n\n${r.output}`);
  const ok = r.code === 0 && !r.timedOut;
  const gating = Boolean(s.baseline?.ok) || !s.settings.allowFailingBaseline;
  ctx.log(`step ${step.n} ${kind}: tests ${ok ? 'pass' : `fail (exit ${r.code})`}${gating ? '' : ' (not gating)'}`);
  return { ran: true, ok, gating, code: r.code, log: relPath(ctx, path) };
}

/** Tribunal owns the test blocker: one S<N>.<R>.0 while gating tests fail, none once they pass. */
function applyTestGate(step, R, t) {
  step.openItems = step.openItems.filter((o) => !o.tribunal);
  if (t.ran && t.gating && !t.ok) {
    step.openItems.push({ id: `S${step.n}.${R}.0`, severity: 'blocker', title: 'Tests fail', tribunal: true, log: t.log });
  }
}
const testsBlock = (step) => step.openItems.some((o) => o.tribunal);

async function completeTurn(ctx, step, kind, R, report, data, { self }) {
  const s = ctx.state;
  const dev = s.roles.developer;
  const reportPath = ctx.paths.report(step.n, R, kind);
  mkdirSync(ctx.paths.implDir, { recursive: true });
  assertSafePath({ root: ctx.worktree, target: reportPath, strictFrom: ctx.paths.topicDir });
  if (!self) writeFileSync(reportPath, report.trim() + '\n');
  if (kind === 'revise' && data.decisions?.block) {
    ensureImplDecisions(ctx);
    appendFileSync(ctx.paths.implDecisionsPath, `\n${data.decisions.block}\n`);
  }
  const t = await runTests(ctx, step, R, kind);
  commit(ctx, codeSpecs(ctx), `step ${step.n} round ${R} ${kind} (${dev.agent})`, trailer(ctx, step.n, R, kind));
  commit(ctx, [implSpec(ctx)], `step ${step.n} round ${R} ${kind} report and tests`, trailer(ctx, step.n, R, `${kind}-records`));
  step.round = R;
  step.lastReport = relPath(ctx, reportPath);
  step.tests[`r${R}-${kind}`] = t;
  step.lastTests = t;
  applyTestGate(step, R, t);
  s.turn = null;
  s.awaiting = null;

  if (kind === 'revise') {
    const sev = Object.fromEntries(step.reviews[R - 1].findings.map((f) => [f.id, f.severity]));
    step.disputed = Object.entries(data.decisions?.entries || {})
      .filter(([id, d]) => d.verdict !== 'accepted' && SERIOUS.has(sev[id]) && step.openItems.some((o) => o.id === id))
      .map(([id, d]) => ({ id, severity: sev[id], verdict: d.verdict }));
    s.next = step.disputed.length ? 'arbitrate' : 'review';
    if (step.disputed.length) ctx.log(`step ${step.n}: disputes for the arbiter: ${step.disputed.map((d) => `${d.id} (${d.verdict})`).join(', ')}`);
    return null;
  }
  if (kind === 'amend') {
    step.upheld = [];
    s.next = 'review';
    return null;
  }
  if (kind === 'finalize') {
    delete step.mustChange;
    if (testsBlock(step)) return noGo(ctx, step, 'the tests fail after the arbiter\'s last changes');
    return stepDone(ctx, step);
  }
  s.next = 'review';
  return null;
}

// ---------------------------------------------------------------- review, arbiter

function ensureImplDecisions(ctx) {
  mkdirSync(ctx.paths.implDir, { recursive: true });
  assertSafePath({ root: ctx.worktree, target: ctx.paths.implDecisionsPath, strictFrom: ctx.paths.topicDir });
  if (!existsSync(ctx.paths.implDecisionsPath)) {
    writeFileSync(ctx.paths.implDecisionsPath, '# Decisions during the build\n\nDeveloper verdicts on each code review finding, and arbiter rulings. Append-only.\n');
  }
}

function stepDiff(ctx, step) {
  const d = ctx.git.run(ctx.worktree, ['diff', step.base, ctx.state.expectedHead, '--', ...codeSpecs(ctx)]);
  const path = join(ctx.paths.runsDir, `step-${step.n}-r${step.round}.diff`);
  assertNoSymlinkPath(ctx.paths.runsDir, path);
  writeFileSync(path, d ? d + '\n' : '(no code changes)\n');
  return path;
}

function testsNote(ctx, step, execRoot) {
  const t = step.lastTests;
  if (!t || !t.ran) return 'no automated tests were run (no test command is configured).';
  return `${t.ok ? 'PASS' : `FAIL (exit ${t.code})`}${t.gating ? '' : ' (not gating: the tests already failed before the build)'}; log: ${join(execRoot, t.log)}`;
}

/** A role context for callRole: reviewer and arbiter run read-only against the worktree. */
function roleCtx(ctx) {
  const s = ctx.state;
  const rc = {
    root: ctx.worktree, topic: ctx.topic, paths: ctx.paths, runAgent: ctx.runAgent, git: ctx.git, log: ctx.log,
    env: ctx.env, isRepo: true, state: s, seq: ctx.seq,
    cfg: { ...ctx.cfg, roles: { reviewer: s.roles.reviewer, arbiter: s.roles.arbiter }, timeoutMinutes: s.settings.timeoutMinutes },
  };
  return rc;
}
async function callReadOnly(ctx, role, label, build, validate) {
  const rc = roleCtx(ctx);
  try {
    return await callRole(rc, role, label, build, validate);
  } finally {
    ctx.seq = rc.seq;
  }
}

async function codeReview(ctx, step) {
  const s = ctx.state;
  const R = step.round;
  assertWorktree(ctx);
  const diffPath = stepDiff(ctx, step);
  const open = step.openItems.filter((o) => !o.tribunal);
  const result = await callReadOnly(ctx, 'reviewer', `step${step.n}-review-${R}`, (p, retry, execRoot) => {
    const ip = implPaths(execRoot, ctx.cfg.plansDir, ctx.topic);
    const earlier = Array.from({ length: R - 1 }, (_, i) => ip.review(step.n, i + 1));
    const prev = earlier.length ? `- Earlier reviews of this step: ${earlier.join(', ')}\n- Decisions during the build (the developer's verdicts, arbiter rulings): ${ip.implDecisionsPath}\n` : '';
    return render('code-reviewer', {
      step: step.n, round: R, stepCount: s.steps.length, stepText: step.text, root: execRoot,
      purpose: R === 1 ? 'This is the first review of this step.' : 'Check that earlier findings are really fixed, then look for new problems.',
      briefPath: ip.briefPath, planPath: ip.planPath, questionsPath: ip.questionsPath,
      reportPath: join(execRoot, step.lastReport), diffPath, testsNote: testsNote(ctx, step, execRoot), previousFiles: prev,
      findingByFinding: open.length
        ? 'A. Finding by finding: these earlier findings are still open. For each, read the code and the developer\'s\n' +
          '   decision and check that the fix works. Give a status: Fixed / Partly fixed / Not fixed /\n' +
          '   Fixed differently (acceptable) / Fixed differently (not acceptable).\n' +
          open.map((o) => `   - ${o.id} [${o.severity}] ${o.title}`).join('\n') + '\n'
        : '',
      statusSection: open.length
        ? '## Status of the previous review\'s findings\n| # | severity | status | comment with file:line |\n|---|---|---|---|\n' +
          'One row per open finding listed above, with the id in the first column.\n\n'
        : '',
      lastRoundNote: R >= s.settings.maxRounds
        ? '\nThis is the last review round for this step. Report as blocker or major only what truly must change.\n'
        : '',
      retryNote: retry,
    });
  }, (text) => validateReview(text, {
    round: R, openItems: open,
    newIdPattern: `S${step.n}\\.${R}\\.[1-9]\\d*`, priorIdPattern: `S${step.n}\\.\\d+\\.[1-9]\\d*`, exampleId: `S${step.n}.${R}.1`,
  }));

  const review = result.data;
  const reviewPath = ctx.paths.review(step.n, R);
  assertSafePath({ root: ctx.worktree, target: reviewPath, strictFrom: ctx.paths.topicDir });
  writeFileSync(reviewPath, result.text.trim() + '\n');
  commit(ctx, [implSpec(ctx)], `step ${step.n} review ${R} (${result.agent})`, trailer(ctx, step.n, R, 'review'));

  const stillOpen = open.filter((o) => !CLOSING_STATUSES.has(review.statuses[o.id]));
  const newSerious = review.findings.filter((f) => SERIOUS.has(f.severity));
  step.openItems = [...stillOpen, ...newSerious, ...step.openItems.filter((o) => o.tribunal)];
  step.reviews[R] = { agent: result.agent, verdict: review.verdict, counts: review.counts, findings: review.findings };
  const c = review.counts;
  ctx.log(`step ${step.n} review ${R}: verdict ${review.verdict}; new ${c.blocker} blocker, ${c.major} major, ${c.minor} minor, ${c.nit} nit; ` +
    `${open.length - stillOpen.length}/${open.length} earlier closed${testsBlock(step) ? '; tests fail' : ''}`);

  if (review.verdict === 'go' && step.openItems.length === 0) return stepDone(ctx, step);
  if (review.verdict === 'go' && testsBlock(step) && !newSerious.length && !stillOpen.length) ctx.log(`note: the reviewer said go, but the tests fail`);
  s.next = R >= s.settings.maxRounds ? 'cap' : 'revise';
  return null;
}

async function disputes(ctx, step) {
  const s = ctx.state;
  const reviewRound = step.round - 1;
  const diffPath = stepDiff(ctx, step);
  const result = await callReadOnly(ctx, 'arbiter', `step${step.n}-arbitrate-${reviewRound}`, (p, retry, execRoot) => {
    const ip = implPaths(execRoot, ctx.cfg.plansDir, ctx.topic);
    return render('code-arbiter-disputes', {
      step: step.n, stepCount: s.steps.length, stepText: step.text, root: execRoot, planPath: ip.planPath, diffPath,
      reviewRound, reviewPath: ip.review(step.n, reviewRound), reportPath: join(execRoot, step.lastReport),
      testsNote: testsNote(ctx, step, execRoot),
      disputedList: step.disputed.map((d) => `- ${d.id} [${d.severity}], developer said: ${d.verdict}`).join('\n'),
      retryNote: retry,
    });
  }, (text) => validateRulings(text, { disputed: step.disputed, idPattern: STEP_ID }));

  const body = result.text.replace(/^##\s+Rulings\s*$/m, '').trim();
  ensureImplDecisions(ctx);
  appendFileSync(ctx.paths.implDecisionsPath, `\n## Arbiter rulings on step ${step.n} review ${reviewRound} (${result.agent})\n\n${body}\n`);
  commit(ctx, [implSpec(ctx)], `step ${step.n} arbiter rulings on review ${reviewRound} (${result.agent})`, trailer(ctx, step.n, step.round, 'rulings'));
  const overturned = step.disputed.filter((d) => result.data.rulings[d.id] === 'overturn').map((d) => d.id);
  const upheld = step.disputed.filter((d) => result.data.rulings[d.id] === 'uphold').map((d) => d.id);
  step.openItems = step.openItems.filter((o) => !overturned.includes(o.id));
  step.disputed = [];
  step.upheld = upheld;
  ctx.log(`step ${step.n} arbiter: upheld ${upheld.join(', ') || 'none'}; overturned ${overturned.join(', ') || 'none'}`);
  s.next = upheld.length ? 'amend' : 'review';
}

async function cap(ctx, step) {
  const s = ctx.state;
  const R = step.round;
  const diffPath = stepDiff(ctx, step);
  const result = await callReadOnly(ctx, 'arbiter', `step${step.n}-cap-${R}`, (p, retry, execRoot) => {
    const ip = implPaths(execRoot, ctx.cfg.plansDir, ctx.topic);
    return render('code-arbiter-go', {
      step: step.n, stepCount: s.steps.length, stepText: step.text, maxRounds: s.settings.maxRounds, root: execRoot,
      planPath: ip.planPath, diffPath, round: R, reviewPath: ip.review(step.n, R),
      earlierReviews: R > 1 ? Array.from({ length: R - 1 }, (_, i) => ip.review(step.n, i + 1)).join(', ') : 'none',
      reportPath: join(execRoot, step.lastReport), decisionsPath: ip.implDecisionsPath, testsNote: testsNote(ctx, step, execRoot),
      retryNote: retry,
    });
  }, validateGoRuling);

  ensureImplDecisions(ctx);
  appendFileSync(ctx.paths.implDecisionsPath, `\n## Arbiter ruling on step ${step.n} at the round cap, after review ${R} (${result.agent})\n\n${result.text.replace(/^##\s+Ruling\s*$/m, '').trim()}\n`);
  commit(ctx, [implSpec(ctx)], `step ${step.n} arbiter ruling at the round cap (${result.agent})`, trailer(ctx, step.n, R, 'cap'));
  const { decision, mustChange } = result.data;
  step.arbiter = { decision, mustChange };
  ctx.log(`step ${step.n} arbiter at the round cap: ${decision}`);
  if (decision !== 'go') return noGo(ctx, step, 'the arbiter ruled no-go at the round cap');
  if (hasChanges(mustChange)) {
    step.mustChange = mustChange;
    s.next = 'finalize';
    return null;
  }
  if (testsBlock(step)) return noGo(ctx, step, 'the arbiter said go, but the tests fail');
  return stepDone(ctx, step);
}

// ---------------------------------------------------------------- step and run outcomes

function stepDone(ctx, step) {
  const s = ctx.state;
  step.status = 'done';
  step.openItems = [];
  ctx.log(`step ${step.n} done after ${step.round} round(s)`);
  if (step.n < s.steps.length) {
    s.current = step.n + 1;
    s.next = 'gate';
    const through = Number(ctx.opts.through);
    if (through && step.n >= through) {
      s.status = 'paused';
      ctx.log(`stopped after step ${step.n} (--through ${through}). Continue with: tribunal implement ${ctx.topic}`);
      return { code: EXIT.approved, state: s, through: true };
    }
    return null;
  }
  s.next = 'done';
  s.status = 'done';
  return null;
}

function noGo(ctx, step, why) {
  const s = ctx.state;
  step.status = 'no-go';
  s.status = 'no-go';
  s.next = 'done';
  ctx.log(`step ${step.n} stopped: ${why}. The branch ${s.branch} keeps the work so far (${ctx.worktree}).`);
  return { code: EXIT.noGo, state: s };
}

function finish(ctx) {
  const s = ctx.state;
  save(ctx);
  if (s.status === 'no-go') return { code: EXIT.noGo, state: s };
  const done = s.steps.filter((x) => x.status === 'done').length;
  ctx.log(`finished: ${done} of ${s.steps.length} step(s) built and reviewed on ${s.branch}.`);
  ctx.log('Nothing was pushed or merged. To look at it and take it:');
  ctx.log(`  git log --oneline ${s.base.slice(0, 8)}..${s.branch}`);
  ctx.log(`  git diff ${s.base.slice(0, 8)}...${s.branch}`);
  ctx.log(`  git merge ${s.branch}          (then git push, when you are happy with it)`);
  ctx.log(`  git worktree remove ${ctx.worktree}`);
  return { code: EXIT.approved, state: s };
}

// ---------------------------------------------------------------- answer, status

/**
 * `tribunal answer` while an implementation exists: the answer goes to the worktree's questions.md and is
 * committed on the implementation branch (only that file). Returns the question, or null when there is no
 * implementation (then the plan-phase answer applies).
 */
export function answerInImplementation({ root, cfg, topic, id, answer, commit: doCommit = true, git = defaultGit, log = () => {} }) {
  const found = findImplementation({ root, cfg, topic, git });
  if (!found?.state) return null;
  if (!doCommit) throw usage('During an implementation every owner answer is committed on its branch; --no-commit is not allowed.');
  const ctx = { mainRoot: root, topic, cfg, git, log, worktree: found.worktree, paths: found.paths, state: found.state };
  ctx.rel = relTopic(ctx);
  assertWorktree(ctx);
  const qs = parseQuestions(read(ctx.paths.questionsPath));
  const q = qs.find((x) => x.id === id.toUpperCase());
  if (!q) throw usage(`No question ${id} in ${ctx.paths.questionsPath}.`);
  q.status = 'answered';
  q.answer = answer.replace(/\s+/g, ' ').trim();
  assertSafePath({ root: ctx.worktree, target: ctx.paths.questionsPath, strictFrom: ctx.paths.topicDir });
  writeFileSync(ctx.paths.questionsPath, renderQuestions(qs));
  commit(ctx, [join(ctx.rel, 'questions.md')], `owner answer ${q.id}`, trailer(ctx, ctx.state.current, 0, 'answer'));
  return q;
}

/** Status lines for `tribunal status <topic>` while an implementation exists. */
export function implementationLines(found) {
  const s = found.state;
  const lines = [];
  if (!s) return [`implement: branch exists in ${found.worktree}, but its state is missing`];
  const done = s.steps.filter((x) => x.status === 'done').length;
  lines.push(`implement: ${s.status}   ${done}/${s.steps.length} steps done   branch ${s.branch}`);
  lines.push(`worktree: ${found.worktree}`);
  const step = s.steps[s.current - 1];
  if (s.next !== 'done' && step) {
    lines.push(`step:    ${step.n} of ${s.steps.length}: ${step.title}   round ${step.round}   next: ${s.next}`);
    if (step.openItems.length) lines.push(`open:    ${step.openItems.map((o) => `${o.id} [${o.severity}]`).join(', ')}`);
    if (step.lastTests) lines.push(`tests:   ${!step.lastTests.ran ? 'not run (no test command)' : step.lastTests.ok ? 'pass' : 'fail'}`);
  }
  lines.push(...agentUsageLines(s, IMPL_ROLES));
  if (s.awaiting) lines.push(`waiting: developer (self) — ${s.awaiting.promptPath}`);
  if (s.lastError && s.status === 'failed') lines.push(`error:   ${s.lastError}`);
  return lines;
}

/** One short label per topic for the topic list. */
export function implementationLabel(found) {
  const s = found?.state;
  if (!s) return null;
  const done = s.steps.filter((x) => x.status === 'done').length;
  if (s.status === 'done') return 'implemented';
  if (s.status === 'no-go') return `implement no-go at step ${s.current}`;
  return `implementing ${done}/${s.steps.length}`;
}
