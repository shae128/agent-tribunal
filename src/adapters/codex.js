import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

// Codex: `codex exec -`, prompt on stdin, last message written to a file with -o.
export const name = 'codex';
export const defaultBin = 'codex';
export const binEnv = 'TRIBUNAL_CODEX_BIN';
export const needsSnapshot = false;

export function buildInvocation({ prompt, access, model, extraArgs = [], runDir, callId = 'call' }) {
  const outFile = join(runDir, `${callId}.codex-last.txt`);
  const args = ['exec', '--ephemeral', '--skip-git-repo-check', '--color', 'never'];
  args.push('--sandbox', access === 'read' ? 'read-only' : 'workspace-write');
  if (model) args.push('-m', model);
  args.push(...extraArgs, '-o', outFile, '-');
  return { args, input: prompt, outFile };
}

export function parseResult({ code, stdout, stderr }, { outFile }) {
  if (code !== 0) return { ok: false, error: `codex: exit ${code}: ${tail(stderr || stdout)}` };
  let text = '';
  if (outFile && existsSync(outFile)) text = readFileSync(outFile, 'utf8');
  else text = stdout;
  if (!text.trim()) return { ok: false, error: `codex: empty answer: ${tail(stderr)}` };
  return { ok: true, text, usage: {} };
}

const tail = (s) => String(s).trim().slice(-500);
