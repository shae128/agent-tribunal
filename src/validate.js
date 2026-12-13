// Structure checks for every file an agent produces. Each check returns { ok, errors, data }.
// The error strings are sent back to the agent verbatim on the one retry, so they say exactly what to fix.

export const SEVERITIES = ['blocker', 'major', 'minor', 'nit'];
export const SERIOUS = new Set(['blocker', 'major']);
export const STATUSES = [
  'fixed',
  'partly fixed',
  'not fixed',
  'fixed differently (acceptable)',
  'fixed differently (not acceptable)',
];
export const CLOSING_STATUSES = new Set(['fixed', 'fixed differently (acceptable)']);

export const PLAN_SECTIONS = ['Summary', 'What exists today', 'Design', 'Tests', 'Risks', 'Rollout'];

const result = (errors, data) => ({ ok: errors.length === 0, errors, data });

/** Split markdown into level-2 sections: [{ title, body }]. Text before the first `## ` is `preamble`. */
export function sections(md) {
  const out = [];
  let current = { title: '', body: [] };
  let inFence = false;
  for (const line of md.split('\n')) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    const m = !inFence && /^##\s+(.+?)\s*#*\s*$/.exec(line);
    if (m && !line.startsWith('###')) {
      out.push(current);
      current = { title: m[1].trim(), body: [] };
    } else {
      current.body.push(line);
    }
  }
  out.push(current);
  return out.map((s) => ({ title: s.title, body: s.body.join('\n') }));
}

function findSection(md, keyword) {
  const k = keyword.toLowerCase();
  return sections(md).find((s) => s.title.toLowerCase().includes(k));
}

/** Extract `<<<FILE name>>> … <<<END>>>` blocks from a headless planner answer. */
export function parseFileBlocks(text) {
  const files = {};
  const re = /^<<<FILE\s+([\w.\-/]+)\s*>>>[ \t]*\r?\n([\s\S]*?)\r?\n<<<END>>>[ \t]*$/gm;
  let m;
  while ((m = re.exec(text))) files[m[1]] = m[2].replace(/\s+$/, '') + '\n';
  const opens = (text.match(/^<<<FILE\b/gm) || []).length;
  return { files, unbalanced: opens !== Object.keys(files).length };
}

export function validatePlan(md) {
  const errors = [];
  if (!md || md.trim().length < 200) errors.push('plan.md is missing or too short (under 200 characters).');
  else {
    if (!/^#\s+\S/m.test(md)) errors.push('plan.md must start with a level-1 title ("# …").');
    for (const s of PLAN_SECTIONS) {
      if (!findSection(md, s)) errors.push(`plan.md has no level-2 section whose title contains "${s}".`);
    }
  }
  return result(errors, {});
}

/**
 * Parse and check review-N.md.
 * openItems: [{ id, severity }] earlier blocker/major findings still open; each needs a status row.
 */
export function validateReview(md, { round, openItems = [], newIdPattern, priorIdPattern, exampleId }) {
  const newId = newIdPattern ? new RegExp(`^${newIdPattern}$`) : new RegExp(`^F${round}\\.\\d+$`);
  const priorId = priorIdPattern || 'F\\d+\\.\\d+';
  const ex = exampleId || `F${round}.1`;
  const errors = [];
  const data = { verdict: null, findings: [], statuses: {}, counts: { blocker: 0, major: 0, minor: 0, nit: 0 } };
  if (!md || !md.trim()) return result(['The review is empty.'], data);
  if (!/^#\s+Review\b/im.test(md)) errors.push('The review must start with a title line "# Review of …, revision N".');

  const verdict = findSection(md, 'Verdict');
  if (!verdict) errors.push('Missing section "## Verdict".');
  else {
    const m = /^\s*\**\s*Verdict:\s*\**\s*(go|revise)\b/im.exec(verdict.body);
    if (!m) errors.push('The "## Verdict" section must contain a line "Verdict: go" or "Verdict: revise".');
    else data.verdict = m[1].toLowerCase();
  }

  const nf = findSection(md, 'New findings');
  if (!nf) errors.push('Missing section "## New findings".');
  else {
    const heads = [...nf.body.matchAll(/^###\s+(\S+)\s+\[([^\]]+)\]\s*(.*)$/gm)];
    if (heads.length === 0 && !/\bnone\b/i.test(nf.body)) {
      errors.push(`"## New findings" has no findings. Write each as "### ${ex} [major] Title", or write "none".`);
    }
    const loose = [...nf.body.matchAll(/^###\s+(?!\S+\s+\[)(.*)$/gm)];
    for (const l of loose) errors.push(`Finding heading "### ${l[1]}" must look like "### ${ex} [major] Title".`);
    heads.forEach((h, i) => {
      const [, id, sevRaw, title] = h;
      const severity = sevRaw.trim().toLowerCase();
      const start = h.index + h[0].length;
      const end = i + 1 < heads.length ? heads[i + 1].index : nf.body.length;
      const body = nf.body.slice(start, end);
      if (!newId.test(id)) {
        errors.push(newIdPattern ? `Finding id "${id}" must look like ${ex} (numbered from 1).` : `Finding id "${id}" must be F${round}.<number> (e.g. F${round}.1).`);
      }
      if (!SEVERITIES.includes(severity)) errors.push(`Finding ${id}: severity "${sevRaw}" must be one of ${SEVERITIES.join(', ')}.`);
      if (!/Evidence:/i.test(body)) errors.push(`Finding ${id}: add an "Evidence:" line (file:line or doc).`);
      if (SEVERITIES.includes(severity)) data.counts[severity]++;
      data.findings.push({ id, severity, title: title.trim() });
    });
    const ids = data.findings.map((f) => f.id);
    const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
    if (dup.length) errors.push(`Duplicate finding ids: ${[...new Set(dup)].join(', ')}.`);
  }

  for (const req of ['Contradictions', 'Assumptions to confirm', 'gets right']) {
    if (!findSection(md, req)) errors.push(`Missing section whose title contains "${req}".`);
  }

  if (openItems.length) {
    const st = findSection(md, "previous review");
    if (!st) errors.push('Missing section "## Status of the previous review\'s findings".');
    const body = st ? st.body : '';
    const raw = {};
    const rowRe = new RegExp(`^\\|\\s*\\**(${priorId})\\**\\s*\\|([^|\\n]*)\\|([^|\\n]*)\\|`, 'gm');
    for (const row of body.matchAll(rowRe)) {
      raw[row[1]] = row[3].replace(/\*/g, '').trim();
      data.statuses[row[1]] = raw[row[1]].toLowerCase().replace(/\s+/g, ' ');
    }
    for (const item of openItems) {
      const s = data.statuses[item.id];
      if (!s) errors.push(`The previous-findings table needs a row for open finding ${item.id} (${item.severity}).`);
      else if (!STATUSES.includes(s)) {
        errors.push(`Status "${raw[item.id]}" for ${item.id} must be one of: ${STATUSES.map((x) => x[0].toUpperCase() + x.slice(1)).join(' / ')}.`);
      }
    }
  }
  return result(errors, data);
}

/** The planner's block for one review, as appended to decisions.md. */
export function validateDecisions(md, { round, findings, heading, idPattern = 'F\\d+\\.\\d+', addressedIn = 'plan section' }) {
  const errors = [];
  const data = { entries: {}, block: '' };
  const title = heading || `Decisions on review ${round}`;
  const header = new RegExp(`^##\\s+${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'im');
  const hm = header.exec(md || '');
  if (!hm) return result([`decisions must contain a heading "## ${title}".`], data);
  const rest = md.slice(hm.index + hm[0].length);
  const nextH2 = rest.search(/^##\s+(?!#)/m);
  const block = nextH2 === -1 ? rest : rest.slice(0, nextH2);
  data.block = `## ${title}${block}`.trim();
  const heads = [...block.matchAll(new RegExp(`^###\\s+(${idPattern})\\s+(\\w+)\\s*$`, 'gm'))];
  heads.forEach((h, i) => {
    const [, id, verdictRaw] = h;
    const verdict = verdictRaw.toLowerCase();
    const body = block.slice(h.index + h[0].length, i + 1 < heads.length ? heads[i + 1].index : block.length);
    if (!['accepted', 'rejected', 'partly'].includes(verdict)) errors.push(`Decision ${id}: "${verdictRaw}" must be accepted, rejected or partly.`);
    if (!/Evidence:/i.test(body)) errors.push(`Decision ${id}: add an "Evidence:" line (what you checked in the code).`);
    if (verdict !== 'rejected' && !/Addressed in:/i.test(body)) errors.push(`Decision ${id}: add an "Addressed in:" line (${addressedIn}).`);
    data.entries[id] = { verdict, body: body.trim() };
  });
  for (const f of findings) {
    if (!data.entries[f.id]) errors.push(`Missing decision for finding ${f.id} [${f.severity}]: add "### ${f.id} accepted|rejected|partly".`);
  }
  return result(errors, data);
}

/** Arbiter ruling on disputed findings. */
export function validateRulings(md, { disputed, idPattern = 'F\\d+\\.\\d+' }) {
  const errors = [];
  const data = { rulings: {} };
  for (const m of (md || '').matchAll(new RegExp(`^###\\s+(${idPattern})\\s+(\\w+)\\s*$`, 'gm'))) data.rulings[m[1]] = m[2].toLowerCase();
  for (const d of disputed) {
    const r = data.rulings[d.id];
    if (!r) errors.push(`Missing ruling for ${d.id}: add "### ${d.id} uphold" or "### ${d.id} overturn" with a "Reason:" line.`);
    else if (!['uphold', 'overturn'].includes(r)) errors.push(`Ruling for ${d.id} must be uphold or overturn, not "${r}".`);
  }
  if (!/Reason:/i.test(md || '') && disputed.length) errors.push('Each ruling needs a "Reason:" line.');
  return result(errors, data);
}

/** Arbiter go / no-go (round cap or confirm-go). */
export function validateGoRuling(md) {
  const m = /^\s*\**\s*Decision:\s*\**\s*(go|no-go)\b/im.exec(md || '');
  if (!m) return result(['The ruling must contain a line "Decision: go" or "Decision: no-go".'], {});
  const must = findSection(md, 'Must change');
  return result([], { decision: m[1].toLowerCase(), mustChange: must ? must.body.trim() : '' });
}

// ---- owner questions ----

/** Parse questions.md: "### Q1 [open] Question" followed by "- Key: value" lines. */
export function parseQuestions(md) {
  const out = [];
  const heads = [...(md || '').matchAll(/^###\s+(Q\d+)\s+\[(open|answered)\]\s*(.*)$/gim)];
  heads.forEach((h, i) => {
    const body = md.slice(h.index + h[0].length, i + 1 < heads.length ? heads[i + 1].index : md.length);
    const field = (k) => {
      const m = new RegExp(`^-\\s*${k}:[ \\t]*(.*)$`, 'im').exec(body);
      return m ? m[1].trim() : '';
    };
    out.push({
      id: h[1].toUpperCase(),
      status: h[2].toLowerCase(),
      question: h[3].trim(),
      recommended: field('Recommended'),
      before: field('Before'),
      blocksPlan: /^yes/i.test(field('Blocks plan')),
      answer: field('Answer'),
    });
  });
  return out;
}

export function validateQuestions(md) {
  const errors = [];
  const qs = parseQuestions(md);
  const loose = [...(md || '').matchAll(/^###\s+(?!Q\d+\s+\[(?:open|answered)\])(.*)$/gim)];
  for (const l of loose) errors.push(`Question heading "### ${l[1]}" must look like "### Q1 [open] The question?".`);
  for (const q of qs) {
    if (!q.question) errors.push(`${q.id}: the question text is empty.`);
    if (!q.recommended) errors.push(`${q.id}: add "- Recommended: …" (the answer assumed until the owner decides).`);
    if (!q.before) errors.push(`${q.id}: add "- Before: …" (the step it must be answered before).`);
  }
  return result(errors, { questions: qs });
}

export function renderQuestions(qs) {
  const lines = ['# Owner questions', '', 'Business decisions for the human. Agents never answer these.', ''];
  for (const q of qs) {
    lines.push(`### ${q.id} [${q.status}] ${q.question}`);
    lines.push(`- Recommended: ${q.recommended}`);
    lines.push(`- Before: ${q.before}`);
    lines.push(`- Blocks plan: ${q.blocksPlan ? 'yes' : 'no'}`);
    lines.push(`- Answer: ${q.answer || ''}`, '');
  }
  return lines.join('\n');
}

/** Merge the planner's questions into the stored ones. Human answers always win. */
export function mergeQuestions(stored, incoming) {
  const byId = new Map(stored.map((q) => [q.id, q]));
  for (const q of incoming) {
    const old = byId.get(q.id);
    if (old && old.status === 'answered') continue;
    byId.set(q.id, { ...q, status: 'open', answer: '' });
  }
  return [...byId.values()].sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
}

// ---- implement phase ----

/**
 * The numbered steps of a plan's rollout section: top-level "1." or "1)" items (column 0), fenced code and
 * nested lists ignored. Returns [{ n, title, text }].
 */
export function parseRolloutSteps(md) {
  const section = findSection(md || '', 'Rollout');
  if (!section) return [];
  const steps = [];
  let current = null;
  let inFence = false;
  for (const line of section.body.split('\n')) {
    if (/^\s*```/.test(line)) { inFence = !inFence; if (current) current.lines.push(line); continue; }
    const m = !inFence && /^(\d+)[.)]\s+(.*)$/.exec(line);
    if (m) {
      current = { n: Number(m[1]), lines: [m[2]] };
      steps.push(current);
    } else if (current) {
      current.lines.push(line);
    }
  }
  return steps.map((s, i) => {
    const text = s.lines.join('\n').trim();
    const title = s.lines[0].replace(/[*_`]/g, '').trim().slice(0, 120);
    return { n: i + 1, planNumber: s.n, title, text };
  });
}

export const DEV_REPORT_SECTIONS = ['Summary', 'Files changed', 'Tests', 'Deviations'];

/**
 * The developer's report for one turn. kind: develop | revise | amend | finalize. For revise, the report also
 * carries "## Decisions on step N review R" for every finding of review R (findings).
 */
export function validateDevReport(md, { kind, step, reviewRound, findings = [] }) {
  const errors = [];
  const data = { decisions: null, deviations: '' };
  if (!md || !md.trim()) return result(['The report is empty.'], data);
  for (const s of DEV_REPORT_SECTIONS) {
    if (!findSection(md, s)) errors.push(`The report has no "## ${s}" section${s === 'Deviations' ? ' (write "none" if there are none)' : ''}.`);
  }
  data.deviations = (findSection(md, 'Deviations')?.body || '').trim();
  if (kind === 'revise' && findings.length) {
    const d = validateDecisions(md, {
      heading: `Decisions on step ${step} review ${reviewRound}`, findings, idPattern: 'S\\d+\\.\\d+\\.\\d+', addressedIn: 'what you changed, file:line',
    });
    errors.push(...d.errors);
    data.decisions = d.data;
  }
  return result(errors, data);
}

/** True when a "Deviations" section says something (not empty, not "none"). */
export function saysSomething(text) {
  const t = (text || '').replace(/[*_`.\s-]/g, '').toLowerCase();
  return t !== '' && t !== 'none' && t !== 'nothing' && t !== 'na' && t !== 'n/a';
}
