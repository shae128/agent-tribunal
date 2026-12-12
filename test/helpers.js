import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

export function tmp(prefix = 'tribunal-test-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function gitRepo() {
  const dir = tmp('tribunal-repo-');
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  g('init', '-q', '-b', 'main');
  g('config', 'user.name', 'Test');
  g('config', 'user.email', 'test@example.invalid');
  g('config', 'commit.gpgsign', 'false');
  writeFileSync(join(dir, 'app.js'), 'export const add = (a, b) => a + b;\n');
  g('add', '.');
  g('commit', '-q', '-m', 'seed');
  return dir;
}

export function gitLog(dir) {
  return execFileSync('git', ['log', '--format=%s'], { cwd: dir, encoding: 'utf8' }).trim().split('\n');
}

export function plan(title = 'Add subtract', extra = '') {
  return `# Plan: ${title}

## Summary
Add a subtract function next to add. ${extra}

## What exists today
app.js:1 exports add(a, b).

## Design
Export subtract(a, b) from app.js, mirroring add. No state, no data changes.

## Tests
Unit test for subtract with positive, negative and zero values.

## Risks and open questions
None known.

## Phased rollout
1. Add subtract and its test (small).
`;
}

/** findings: [{ id, sev, title }]; statuses: { F1.1: 'Fixed' } */
export function review(round, { verdict = 'go', findings = [], statuses = null } = {}) {
  const parts = [`# Review of demo, revision ${round}`, '', '## Verdict', 'Looks reasonable.', '', `Verdict: ${verdict}`, ''];
  if (statuses) {
    parts.push("## Status of the previous review's findings", '| # | severity | status | comment |', '|---|---|---|---|');
    for (const [id, s] of Object.entries(statuses)) parts.push(`| ${id} | major | ${s} | app.js:1 |`);
    parts.push('');
  }
  parts.push('## New findings');
  if (!findings.length) parts.push('none');
  for (const f of findings) {
    parts.push(`### ${f.id} [${f.sev}] ${f.title || 'Something'}`, 'Plan section: Design', 'Problem: x', 'Evidence: app.js:1', 'Required change: y', '');
  }
  parts.push('', '## Contradictions inside the plan', 'none', '', '## Assumptions to confirm with the owner', 'none', '', '## Things this revision gets right', '- small');
  return parts.join('\n');
}

/** entries: { 'F1.1': 'accepted' } */
export function decisions(round, entries) {
  const lines = [`## Decisions on review ${round}`, ''];
  for (const [id, v] of Object.entries(entries)) {
    lines.push(`### ${id} ${v}`, 'Evidence: app.js:1');
    if (v !== 'rejected') lines.push('Addressed in: Design');
    lines.push('');
  }
  return lines.join('\n');
}

export function plannerAnswer({ planText = plan(), decisionsText = null, questionsText = null } = {}) {
  let out = `<<<FILE plan.md>>>\n${planText}\n<<<END>>>\n`;
  if (decisionsText) out += `<<<FILE decisions.md>>>\n${decisionsText}\n<<<END>>>\n`;
  if (questionsText) out += `<<<FILE questions.md>>>\n${questionsText}\n<<<END>>>\n`;
  return out;
}

export const ruling = (map) => '## Rulings\n\n' + Object.entries(map).map(([id, r]) => `### ${id} ${r}\nReason: app.js:1\n`).join('\n');
export const goRuling = (d, must = 'none') => `## Ruling\nDecision: ${d}\n\nBecause.\n\n## Must change\n${must}\n`;
