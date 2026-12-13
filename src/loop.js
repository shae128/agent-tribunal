import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { ADAPTERS, runAgent as defaultRunAgent } from './adapters/index.js';
import * as defaultGit from './git.js';
import { settingsOf, ROLES } from './config.js';
import { assertNoSymlinkPath, assertSafePath } from './paths.js';
import { render, retryNote, headlessPlannerContract, selfPlannerContract } from './prompts.js';
import {
  parseFileBlocks, validatePlan, validateReview, validateDecisions, validateRulings, validateGoRuling,
  validateQuestions, parseQuestions, mergeQuestions, renderQuestions, SERIOUS, CLOSING_STATUSES,
} from './validate.js';

import { EXIT, TribunalError } from './errors.js';
export { EXIT, TribunalError };

const BRIEF_PLACEHOLDER = '<!-- tribunal: replace this file with the brief -->';

export function topicPaths(root, plansDir, topic) {
  const topicDir = join(root, plansDir, topic);
  return {
    topicDir,
    briefPath: join(topicDir, 'brief.md'),
    planPath: join(topicDir, 'plan.md'),
    decisionsPath: join(topicDir, 'decisions.md'),
    questionsPath: join(topicDir, 'questions.md'),
    statePath: join(topicDir, 'tribunal.json'),
    runsDir: join(topicDir, '.runs'),
    reviewPath: (n) => join(topicDir, `review-${n}.md`),
  };
}

export function validTopic(topic) {
  return typeof topic === 'string' && /^[a-z0-9][a-z0-9._-]*$/i.test(topic);
}

/** Where a call's model name comes from. */
export const MODEL_SOURCE = { reported: 'reported', requested: 'requested', none: 'not reported' };

const needsGitMessage = (role, agent) =>
  `${agent} as ${role} needs a git repository: it has no read-only mode, so tribunal runs it in a throwaway git copy. ` +
  'Run tribunal inside a git repo, or pick claude or codex for this role.';

function assertSafeTopicPaths(root, paths) {
  for (const path of [paths.topicDir, paths.briefPath, paths.planPath, paths.decisionsPath, paths.questionsPath,
    paths.statePath, paths.runsDir, paths.reviewPath(1)]) assertSafePath({ root, target: path, strictFrom: paths.topicDir });
}

// ---------------------------------------------------------------- init / state

export function initTopic({ root, cfg, topic, brief, git = defaultGit, isRepo = true }) {
  if (!validTopic(topic)) throw new TribunalError(`Topic "${topic}" must be letters, digits, ".", "_" or "-".`, EXIT.usage);
  const p = topicPaths(root, cfg.plansDir, topic);
  assertSafeTopicPaths(root, p);
  if (existsSync(p.statePath)) throw new TribunalError(`${relative(root, p.topicDir)} already exists.`, EXIT.usage);
  mkdirSync(p.topicDir, { recursive: true });
  writeFileSync(p.briefPath, brief?.trim() ? brief.trim() + '\n' : `${BRIEF_PLACEHOLDER}\n# Brief: ${topic}\n\nWhat the plan is for, constraints, and the key files and folders to read.\n`);
  writeFileSync(p.decisionsPath, '# Decisions\n\nPlanner verdicts on each review finding, and arbiter rulings. Append-only.\n');
  writeFileSync(p.questionsPath, renderQuestions([]));
  writeFileSync(join(p.topicDir, '.gitignore'), '.runs/\ntribunal.json\n');
  const state = {
    topic, createdAt: new Date().toISOString(), roles: null, round: 0, next: 'plan', status: 'ready',
    planCommits: {}, reviews: {}, openItems: [], disputed: [], upheld: [], history: [],
  };
  writeFileSync(p.statePath, JSON.stringify(state, null, 2) + '\n');
  if (cfg.commit && isRepo) git.commitPath(root, p.topicDir, `tribunal(${topic}): start`);
  return { paths: p, briefIsPlaceholder: !brief?.trim() };
}

export function loadState(paths) {
  if (!existsSync(paths.statePath)) throw new TribunalError(`No tribunal.json in ${paths.topicDir}. Run "tribunal init" first.`, EXIT.usage);
  return JSON.parse(readFileSync(paths.statePath, 'utf8'));
}

function saveState(paths, state) {
  writeFileSync(paths.statePath, JSON.stringify(state, null, 2) + '\n');
}

const read = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : '');
const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);
export const fmtMs = (ms) => (ms >= 60000 ? `${Math.floor(ms / 60000)}m${Math.round((ms % 60000) / 1000)}s` : `${Math.round(ms / 1000)}s`);

// ---------------------------------------------------------------- the loop

/**
 * Run the loop from wherever tribunal.json says it is, until it ends or pauses.
 * deps (for tests): { runAgent, git, log, env }
 */
export async function run({ root, topic, cfg, deps = {} }) {
  const ctx = {
    root, topic, cfg,
    paths: topicPaths(root, cfg.plansDir, topic),
    runAgent: deps.runAgent ?? defaultRunAgent,
    git: deps.git ?? defaultGit,
    log: deps.log ?? ((m) => process.stderr.write(`[tribunal] ${m}\n`)),
    env: deps.env ?? process.env,
    seq: 0,
  };
  assertSafeTopicPaths(root, ctx.paths);
  ctx.isRepo = deps.isRepo ?? Boolean(ctx.git.repoRoot(root));
  if (!ctx.isRepo) {
    // Fail before any agent runs, not after paying for a planner turn.
    for (const role of ['planner', 'reviewer', 'arbiter']) {
      const agent = cfg.roles[role]?.agent;
      if (ADAPTERS[agent]?.needsSnapshot) throw new TribunalError(needsGitMessage(role, agent), EXIT.usage);
    }
  }
  ctx.state = loadState(ctx.paths);
  if (read(ctx.paths.briefPath).includes(BRIEF_PLACEHOLDER)) {
    throw new TribunalError(`Write the brief first: ${ctx.paths.briefPath}`, EXIT.usage);
  }
  ctx.state.roles = Object.fromEntries(ROLES.map((r) => [r, cfg.roles[r].agent]));
  ctx.state.settings = settingsOf(cfg);
  ctx.seq = ctx.state.history.length;

  try {
    for (;;) {
      const s = ctx.state;
      if (s.next === 'done') return finish(ctx);
      const blocking = parseQuestions(read(ctx.paths.questionsPath)).filter((q) => q.status === 'open' && q.blocksPlan);
      if (blocking.length && ['review', 'arbitrate', 'cap', 'confirm'].includes(s.next)) {
        s.status = 'needs-owner';
        saveState(ctx.paths, s);
        ctx.log(`paused: owner question(s) block the plan: ${blocking.map((q) => q.id).join(', ')}. ` +
          `Answer with: tribunal answer ${ctx.topic} <Qid> "<answer>", then run again.`);
        return { code: EXIT.needsOwner, state: s };
      }
      s.status = 'running';
      let pause;
      switch (s.next) {
        case 'plan': case 'revise': case 'finalize': case 'amend':
          pause = await plannerStep(ctx, s.next); break;
        case 'review': await reviewStep(ctx); break;
        case 'arbitrate': await disputeStep(ctx); break;
        case 'cap': case 'confirm': await goStep(ctx, s.next); break;
        default: throw new TribunalError(`Unknown next step "${s.next}" in tribunal.json.`);
      }
      saveState(ctx.paths, ctx.state);
      if (pause) return pause;
    }
  } catch (e) {
    ctx.state.status = 'failed';
    ctx.state.lastError = e.message;
    saveState(ctx.paths, ctx.state);
    throw e;
  }
}

function finish(ctx) {
  const s = ctx.state;
  saveState(ctx.paths, s);
  const open = parseQuestions(read(ctx.paths.questionsPath)).filter((q) => q.status === 'open');
  ctx.log(`finished: ${s.status} after ${Object.keys(s.reviews).length} review(s); plan revision ${s.round}: ${ctx.paths.planPath}`);
  if (open.length) {
    ctx.log(`open owner questions (${open.length}):`);
    for (const q of open) ctx.log(`  ${q.id} (before ${q.before}): ${q.question}  [recommended: ${q.recommended}]`);
  }
  return { code: s.status === 'no-go' ? EXIT.noGo : EXIT.approved, state: s };
}

function commit(ctx, message) {
  if (!ctx.cfg.commit || !ctx.isRepo) return null;
  try {
    return ctx.git.commitPath(ctx.root, ctx.paths.topicDir, `tribunal(${ctx.topic}): ${message}`);
  } catch (e) {
    ctx.log(`warning: git commit failed (${String(e.stderr || e.message).trim().split('\n')[0]}); continuing without commits`);
    ctx.cfg.commit = false;
    return null;
  }
}

/**
 * Run one role headless with one retry. buildPrompt(paths, retry) → prompt; validate(text) → { ok, errors, data }.
 */
export async function callRole(ctx, role, step, buildPrompt, validate) {
  const roleCfg = ctx.cfg.roles[role];
  const agent = roleCfg.agent;
  const adapter = ADAPTERS[agent];
  let errors = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const callId = `${String(++ctx.seq).padStart(3, '0')}-${step}-${role}-${agent}-a${attempt}`;
    let snap = null;
    let execRoot = ctx.root;
    if (adapter?.needsSnapshot && ctx.isRepo) {
      snap = ctx.git.createSnapshot(ctx.root, ctx.paths.topicDir);
      execRoot = snap.dir;
    } else if (adapter?.needsSnapshot) {
      throw new TribunalError(needsGitMessage(role, agent), EXIT.usage);
    }
    const execPaths = topicPaths(execRoot, ctx.cfg.plansDir, ctx.topic);
    const prompt = buildPrompt(execPaths, retryNote(errors), execRoot);
    ctx.log(`${step}: ${role} = ${agent}${attempt > 1 ? ' (retry)' : ''}…`);
    let res;
    try {
      res = await ctx.runAgent(agent, {
        prompt, cwd: execRoot, access: 'read', runDir: ctx.paths.runsDir, callId,
        timeoutMs: ctx.cfg.timeoutMinutes * 60000, model: roleCfg.model, extraArgs: roleCfg.extraArgs ?? [],
      });
    } finally {
      if (snap) {
        const changes = snap.cleanup();
        if (changes.length) ctx.log(`warning: ${agent} changed files in its snapshot (discarded): ${changes.join(', ')}`);
      }
    }
    ctx.state.history.push({
      step, role, agent, attempt, at: new Date().toISOString(), ok: res.ok, ms: res.durationMs,
      // What actually ran, as far as we can tell: the CLI's own report, else what we asked for, else nothing.
      model: res.modelReported || roleCfg.model || null,
      modelSource: res.modelReported ? MODEL_SOURCE.reported : roleCfg.model ? MODEL_SOURCE.requested : MODEL_SOURCE.none,
      usage: res.usage ?? null,
      error: res.error,
    });
    if (!res.ok) {
      ctx.log(`${step}: ${agent} failed: ${res.error}`);
      errors = [`The previous attempt did not complete: ${res.error}`];
      continue;
    }
    const v = validate(res.text);
    if (v.ok) {
      ctx.log(`${step}: ${agent} ok (${fmtMs(res.durationMs ?? 0)})`);
      return { text: res.text, data: v.data, agent };
    }
    ctx.state.history[ctx.state.history.length - 1].ok = false;
    ctx.state.history[ctx.state.history.length - 1].structureErrors = v.errors;
    ctx.log(`${step}: ${agent} answer failed the structure check: ${v.errors.slice(0, 5).join(' | ')}`);
    errors = v.errors;
  }
  throw new TribunalError(`${role} (${agent}) failed twice at "${step}". Raw output in ${ctx.paths.runsDir}. Last problems: ${errors.join(' | ')}`);
}

// ---------------------------------------------------------------- planner

function plannerVars(ctx, kind, p, retry) {
  const s = ctx.state;
  const R = s.round;
  const withDecisions = kind === 'revise' || kind === 'finalize';
  let finalNote = '';
  let arbiterNote = '';
  if (kind === 'finalize') {
    finalNote = '\nThe reviewer approved the plan. This is the final touch-up: apply the minor and nit findings you\n' +
      'accept. There will be no further review, so change nothing beyond what the findings need.\n';
  }
  if (kind === 'amend') {
    finalNote = `\nThis is an AMENDMENT of revision ${R}, not a new revision. The arbiter upheld findings you had\n` +
      'rejected or partly rejected; its rulings are at the end of the decisions file. Address exactly those\n' +
      `findings now: ${s.upheld.join(', ')}. Do not write a decisions block.\n`;
  }
  if (kind === 'finalize' && s.arbiterGoChanges) {
    finalNote = '\nThe arbiter approved the plan on condition of the changes below. This is the final touch-up:\n' +
      'apply every one of them, and the review findings you accept. There will be no further review, so change\n' +
      'nothing beyond what these need.\n';
    arbiterNote = `\nThe arbiter's required changes (binding):\n${s.arbiterGoChanges}\n`;
  }
  if (s.arbiterMustChange) {
    arbiterNote = `\nThe arbiter did not confirm "go". It requires these changes (binding):\n${s.arbiterMustChange}\n`;
  }
  const reviewRound = kind === 'amend' ? R - 1 : R;
  return {
    root: p.root, briefPath: p.briefPath, planPath: p.planPath, decisionsPath: p.decisionsPath, questionsPath: p.questionsPath,
    round: reviewRound, nextRound: kind === 'amend' ? R : R + 1, planRound: R,
    reviewPath: p.reviewPath(reviewRound), finalNote, arbiterNote, retryNote: retry, withDecisions,
  };
}

async function plannerStep(ctx, kind) {
  const s = ctx.state;
  const R = s.round;
  const withDecisions = kind === 'revise' || kind === 'finalize';
  const findings = withDecisions ? s.reviews[R].findings : [];
  const template = kind === 'plan' ? 'planner-plan' : 'planner-revise';

  if (ctx.cfg.roles.planner.agent === 'self') return selfPlannerStep(ctx, kind, { withDecisions, findings, template });

  const result = await callRole(ctx, 'planner', kind === 'plan' ? 'plan' : `${kind}-r${R}`, (p, retry, execRoot) => {
    const v = plannerVars(ctx, kind, { ...p, root: execRoot }, retry);
    return render(template, { ...v, outputContract: headlessPlannerContract({ withDecisions, round: v.round }) });
  }, (text) => {
    const { files, unbalanced } = parseFileBlocks(text);
    const errors = [];
    if (unbalanced) errors.push('A "<<<FILE name>>>" block is not closed by a "<<<END>>>" line.');
    if (!files['plan.md']) errors.push('Missing the "<<<FILE plan.md>>>" block.');
    else errors.push(...validatePlan(files['plan.md']).errors);
    let decisions;
    if (withDecisions) {
      if (!files['decisions.md']) errors.push('Missing the "<<<FILE decisions.md>>>" block.');
      else {
        decisions = validateDecisions(files['decisions.md'], { round: R, findings });
        errors.push(...decisions.errors);
      }
    }
    let questions = [];
    if (files['questions.md']) {
      const q = validateQuestions(files['questions.md']);
      errors.push(...q.errors);
      questions = q.data.questions;
    }
    return { ok: errors.length === 0, errors, data: { files, decisions: decisions?.data, questions } };
  });

  const { files, decisions, questions } = result.data;
  writeFileSync(ctx.paths.planPath, files['plan.md']);
  if (withDecisions) appendFileSync(ctx.paths.decisionsPath, `\n${files['decisions.md'].trim()}\n`);
  if (questions.length) {
    const merged = mergeQuestions(parseQuestions(read(ctx.paths.questionsPath)), questions);
    writeFileSync(ctx.paths.questionsPath, renderQuestions(merged));
  }
  return afterPlan(ctx, kind, result.agent, decisions);
}

function selfPlannerStep(ctx, kind, { withDecisions, findings, template }) {
  const s = ctx.state;
  const R = s.round;
  const p = { ...ctx.paths, root: ctx.root };
  if (!s.awaiting || s.awaiting.kind !== kind || s.awaiting.round !== R) {
    const v = plannerVars(ctx, kind, p, '');
    const prompt = render(template, {
      ...v,
      outputContract: selfPlannerContract({ withDecisions, round: v.round, planPath: p.planPath, decisionsPath: p.decisionsPath, questionsPath: p.questionsPath, topic: ctx.topic }),
    });
    mkdirSync(ctx.paths.runsDir, { recursive: true });
    const promptPath = join(ctx.paths.runsDir, `self-${kind}-r${R}.prompt.md`);
    assertNoSymlinkPath(ctx.paths.runsDir, promptPath);
    writeFileSync(promptPath, prompt);
    s.awaiting = { kind, round: R, promptPath, planHash: hash(read(p.planPath)) };
    s.status = 'your-turn';
    ctx.log(`your turn (planner = self): follow ${promptPath}, then run "tribunal run ${ctx.topic}" again`);
    return { code: EXIT.yourTurn, state: s, promptPath };
  }
  const errors = [];
  const plan = read(p.planPath);
  errors.push(...validatePlan(plan).errors);
  let decisions;
  if (withDecisions) {
    decisions = validateDecisions(read(p.decisionsPath), { round: R, findings });
    errors.push(...decisions.errors);
  }
  errors.push(...validateQuestions(read(p.questionsPath)).errors);
  if (kind === 'plan' && hash(plan) === s.awaiting.planHash) errors.unshift('plan.md was not written yet.');
  if (errors.length) {
    s.awaiting.errors = errors;
    s.status = 'your-turn';
    ctx.log(`your turn: the planner files fail the structure check:\n  - ${errors.join('\n  - ')}`);
    return { code: EXIT.yourTurn, state: s, errors, promptPath: s.awaiting.promptPath };
  }
  delete s.awaiting;
  return afterPlan(ctx, kind, 'self', decisions?.data);
}

function afterPlan(ctx, kind, agent, decisions) {
  const s = ctx.state;
  const newRound = kind === 'amend' ? s.round : s.round + 1;
  const label = kind === 'amend' ? `plan r${newRound} amended after arbiter (${agent})`
    : kind === 'finalize' ? `plan r${newRound} final touch-up (${agent})` : `plan r${newRound} (${agent})`;
  const sha = commit(ctx, label);
  s.round = newRound;
  if (sha) s.planCommits[newRound] = sha;
  delete s.arbiterMustChange;
  if (kind === 'finalize') delete s.arbiterGoChanges;
  s.upheld = [];

  if (kind === 'finalize') {
    s.next = 'done';
    s.status = s.arbiter?.kind === 'cap' && s.arbiter.decision === 'go' ? 'approved-by-arbiter' : 'approved';
    return null;
  }
  if (kind === 'revise' && decisions) {
    const sev = Object.fromEntries(s.reviews[newRound - 1].findings.map((f) => [f.id, f.severity]));
    s.disputed = Object.entries(decisions.entries)
      .filter(([id, d]) => d.verdict !== 'accepted' && SERIOUS.has(sev[id]))
      .map(([id, d]) => ({ id, severity: sev[id], verdict: d.verdict }));
    s.next = s.disputed.length ? 'arbitrate' : 'review';
    if (s.disputed.length) ctx.log(`disputes for the arbiter: ${s.disputed.map((d) => `${d.id} (${d.verdict})`).join(', ')}`);
  } else {
    s.next = 'review';
  }
  return null;
}

// ---------------------------------------------------------------- reviewer

async function reviewStep(ctx) {
  const s = ctx.state;
  const R = s.round;
  const open = s.openItems;
  let diffPath = '';
  if (R > 1 && s.planCommits[R - 1] && s.planCommits[R]) {
    try {
      const d = ctx.git.diff(ctx.root, s.planCommits[R - 1], s.planCommits[R], ctx.paths.planPath);
      mkdirSync(ctx.paths.runsDir, { recursive: true });
      diffPath = join(ctx.paths.runsDir, `plan-r${R - 1}-to-r${R}.diff`);
      writeFileSync(diffPath, d);
    } catch { /* no diff */ }
  }

  const result = await callRole(ctx, 'reviewer', `review-${R}`, (p, retry, execRoot) => {
    const prev = [];
    if (R > 1) {
      prev.push(`- Previous review: ${p.reviewPath(R - 1)}`);
      if (R > 2) prev.push(`- Earlier reviews, if a finding points back to them: ${Array.from({ length: R - 2 }, (_, i) => p.reviewPath(i + 1)).join(', ')}`);
      prev.push(`- The planner's decisions on each finding (accepted / rejected with evidence) and any arbiter rulings: ${p.decisionsPath}`);
      prev.push(diffPath ? `- What changed in the plan since revision ${R - 1}: ${diffPath}` : `- (No diff available: compare with what the previous review describes.)`);
    }
    prev.push(`- Owner questions so far: ${p.questionsPath}`);
    const openList = open.map((o) => `   - ${o.id} [${o.severity}] ${o.title}`).join('\n');
    return render('reviewer', {
      topic: ctx.topic, round: R, root: execRoot, briefPath: p.briefPath, planPath: p.planPath,
      previousFiles: prev.join('\n'),
      purpose: R === 1 ? 'This is the first review.' : 'Check that earlier findings are really fixed, then look for new problems.',
      readAlso: R > 1 ? ', the previous review, the decisions file' : '',
      findingByFinding: open.length
        ? 'A. Finding by finding: these earlier findings are still open. For each, read the new plan text and the\n' +
          '   planner\'s decision, verify against the code that the fix works (not just mentioned, but sound), and give a\n' +
          '   status: Fixed / Partly fixed / Not fixed / Fixed differently (acceptable) / Fixed differently (not acceptable).\n' +
          openList + '\n'
        : '',
      statusSection: open.length
        ? '## Status of the previous review\'s findings\n| # | severity | status | comment with file:line |\n' +
          '|---|---|---|---|\nOne row per open finding listed above, with the id in the first column.\n\n'
        : '',
      lastRoundNote: R >= ctx.cfg.maxRounds
        ? '\nThis is the last review round. Report as blocker or major only what truly must change before implementing.\n'
        : '',
      retryNote: retry,
    });
  }, (text) => validateReview(text, { round: R, openItems: open }));

  const review = result.data;
  assertNoSymlinkPath(ctx.paths.topicDir, ctx.paths.reviewPath(R));
  writeFileSync(ctx.paths.reviewPath(R), result.text.trim() + '\n');
  commit(ctx, `review ${R} (${result.agent})`);

  const stillOpen = open.filter((o) => !CLOSING_STATUSES.has(review.statuses[o.id]));
  const newSerious = review.findings.filter((f) => SERIOUS.has(f.severity));
  s.openItems = [...stillOpen, ...newSerious];
  s.reviews[R] = { agent: result.agent, verdict: review.verdict, counts: review.counts, findings: review.findings, closed: open.length - stillOpen.length };
  const c = review.counts;
  ctx.log(`review ${R}: verdict ${review.verdict}; new ${c.blocker} blocker, ${c.major} major, ${c.minor} minor, ${c.nit} nit; ` +
    `${open.length - stillOpen.length}/${open.length} earlier closed`);
  if (review.verdict === 'go' && newSerious.length) ctx.log('note: verdict is "go" but there are new blockers/majors, so the plan goes back for revision');

  const approved = review.verdict === 'go' && s.openItems.length === 0;
  if (approved) {
    s.status = 'approved';
    if (ctx.cfg.arbiter?.confirmGo) s.next = 'confirm';
    else if (review.findings.length && ctx.cfg.finalTouchUp) s.next = 'finalize';
    else s.next = 'done';
  } else if (R >= ctx.cfg.maxRounds) {
    s.next = 'cap';
  } else {
    s.next = 'revise';
  }
}

// ---------------------------------------------------------------- arbiter

async function disputeStep(ctx) {
  const s = ctx.state;
  const R = s.round;
  const reviewRound = R - 1;
  const disputed = s.disputed;
  const result = await callRole(ctx, 'arbiter', `arbitrate-${reviewRound}`, (p, retry, execRoot) => render('arbiter-disputes', {
    root: execRoot, briefPath: p.briefPath, planPath: p.planPath, reviewPath: p.reviewPath(reviewRound), decisionsPath: p.decisionsPath,
    round: reviewRound, nextRound: R,
    disputedList: disputed.map((d) => `- ${d.id} [${d.severity}], planner said: ${d.verdict}`).join('\n'),
    retryNote: retry,
  }), (text) => validateRulings(text, { disputed }));

  const body = result.text.replace(/^##\s+Rulings\s*$/m, '').trim();
  appendFileSync(ctx.paths.decisionsPath, `\n## Arbiter rulings on review ${reviewRound} (${result.agent})\n\n${body}\n`);
  const overturned = disputed.filter((d) => result.data.rulings[d.id] === 'overturn').map((d) => d.id);
  const upheld = disputed.filter((d) => result.data.rulings[d.id] === 'uphold').map((d) => d.id);
  s.openItems = s.openItems.filter((o) => !overturned.includes(o.id));
  s.disputed = [];
  s.upheld = upheld;
  commit(ctx, `arbiter rulings on review ${reviewRound} (${result.agent})`);
  ctx.log(`arbiter: upheld ${upheld.join(', ') || 'none'}; overturned ${overturned.join(', ') || 'none'}`);
  s.next = upheld.length ? 'amend' : 'review';
}

/** True when an arbiter "Must change" section asks for something (not empty, not "none"). */
export function hasChanges(text) {
  const t = (text || '').replace(/[*_`.\s]/g, '').toLowerCase();
  return t !== '' && t !== 'none' && t !== 'nothing' && t !== 'n/a';
}

async function goStep(ctx, kind) {
  const s = ctx.state;
  const R = s.round;
  const situation = kind === 'cap'
    ? `The loop reached its limit of ${ctx.cfg.maxRounds} review rounds without the reviewer approving. You decide.`
    : 'The reviewer approved the plan. You give the final, independent confirmation before implementation starts.';
  const result = await callRole(ctx, 'arbiter', `${kind}-${R}`, (p, retry, execRoot) => render('arbiter-go', {
    root: execRoot, situation, briefPath: p.briefPath, planPath: p.planPath, planRound: R, round: R,
    reviewPath: p.reviewPath(R),
    earlierReviews: R > 1 ? Array.from({ length: R - 1 }, (_, i) => p.reviewPath(i + 1)).join(', ') : 'none',
    decisionsPath: p.decisionsPath, questionsPath: p.questionsPath, retryNote: retry,
  }), validateGoRuling);

  const title = kind === 'cap' ? 'at the round cap' : 'confirming go';
  appendFileSync(ctx.paths.decisionsPath, `\n## Arbiter ruling ${title}, after review ${R} (${result.agent})\n\n${result.text.replace(/^##\s+Ruling\s*$/m, '').trim()}\n`);
  commit(ctx, `arbiter ruling ${title} (${result.agent})`);
  const { decision, mustChange } = result.data;
  ctx.log(`arbiter ${title}: ${decision}`);
  s.arbiter = { kind, decision, mustChange };
  const changes = hasChanges(mustChange);
  if (decision === 'go') {
    s.status = kind === 'cap' ? 'approved-by-arbiter' : 'approved';
    // A "go" with a Must change list is a conditional go: the planner applies it in the final pass.
    if (changes) s.arbiterGoChanges = mustChange;
    const wantsTouchUp = changes || (kind !== 'cap' && s.reviews[R].findings.length && ctx.cfg.finalTouchUp);
    s.next = wantsTouchUp ? 'finalize' : 'done';
  } else if (kind === 'cap') {
    s.status = 'no-go';
    s.next = 'done';
  } else if (R < ctx.cfg.maxRounds) {
    s.arbiterMustChange = mustChange || 'See the arbiter ruling at the end of the decisions file.';
    s.status = 'running';
    s.next = 'revise';
  } else {
    s.status = 'no-go';
    s.next = 'done';
  }
}

// ---------------------------------------------------------------- owner answers, status

export function answerQuestion({ root, cfg, topic, id, answer, git = defaultGit, isRepo = true }) {
  const p = topicPaths(root, cfg.plansDir, topic);
  assertSafeTopicPaths(root, p);
  const qs = parseQuestions(read(p.questionsPath));
  const q = qs.find((x) => x.id === id.toUpperCase());
  if (!q) throw new TribunalError(`No question ${id} in ${p.questionsPath}.`, EXIT.usage);
  q.status = 'answered';
  q.answer = answer.replace(/\s+/g, ' ').trim();
  writeFileSync(p.questionsPath, renderQuestions(qs));
  if (cfg.commit && isRepo) {
    try { git.commitPath(root, p.topicDir, `tribunal(${topic}): owner answer ${q.id}`); } catch { /* not fatal */ }
  }
  return q;
}

/** One line per role: agent, model and where that model name came from, calls, time; then any reported cost. */
export function agentUsageLines(s, roles = ROLES) {
  const lines = [];
  const width = Math.max(...roles.map((r) => r.length));
  for (const role of roles) {
    // A role is an agent name (plan state) or { agent, model } (implementation state).
    const entry = s.roles?.[role];
    const agent = typeof entry === 'string' ? entry : entry?.agent;
    const calls = (s.history || []).filter((h) => h.role === role && h.agent === agent);
    if (!agent || (!calls.length && agent !== 'self')) continue;
    if (agent === 'self') { lines.push(`agent:   ${role.padEnd(width)} self (the calling agent)`); continue; }
    const last = [...calls].reverse().find((h) => h.modelSource === MODEL_SOURCE.reported)
      ?? [...calls].reverse().find((h) => h.model) ?? calls.at(-1);
    const pinned = typeof entry === 'object' ? entry : s.settings?.models?.[role];
    const model = last?.model
      ? `${last.model} (${last.modelSource})`
      : pinned?.model && pinned.agent === agent ? `${pinned.model} (requested)` : 'CLI default, not reported';
    const ms = calls.reduce((sum, h) => sum + (h.ms ?? 0), 0);
    lines.push(`agent:   ${role.padEnd(width)} ${agent}  model: ${model}  calls: ${calls.length}  time: ${fmtMs(ms)}`);
  }
  const priced = (s.history || []).filter((h) => Number.isFinite(h.usage?.costUsd));
  if (priced.length) {
    const total = priced.reduce((sum, h) => sum + h.usage.costUsd, 0);
    const who = [...new Set(priced.map((h) => h.agent))].join(', ');
    lines.push(`cost:    $${total.toFixed(2)} reported by ${who}; other CLIs report no cost (subscription use is not priced)`);
  }
  return lines;
}

export function describe({ root, cfg, topic, questionsPath }) {
  const p = topicPaths(root, cfg.plansDir, topic);
  assertSafeTopicPaths(root, p);
  const s = loadState(p);
  // During an implementation the owner's answers live on the implementation branch.
  const qs = parseQuestions(read(questionsPath || p.questionsPath));
  const lines = [
    `topic:   ${topic}  (${relative(root, p.topicDir)})`,
    `status:  ${s.status}   next: ${s.next}   plan revision: ${s.round}`,
    `roles:   ${s.roles ? Object.entries(s.roles).map(([r, a]) => `${r}=${a}`).join('  ') : '(set at first run)'}`,
  ];
  lines.push(...agentUsageLines(s));
  for (const [n, r] of Object.entries(s.reviews)) {
    const c = r.counts;
    lines.push(`review ${n} (${r.agent}): ${r.verdict}; ${c.blocker} blocker, ${c.major} major, ${c.minor} minor, ${c.nit} nit`);
  }
  if (s.openItems.length) lines.push(`open:    ${s.openItems.map((o) => `${o.id} [${o.severity}]`).join(', ')}`);
  if (s.awaiting) lines.push(`waiting: planner (self) — ${s.awaiting.promptPath}`);
  if (s.lastError && s.status === 'failed') lines.push(`error:   ${s.lastError}`);
  const open = qs.filter((q) => q.status === 'open');
  if (open.length) {
    lines.push(`owner questions (${open.length} open):`);
    for (const q of open) lines.push(`  ${q.id}${q.blocksPlan ? ' [blocks plan]' : ''} before ${q.before}: ${q.question}  (recommended: ${q.recommended})`);
  }
  return { text: lines.join('\n'), state: s };
}

/** Every topic under plansDir that has a tribunal.json, with its status. */
export function listTopics({ root, cfg, implementations = {} }) {
  const dir = join(root, cfg.plansDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && validTopic(e.name))
    .map((e) => {
      const p = topicPaths(root, cfg.plansDir, e.name);
      if (!existsSync(p.statePath)) return null;
      try {
        const s = JSON.parse(readFileSync(p.statePath, 'utf8'));
        const impl = implementations[e.name];
        const open = parseQuestions(read(impl?.questionsPath || p.questionsPath)).filter((q) => q.status === 'open').length;
        return { topic: e.name, status: impl?.label || s.status, next: s.next, round: s.round, reviews: Object.keys(s.reviews || {}).length, openQuestions: open };
      } catch {
        return { topic: e.name, status: 'unreadable' };
      }
    })
    .filter(Boolean)
    .sort((a, b) => a.topic.localeCompare(b.topic));
}
