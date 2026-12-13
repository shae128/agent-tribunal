// Claude Code: `claude -p`, prompt on stdin, one JSON object on stdout.
export const name = 'claude';
export const defaultBin = 'claude';
export const binEnv = 'TRIBUNAL_CLAUDE_BIN';
export const needsSnapshot = false;

export function buildInvocation({ prompt, access, model, extraArgs = [], runDir }) {
  const args = ['-p', '--output-format', 'json', '--no-session-persistence'];
  if (access === 'read') {
    // Read-only: no shell, no edit tools, no MCP servers, and anything that would prompt is denied.
    args.push('--permission-mode', 'dontAsk', '--tools', 'Read,Grep,Glob', '--strict-mcp-config');
  } else {
    args.push('--permission-mode', 'acceptEdits');
  }
  if (runDir) args.push('--add-dir', runDir);
  if (model) args.push('--model', model);
  args.push(...extraArgs);
  return { args, input: prompt };
}

export function parseResult({ code, stdout, stderr }) {
  let data;
  try {
    data = JSON.parse(stdout.trim());
  } catch {
    return { ok: false, error: `claude: output is not JSON (exit ${code}): ${tail(stderr || stdout)}` };
  }
  if (data.is_error || code !== 0) {
    return { ok: false, error: `claude: ${data.subtype || 'error'} (exit ${code}): ${tail(String(data.result ?? stderr))}` };
  }
  return {
    ok: true,
    text: String(data.result ?? ''),
    modelReported: mainModel(data.modelUsage),
    usage: { costUsd: data.total_cost_usd, sessionId: data.session_id },
  };
}

/** claude reports cost per model in modelUsage; the main model is the one that cost the most. */
export function mainModel(modelUsage) {
  if (!modelUsage || typeof modelUsage !== 'object') return undefined;
  const entries = Object.entries(modelUsage);
  if (!entries.length) return undefined;
  return entries.reduce((best, cur) => ((cur[1]?.costUSD ?? 0) > (best[1]?.costUSD ?? 0) ? cur : best))[0];
}

const tail = (s) => String(s).trim().slice(-500);
