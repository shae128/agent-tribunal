import { spawn } from 'node:child_process';

/**
 * Run a command, feed it stdin, collect stdout/stderr, kill it after timeoutMs.
 * Resolves (never rejects) with { code, stdout, stderr, timedOut, durationMs, error }.
 */
export function runProcess(cmd, args, { cwd, input, timeoutMs = 0, env } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let child;
    try {
      child = spawn(cmd, args, { cwd, env: env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ code: -1, stdout, stderr, timedOut, durationMs: 0, error });
      return;
    }
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      resolve({ ...result, stdout, stderr, timedOut, durationMs: Date.now() - started });
    };
    let killTimer;
    const timer = timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          child.kill('SIGTERM');
          killTimer = setTimeout(() => child.kill('SIGKILL'), 5000);
        }, timeoutMs)
      : undefined;
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (error) => finish({ code: -1, error }));
    child.on('close', (code, signal) => finish({ code: code ?? -1, signal }));
    child.stdin.on('error', () => {}); // the child may exit before reading stdin
    if (input != null) child.stdin.end(input);
    else child.stdin.end();
  });
}
