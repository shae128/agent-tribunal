import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TEMPLATE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'templates');

export function render(name, vars) {
  const tpl = readFileSync(join(TEMPLATE_DIR, `${name}.md`), 'utf8');
  return tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => {
    if (!(k in vars)) throw new Error(`template ${name}: missing variable ${k}`);
    return String(vars[k] ?? '');
  });
}

export function retryNote(errors) {
  if (!errors?.length) return '';
  return [
    '',
    'IMPORTANT: your previous answer to this same task was rejected by the structure check. Fix exactly these',
    'problems and return the complete answer again:',
    ...errors.map((e) => `- ${e}`),
  ].join('\n');
}

export function headlessPlannerContract({ withDecisions, round }) {
  const lines = [
    'Output format. Your final answer is returned as text; the files are written for you. Return ONLY file',
    'blocks, each opened by a line "<<<FILE name>>>" and closed by a line "<<<END>>>", nothing outside them:',
    '',
    '<<<FILE plan.md>>>',
    '# Title',
    '… the complete plan …',
    '<<<END>>>',
  ];
  if (withDecisions) {
    lines.push('<<<FILE decisions.md>>>', `## Decisions on review ${round}`, '… one entry per finding …', '<<<END>>>');
  }
  lines.push(
    '<<<FILE questions.md>>>          (only if there are owner questions; list all of them, old and new)',
    '### Q1 [open] The question?',
    '- Recommended: the answer you assume until the owner decides',
    '- Before: step N',
    '- Blocks plan: no',
    '- Answer:',
    '<<<END>>>',
    '',
    'Do not write any file yourself. Return the whole plan every time, not a diff.',
  );
  return lines.join('\n');
}

export function selfPlannerContract({ withDecisions, round, planPath, decisionsPath, questionsPath, topic }) {
  const lines = [
    'Output. Write the files yourself, in your own session:',
    `- ${planPath}: the complete plan (overwrite it).`,
  ];
  if (withDecisions) lines.push(`- ${decisionsPath}: APPEND the block "## Decisions on review ${round}" (keep what is there).`);
  lines.push(
    `- ${questionsPath}: owner questions, one per "### Q<n> [open] question?" heading with "- Recommended:",`,
    '  "- Before:", "- Blocks plan: yes|no" and "- Answer:" lines. Never change an answered question.',
    'Do not commit: tribunal commits the plan folder.',
    `When the files are written, run: tribunal run ${topic}`,
  );
  return lines.join('\n');
}
