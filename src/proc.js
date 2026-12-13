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

/**
 * Run a shell command string (a project's setup or test command) in its own process group, so a timeout kills
 * everything it started. Resolves with { code, output, timedOut, durationMs, error }; output interleaves stdout
 * and stderr, keeping the last maxBytes.
 */
export function runShell(command, { cwd, timeoutMs = 0, env, maxBytes = 512 * 1024 } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    let output = '';
    let timedOut = false;
    let settled = false;
    let child;
    const add = (d) => {
      output += d;
      if (output.length > maxBytes * 2) output = output.slice(-maxBytes);
    };
    try {
      child = spawn(command, { cwd, env: env ?? process.env, shell: true, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ code: -1, output: String(error.message), timedOut, durationMs: 0, error });
      return;
    }
    const killGroup = (signal) => {
      try { process.kill(-child.pid, signal); } catch { try { child.kill(signal); } catch { /* gone */ } }
    };
    let killTimer;
    const timer = timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          killGroup('SIGTERM');
          killTimer = setTimeout(() => killGroup('SIGKILL'), 5000);
        }, timeoutMs)
      : undefined;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      if (timedOut) killGroup('SIGKILL');
      resolve({ ...r, output: output.length > maxBytes ? output.slice(-maxBytes) : output, timedOut, durationMs: Date.now() - started });
    };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    child.on('error', (error) => finish({ code: -1, error }));
    child.on('close', (code) => finish({ code: code ?? -1 }));
  });
}
