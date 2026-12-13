import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertNoSymlinkPath } from '../paths.js';

// Antigravity CLI: `agy -p="<prompt>"`. It has no stdin prompt, so the full prompt goes in a file and the
// argument tells it to read that file. It has no read-only mode that keeps the shell (see docs/cli-notes.md),
// so read-only roles deny write_file and the core runs them in a throwaway snapshot worktree.
export const name = 'agy';
export const defaultBin = 'agy';
export const binEnv = 'TRIBUNAL_AGY_BIN';
export const needsSnapshot = true;

// Headless agy cannot ask for a permission, so anything not allowed outright is silently denied. In the dry
// run an untrusted snapshot folder once had read_file denied, so reads are allowed explicitly.
export const READ_ONLY_SETTINGS = {
  permissions: { allow: ['read_file(*)', 'read_file(/)'], deny: ['write_file(*)', 'write_file(/)'] },
};

export function buildInvocation({ prompt, access, model, extraArgs = [], runDir, callId = 'call', timeoutMs }) {
  const promptFile = join(runDir, `${callId}.prompt.md`);
  assertNoSymlinkPath(runDir, promptFile);
  writeFileSync(promptFile, prompt);
  const short = `Your full instructions are in the file ${promptFile}. Read that whole file first, then follow it exactly. ` +
    'Your final answer must be only what those instructions ask for.';
  const args = [`-p=${short}`, '--output-format', 'json', '--add-dir', runDir];
  if (timeoutMs) args.push('--print-timeout', `${Math.ceil(timeoutMs / 1000)}s`);
  if (access === 'read') args.push('--settings', JSON.stringify(READ_ONLY_SETTINGS));
  else args.push('--mode', 'accept-edits');
  if (model) args.push('--model', model);
  args.push(...extraArgs);
  return { args, input: null, promptFile };
}

export function parseResult({ code, stdout, stderr }) {
  let data;
  try {
    data = JSON.parse(stdout.trim());
  } catch {
    return { ok: false, error: `agy: output is not JSON (exit ${code}): ${tail(stderr || stdout)}` };
  }
  if (data.status !== 'SUCCESS' || code !== 0) {
    return { ok: false, error: `agy: ${data.status || 'error'} (exit ${code}): ${tail(data.error || stderr)}` };
  }
  const text = String(data.response ?? '');
  const denied = (data.denied_actions || []).map((d) => d.action).filter(Boolean);
  if (!text.trim()) {
    const why = denied.length
      ? `headless mode auto-denied ${[...new Set(denied)].join(', ')}, and no answer was produced`
      : 'empty answer';
    return { ok: false, error: `agy: ${why}: ${tail(stderr)}` };
  }
  return {
    ok: true,
    text,
    modelReported: typeof data.model === 'string' ? data.model : typeof data.model_id === 'string' ? data.model_id : undefined,
    usage: { conversationId: data.conversation_id, denied, ...data.usage },
  };
}

const tail = (s) => String(s).trim().slice(-500);
