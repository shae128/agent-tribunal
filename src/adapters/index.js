import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runProcess } from '../proc.js';
import { assertNoSymlinkPath } from '../paths.js';
import * as claude from './claude.js';
import * as codex from './codex.js';
import * as agy from './agy.js';

export const ADAPTERS = { claude, codex, agy };
export const AGENT_NAMES = Object.keys(ADAPTERS);

export function binFor(adapter, env = process.env) {
  return env[adapter.binEnv] || adapter.defaultBin;
}

/**
 * Run one headless call. Writes prompt, stdout and stderr to runDir for the audit trail.
 * Returns { ok, text, error, usage, durationMs, timedOut }.
 */
export async function runAgent(agentName, opts, { env = process.env } = {}) {
  const adapter = ADAPTERS[agentName];
  if (!adapter) return { ok: false, error: `unknown agent "${agentName}" (use ${AGENT_NAMES.join(', ')})` };
  const { runDir, callId = 'call', cwd, timeoutMs } = opts;
  mkdirSync(runDir, { recursive: true });
  for (const suffix of ['prompt.md', 'stdout.txt', 'stderr.txt', 'argv.json', 'answer.md', 'codex-last.txt']) {
    assertNoSymlinkPath(runDir, join(runDir, `${callId}.${suffix}`));
  }
  writeFileSync(join(runDir, `${callId}.prompt.md`), opts.prompt);
  const inv = adapter.buildInvocation(opts);
  const bin = binFor(adapter, env);
  const proc = await runProcess(bin, inv.args, { cwd, input: inv.input, timeoutMs, env });
  writeFileSync(join(runDir, `${callId}.stdout.txt`), proc.stdout);
  writeFileSync(join(runDir, `${callId}.stderr.txt`), proc.stderr);
  writeFileSync(join(runDir, `${callId}.argv.json`), JSON.stringify([bin, ...inv.args], null, 2));
  const base = { durationMs: proc.durationMs, timedOut: proc.timedOut };
  if (proc.error) return { ...base, ok: false, error: `${agentName}: could not start "${bin}": ${proc.error.message}` };
  if (proc.timedOut) return { ...base, ok: false, error: `${agentName}: timed out after ${Math.round(timeoutMs / 1000)}s` };
  const parsed = adapter.parseResult(proc, inv);
  if (parsed.ok) writeFileSync(join(runDir, `${callId}.answer.md`), parsed.text);
  return { ...base, ...parsed };
}

/** `tribunal doctor`: is each CLI installed, and which version. */
export async function detect(env = process.env) {
  const out = {};
  for (const [n, a] of Object.entries(ADAPTERS)) {
    const r = await runProcess(binFor(a, env), ['--version'], { timeoutMs: 20000, env });
    out[n] = r.code === 0 ? { installed: true, version: r.stdout.trim().split('\n')[0] } : { installed: false };
  }
  return out;
}
