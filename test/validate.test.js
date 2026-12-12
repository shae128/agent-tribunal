import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseFileBlocks, validatePlan, validateReview, validateDecisions, validateRulings, validateGoRuling,
  validateQuestions, parseQuestions, mergeQuestions, renderQuestions,
} from '../src/validate.js';
import { plan, review, decisions, ruling, goRuling } from './helpers.js';

test('file blocks are extracted and unbalanced blocks detected', () => {
  const { files, unbalanced } = parseFileBlocks('noise\n<<<FILE plan.md>>>\n# A\nbody\n<<<END>>>\n<<<FILE decisions.md>>>\n## D\n<<<END>>>\n');
  assert.equal(files['plan.md'], '# A\nbody\n');
  assert.equal(files['decisions.md'], '## D\n');
  assert.equal(unbalanced, false);
  assert.equal(parseFileBlocks('<<<FILE plan.md>>>\n# A\n').unbalanced, true);
});

test('plan: required sections', () => {
  assert.equal(validatePlan(plan()).ok, true);
  const r = validatePlan(plan().replace('## Tests', '## Checks'));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(), /Tests/);
  assert.equal(validatePlan('').ok, false);
});

test('review: parses verdict, findings and counts', () => {
  const r = validateReview(review(1, { verdict: 'revise', findings: [{ id: 'F1.1', sev: 'blocker' }, { id: 'F1.2', sev: 'minor' }] }), { round: 1 });
  assert.equal(r.ok, true, r.errors.join('\n'));
  assert.equal(r.data.verdict, 'revise');
  assert.deepEqual(r.data.counts, { blocker: 1, major: 0, minor: 1, nit: 0 });
  assert.deepEqual(r.data.findings.map((f) => f.id), ['F1.1', 'F1.2']);
});

test('review: rejects bad ids, severities, missing evidence and missing verdict', () => {
  const bad = review(2, { findings: [{ id: 'F1.1', sev: 'huge' }] }).replace('Evidence: app.js:1', '').replace('Verdict: go', 'Verdict: maybe');
  const r = validateReview(bad, { round: 2, openItems: [{ id: 'F1.9', severity: 'major' }] });
  const all = r.errors.join('\n');
  assert.match(all, /must be F2\.<number>/);
  assert.match(all, /severity "huge"/);
  assert.match(all, /Evidence/);
  assert.match(all, /Verdict: go/);
  assert.match(all, /previous review/);
});

test('review: open items need a status row with an allowed status', () => {
  const open = [{ id: 'F1.1', severity: 'major' }, { id: 'F1.2', severity: 'blocker' }];
  const r = validateReview(review(2, { statuses: { 'F1.1': 'Fixed', 'F1.2': 'Mostly done' } }), { round: 2, openItems: open });
  assert.equal(r.ok, false);
  assert.match(r.errors.join(), /Mostly done/);
  const ok = validateReview(review(2, { statuses: { 'F1.1': 'Fixed', 'F1.2': 'Fixed differently (acceptable)' } }), { round: 2, openItems: open });
  assert.equal(ok.ok, true, ok.errors.join('\n'));
  assert.equal(ok.data.statuses['F1.2'], 'fixed differently (acceptable)');
});

test('review: headings inside code fences are ignored', () => {
  const md = review(1).replace('## Things this revision gets right', '```\n## Verdict\n```\n## Things this revision gets right');
  assert.equal(validateReview(md, { round: 1 }).ok, true);
});

test('decisions: one entry per finding, evidence and addressed-in lines', () => {
  const findings = [{ id: 'F1.1', severity: 'major' }, { id: 'F1.2', severity: 'minor' }];
  assert.equal(validateDecisions(decisions(1, { 'F1.1': 'accepted', 'F1.2': 'rejected' }), { round: 1, findings }).ok, true);
  const r = validateDecisions(decisions(1, { 'F1.1': 'maybe' }), { round: 1, findings });
  assert.match(r.errors.join(), /maybe/);
  assert.match(r.errors.join(), /Missing decision for finding F1\.2/);
  assert.equal(validateDecisions('## Decisions on review 2\n', { round: 1, findings: [] }).ok, false);
});

test('arbiter rulings and go ruling', () => {
  const disputed = [{ id: 'F1.1' }, { id: 'F1.3' }];
  assert.equal(validateRulings(ruling({ 'F1.1': 'uphold', 'F1.3': 'overturn' }), { disputed }).ok, true);
  assert.equal(validateRulings(ruling({ 'F1.1': 'uphold' }), { disputed }).ok, false);
  const g = validateGoRuling(goRuling('no-go', '- fix F2.1'));
  assert.deepEqual(g.data, { decision: 'no-go', mustChange: '- fix F2.1' });
  assert.equal(validateGoRuling('Decision: perhaps').ok, false);
});

test('questions: parse, validate, merge keeps human answers', () => {
  const md = '### Q1 [open] Charge per seat?\n- Recommended: yes\n- Before: step 2\n- Blocks plan: no\n- Answer:\n\n### Q2 [answered] Region?\n- Recommended: EU\n- Before: step 1\n- Blocks plan: yes\n- Answer: EU only\n';
  const qs = parseQuestions(md);
  assert.equal(qs.length, 2);
  assert.equal(qs[1].answer, 'EU only');
  assert.equal(qs[1].blocksPlan, true);
  assert.equal(validateQuestions(md).ok, true);
  assert.equal(validateQuestions('### Q1 [open] x?\n- Answer:\n').ok, false);
  const merged = mergeQuestions(qs, [
    { id: 'Q2', status: 'open', question: 'Region?', recommended: 'US', before: 'step 1', blocksPlan: true, answer: '' },
    { id: 'Q3', status: 'answered', question: 'New?', recommended: 'no', before: 'step 3', blocksPlan: false, answer: 'agent tried' },
  ]);
  assert.equal(merged.find((q) => q.id === 'Q2').answer, 'EU only');
  const q3 = merged.find((q) => q.id === 'Q3');
  assert.equal(q3.status, 'open');
  assert.equal(q3.answer, '');
  assert.deepEqual(parseQuestions(renderQuestions(merged)).map((q) => q.id), ['Q1', 'Q2', 'Q3']);
});
