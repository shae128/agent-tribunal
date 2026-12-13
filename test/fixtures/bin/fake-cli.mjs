#!/usr/bin/env node
// A stand-in for claude / codex / agy in tests. Usage: fake-cli.mjs <flavor> <real CLI args…>
// FAKE_DIR holds scenario.json ({ planner: [...], reviewer: [...], arbiter: [...] }, answers served in order)
// and receives calls.jsonl (one line per call: flavor, argv, role, cwd). An answer may be
// { "fail": "message" } to simulate a CLI error, or { "sleep": ms } to simulate a hang. A developer answer may be
// { "write": { "file": "content" }, "report": "…" }: the files are written in the working directory first.
import { readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const [flavor, ...args] = process.argv.slice(2);
const dir = process.env.FAKE_DIR;

if (args.includes('--version')) {
  process.stdout.write(`${flavor} fake 1.0\n`);
  process.exit(0);
}

const stdin = flavor === 'agy' ? '' : readFileSync(0, 'utf8');
let prompt = stdin;
if (flavor === 'agy') {
  const p = args.find((a) => a.startsWith('-p='));
  const m = /in the file (\S+?)\. Read/.exec(p || '');
  prompt = m ? readFileSync(m[1], 'utf8') : '';
}
const role = /You are the PLANNER/.test(prompt) ? 'planner'
  : /You are the ARBITER/.test(prompt) ? 'arbiter'
  : /You are the DEVELOPER/.test(prompt) ? 'developer'
  : /You are the (CODE )?REVIEWER/.test(prompt) ? 'reviewer' : 'unknown';

const scenario = JSON.parse(readFileSync(join(dir, 'scenario.json'), 'utf8'));
const counterFile = join(dir, 'counters.json');
const counters = existsSync(counterFile) ? JSON.parse(readFileSync(counterFile, 'utf8')) : {};
const n = counters[role] ?? 0;
counters[role] = n + 1;
writeFileSync(counterFile, JSON.stringify(counters));
appendFileSync(join(dir, 'calls.jsonl'), JSON.stringify({ flavor, args, role, n, cwd: process.cwd(), promptHead: prompt.slice(0, 200) }) + '\n');

let answer = (scenario[role] || [])[n];
if (answer === undefined) answer = { fail: `no scripted answer for ${role} #${n}` };
if (answer && answer.sleep) {
  await new Promise((r) => setTimeout(r, answer.sleep));
  answer = 'late';
}
if (answer && answer.write) {
  for (const [f, c] of Object.entries(answer.write)) writeFileSync(join(process.cwd(), f), c);
  answer = answer.report;
}
const failed = typeof answer === 'object' && answer.fail;
const text = failed ? '' : String(answer);

if (flavor === 'claude') {
  process.stdout.write(JSON.stringify({ type: 'result', is_error: Boolean(failed), subtype: failed ? 'error' : 'success', result: failed ? answer.fail : text, total_cost_usd: 0.01 }));
  process.exit(failed ? 1 : 0);
}
if (flavor === 'codex') {
  if (failed) { process.stderr.write(answer.fail); process.exit(1); }
  const o = args[args.indexOf('-o') + 1];
  writeFileSync(o, text);
  process.stdout.write(text);
  process.exit(0);
}
if (flavor === 'agy') {
  process.stdout.write(JSON.stringify(failed ? { status: 'ERROR', error: answer.fail, response: '' } : { status: 'SUCCESS', response: text, conversation_id: 'c1' }));
  process.exit(failed ? 1 : 0);
}
