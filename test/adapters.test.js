import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as claude from '../src/adapters/claude.js';
import * as codex from '../src/adapters/codex.js';
import * as agy from '../src/adapters/agy.js';
import { runAgent, detect } from '../src/adapters/index.js';
import { tmp } from './helpers.js';

const BIN = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'bin');
const fakeEnv = (dir) => ({
  ...process.env, FAKE_DIR: dir,
  TRIBUNAL_CLAUDE_BIN: join(BIN, 'claude'), TRIBUNAL_CODEX_BIN: join(BIN, 'codex'), TRIBUNAL_AGY_BIN: join(BIN, 'agy'),
});
const scenario = (dir, s) => writeFileSync(join(dir, 'scenario.json'), JSON.stringify(s));
const calls = (dir) => readFileSync(join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('claude: read-only flags, prompt on stdin', () => {
  const inv = claude.buildInvocation({ prompt: 'P', access: 'read', runDir: '/r', model: 'opus' });
  assert.equal(inv.input, 'P');
  for (const f of ['-p', '--no-session-persistence', '--strict-mcp-config']) assert.ok(inv.args.includes(f), f);
  assert.deepEqual(inv.args.slice(inv.args.indexOf('--permission-mode'), inv.args.indexOf('--permission-mode') + 2), ['--permission-mode', 'dontAsk']);
  assert.equal(inv.args[inv.args.indexOf('--tools') + 1], 'Read,Grep,Glob');
  assert.equal(inv.args[inv.args.indexOf('--model') + 1], 'opus');
  assert.ok(!inv.args.includes('Bash'));
});

test('claude: parses result and errors', () => {
  assert.deepEqual(claude.parseResult({ code: 0, stdout: '{"result":"hi","is_error":false,"total_cost_usd":1}', stderr: '' }).text, 'hi');
  assert.equal(claude.parseResult({ code: 1, stdout: '{"result":"boom","is_error":true}', stderr: '' }).ok, false);
  assert.equal(claude.parseResult({ code: 0, stdout: 'not json', stderr: '' }).ok, false);
});

test('claude: the main model is the modelUsage entry that cost the most', () => {
  const r = claude.parseResult({ code: 0, stdout: JSON.stringify({ result: 'x', total_cost_usd: 0.5,
    modelUsage: { 'small-model': { costUSD: 0.01 }, 'big-model': { costUSD: 0.49 } } }), stderr: '' });
  assert.equal(r.modelReported, 'big-model');
  assert.equal(r.usage.costUsd, 0.5);
  assert.equal(claude.parseResult({ code: 0, stdout: JSON.stringify({ result: 'x' }), stderr: '' }).modelReported, undefined);
});

test('codex: model, reasoning effort and tokens come from the stderr header and footer', () => {
  const stderr = 'OpenAI Codex v0.177.3\n--------\nmodel: gpt-test\nprovider: openai\nreasoning effort: low\n--------\n...\ntokens used\n16,164\n';
  assert.deepEqual(codex.codexRunInfo(stderr), { modelReported: 'gpt-test', usage: { reasoningEffort: 'low', tokens: 16164 } });
  assert.deepEqual(codex.codexRunInfo(''), { modelReported: undefined, usage: {} });
  assert.deepEqual(codex.codexRunInfo(undefined), { modelReported: undefined, usage: {} });
  const noBannerModel = 'OpenAI Codex\n--------\nprovider: openai\n--------\nmodel: from-agent-output\n';
  assert.equal(codex.codexRunInfo(noBannerModel).modelReported, undefined, 'only the banner counts');
});

test('agy: no model is reported (its JSON has none)', () => {
  const r = agy.parseResult({ code: 0, stdout: JSON.stringify({ status: 'SUCCESS', response: 'ok', model: 'guess', conversation_id: 'c' }), stderr: '' });
  assert.equal(r.modelReported, undefined);
});

test('codex: read-only sandbox, stdin prompt, -o file', () => {
  const inv = codex.buildInvocation({ prompt: 'P', access: 'read', runDir: '/r', callId: 'c1' });
  assert.equal(inv.args[0], 'exec');
  assert.equal(inv.args[inv.args.indexOf('--sandbox') + 1], 'read-only');
  assert.equal(inv.args.at(-1), '-');
  assert.equal(inv.args[inv.args.indexOf('-o') + 1], '/r/c1.codex-last.txt');
  assert.equal(inv.outFile, '/r/c1.codex-last.txt');
});

test('agy: prompt goes to a file, write_file denied, timeout passed', () => {
  const dir = tmp();
  const inv = agy.buildInvocation({ prompt: 'LONG PROMPT', access: 'read', runDir: dir, callId: 'c1', timeoutMs: 90000 });
  assert.equal(inv.input, null);
  assert.equal(readFileSync(join(dir, 'c1.prompt.md'), 'utf8'), 'LONG PROMPT');
  assert.ok(inv.args[0].startsWith('-p=') && inv.args[0].includes(join(dir, 'c1.prompt.md')));
  assert.equal(inv.args[inv.args.indexOf('--print-timeout') + 1], '90s');
  assert.deepEqual(JSON.parse(inv.args[inv.args.indexOf('--settings') + 1]), agy.READ_ONLY_SETTINGS);
  assert.ok(!inv.args.includes('--mode'), 'plan mode must not be used');
  assert.equal(agy.needsSnapshot, true);
});

test('agy: SUCCESS vs ERROR', () => {
  assert.equal(agy.parseResult({ code: 0, stdout: '{"status":"SUCCESS","response":"ok"}' }).text, 'ok');
  assert.equal(agy.parseResult({ code: 1, stdout: '{"status":"ERROR","error":"quota"}' }).ok, false);
});

test('agy: an empty answer with denied actions is a failure that names the denial', () => {
  const r = agy.parseResult({ code: 0, stdout: '{"status":"SUCCESS","response":"","denied_actions":[{"action":"read_file"}]}', stderr: '' });
  assert.equal(r.ok, false);
  assert.match(r.error, /auto-denied read_file/);
  assert.equal(agy.READ_ONLY_SETTINGS.permissions.allow.includes('read_file(*)'), true);
});

for (const name of ['claude', 'codex', 'agy']) {
  test(`runAgent end to end through the fake ${name} binary`, async () => {
    const dir = tmp();
    scenario(dir, { reviewer: ['the answer', { fail: 'quota exceeded' }] });
    const env = fakeEnv(dir);
    const runDir = join(dir, 'runs');
    const ok = await runAgent(name, { prompt: 'You are the REVIEWER. long…', cwd: dir, access: 'read', runDir, callId: 'c1', timeoutMs: 20000 }, { env });
    assert.equal(ok.ok, true, ok.error);
    assert.equal(ok.text, 'the answer');
    assert.ok(existsSync(join(runDir, 'c1.stdout.txt')));
    assert.ok(existsSync(join(runDir, 'c1.answer.md')));
    const bad = await runAgent(name, { prompt: 'You are the REVIEWER.', cwd: dir, access: 'read', runDir, callId: 'c2', timeoutMs: 20000 }, { env });
    assert.equal(bad.ok, false);
    assert.match(bad.error, /quota exceeded/);
    assert.equal(calls(dir)[0].role, 'reviewer');
  });
}

test('runAgent: timeout kills the process', async () => {
  const dir = tmp();
  scenario(dir, { reviewer: [{ sleep: 10000 }] });
  const r = await runAgent('claude', { prompt: 'You are the REVIEWER.', cwd: dir, access: 'read', runDir: join(dir, 'runs'), callId: 'c1', timeoutMs: 500 }, { env: fakeEnv(dir) });
  assert.equal(r.ok, false);
  assert.equal(r.timedOut, true);
  assert.match(r.error, /timed out/);
});

test('runAgent: missing binary and unknown agent', async () => {
  const dir = tmp();
  const r = await runAgent('codex', { prompt: 'x', cwd: dir, access: 'read', runDir: dir, callId: 'c' }, { env: { ...process.env, TRIBUNAL_CODEX_BIN: '/nonexistent/codex' } });
  assert.equal(r.ok, false);
  assert.match(r.error, /could not start/);
  assert.equal((await runAgent('gemini', { prompt: 'x', runDir: dir })).ok, false);
});

test('detect reports versions', async () => {
  const d = await detect(fakeEnv(tmp()));
  assert.equal(d.agy.installed, true);
  assert.match(d.claude.version, /fake/);
});
