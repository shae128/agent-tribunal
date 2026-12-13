import { readFileSync, existsSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { homedir } from 'node:os';

export const ROLES = ['planner', 'reviewer', 'arbiter'];

export const DEFAULTS = {
  roles: {
    planner: { agent: 'claude' },
    reviewer: { agent: 'agy' },
    arbiter: { agent: 'codex' },
  },
  maxRounds: 4,
  arbiter: { confirmGo: false },
  plansDir: 'docs/plans',
  timeoutMinutes: 20,
  commit: true,
  finalTouchUp: true,
  // The implement phase (tribunal implement). The developer is not a plan role: it lives in cfg.developer.
  implement: { testCommand: null, setupCommand: null, maxRounds: 2, worktreeDir: null },
};

export function userConfigPath(env = process.env) {
  const base = env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config');
  return join(base, 'agent-tribunal', 'config.json');
}

function readJson(path) {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`Cannot parse ${path}: ${e.message}`);
  }
}

function merge(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && a[k] && typeof a[k] === 'object' ? merge(a[k], v) : v;
  }
  return out;
}

/**
 * defaults < user config < repo .tribunal.json < pinned roles and settings from state < command-line flags.
 * flags: { planner, reviewer, arbiter, plannerModel, reviewerModel, arbiterModel, maxRounds, confirmGo, commit,
 *   timeoutMinutes, developer, developerModel }
 * pinnedDeveloper: { agent, model } kept by an implementation, layered like a pinned role.
 */
export function loadConfig({ root, flags = {}, pinnedRoles, pinnedSettings, pinnedDeveloper, env = process.env }) {
  let cfg = structuredClone(DEFAULTS);
  cfg.warnings = [];
  // Each layer may change a role's agent. A model and extraArgs belong to the agent they were set for, so a layer
  // that switches the agent without naming them drops the old ones (a Claude model id must never reach agy).
  const layer = (roles) => {
    for (const r of ROLES) {
      const v = typeof roles?.[r] === 'string' ? { agent: roles[r] } : roles?.[r];
      if (!v) continue;
      const next = { ...cfg.roles[r], ...v };
      // The same goes for extraArgs: Claude's --bare would break agy, Codex's -c would break Claude.
      if (v.agent && v.agent !== cfg.roles[r].agent) {
        if (!('model' in v)) delete next.model;
        if (!('extraArgs' in v)) delete next.extraArgs;
      }
      if (next.agent === 'self') { delete next.model; delete next.extraArgs; }
      cfg.roles[r] = next;
    }
  };
  // The developer follows the same rule: switching its agent drops the old agent's model and extraArgs.
  const layerDeveloper = (d) => {
    const v = typeof d === 'string' ? { agent: d } : d;
    if (!v || typeof v !== 'object') return;
    const next = { ...cfg.developer, ...v };
    if (v.agent && v.agent !== cfg.developer?.agent) {
      if (!('model' in v)) delete next.model;
      if (!('extraArgs' in v)) delete next.extraArgs;
    }
    if (next.agent === 'self') { delete next.model; delete next.extraArgs; }
    cfg.developer = next;
  };
  const files = [[userConfigPath(env), 'user'], [join(root, '.tribunal.json'), 'repo']];
  for (const [file, source] of files) {
    const { roles, developer, implement, ...rest } = readJson(file);
    cfg = merge(cfg, rest);
    layer(roles);
    layerDeveloper(developer);
    if (implement && typeof implement === 'object') {
      const { worktreeDir, ...imp } = implement;
      // Where code is written on this machine is the user's call, never a cloned repo's.
      if (worktreeDir !== undefined && source === 'repo') cfg.warnings.push('.tribunal.json: implement.worktreeDir is ignored (set it in your user config).');
      else if (worktreeDir !== undefined) imp.worktreeDir = worktreeDir;
      for (const k of ['testCommand', 'setupCommand']) if (imp[k] != null) cfg.implementSources = { ...cfg.implementSources, [k]: source };
      cfg.implement = { ...cfg.implement, ...imp };
    }
  }
  if (pinnedRoles) layer(pinnedRoles);
  if (pinnedDeveloper) layerDeveloper(pinnedDeveloper);
  if (pinnedSettings) {
    const { maxRounds, confirmGo, timeoutMinutes, commit, models } = pinnedSettings;
    if (maxRounds != null) cfg.maxRounds = maxRounds;
    if (confirmGo != null) cfg.arbiter = { ...cfg.arbiter, confirmGo };
    if (timeoutMinutes != null) cfg.timeoutMinutes = timeoutMinutes;
    if (commit != null) cfg.commit = commit;
    for (const r of ROLES) {
      const m = models?.[r];
      if (m && typeof m === 'object' && m.agent === cfg.roles[r].agent) cfg.roles[r] = { ...cfg.roles[r], model: m.model ?? undefined };
    }
  }
  layer(Object.fromEntries(ROLES.filter((r) => flags[r] || flags[`${r}Model`] !== undefined).map((r) => [r, {
    ...(flags[r] ? { agent: flags[r] } : {}),
    ...(flags[`${r}Model`] !== undefined ? { model: flags[`${r}Model`] } : {}),
  }])));
  if (flags.developer || flags.developerModel !== undefined) {
    layerDeveloper({ ...(flags.developer ? { agent: flags.developer } : {}), ...(flags.developerModel !== undefined ? { model: flags.developerModel } : {}) });
  }
  if (flags.maxRounds != null) cfg.maxRounds = Number(flags.maxRounds);
  if (flags.confirmGo != null) cfg.arbiter = { ...cfg.arbiter, confirmGo: Boolean(flags.confirmGo) };
  if (flags.commit != null) cfg.commit = Boolean(flags.commit);
  if (flags.timeoutMinutes != null) cfg.timeoutMinutes = Number(flags.timeoutMinutes);
  return cfg;
}

export function validateConfig(cfg, agentNames) {
  const errors = [];
  if (typeof cfg.plansDir !== 'string' || !cfg.plansDir.trim() || isAbsolute(cfg.plansDir) || cfg.plansDir.split(/[\\/]+/).includes('..')) {
    errors.push('plansDir must be a non-empty relative path without ".." segments.');
  }
  for (const r of ROLES) {
    const a = cfg.roles[r]?.agent;
    const allowed = r === 'planner' ? [...agentNames, 'self'] : agentNames;
    if (!allowed.includes(a)) errors.push(`${r}: "${a}" is not one of ${allowed.join(', ')}.`);
    errors.push(...extraArgsErrors(r, cfg.roles[r]?.agent, cfg.roles[r]?.extraArgs));
    const model = cfg.roles[r]?.model;
    if (model != null && (typeof model !== 'string' || !model.trim())) errors.push(`${r}.model must be a non-empty model name or null.`);
  }
  if (!(cfg.maxRounds >= 1)) errors.push('maxRounds must be at least 1.');
  if (cfg.developer) {
    const a = cfg.developer.agent;
    if (![...agentNames, 'self'].includes(a)) errors.push(`developer: "${a}" is not one of ${[...agentNames, 'self'].join(', ')}.`);
    errors.push(...extraArgsErrors('developer', a, cfg.developer.extraArgs));
    const model = cfg.developer.model;
    if (model != null && (typeof model !== 'string' || !model.trim())) errors.push('developer.model must be a non-empty model name or null.');
  }
  const imp = cfg.implement || {};
  if (!(imp.maxRounds >= 1)) errors.push('implement.maxRounds must be at least 1.');
  for (const k of ['testCommand', 'setupCommand']) {
    if (imp[k] != null && (typeof imp[k] !== 'string' || !imp[k].trim())) errors.push(`implement.${k} must be a command string or null.`);
  }
  if (imp.worktreeDir != null && (typeof imp.worktreeDir !== 'string' || !isAbsolute(imp.worktreeDir))) {
    errors.push('implement.worktreeDir must be an absolute folder path or null.');
  }
  return errors;
}

// Flags a repo or user config may not pass through extraArgs: they would change permissions, tools or the model
// behind tribunal's back (a cloned repo's .tribunal.json is not trusted to do that).
const PROTECTED_FLAGS = new Set([
  '--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--dangerously-bypass-approvals-and-sandbox',
  '--dangerously-bypass-hook-trust', '--permission-mode', '--tools', '--allowed-tools', '--allowedTools',
  '--disallowed-tools', '--disallowedTools', '--mcp-config', '--strict-mcp-config', '--sandbox', '-s', '--mode',
  '--settings', '--add-dir', '--remote-control', '--agent', '--agents', '--plugin-dir', '--full-auto', '--yolo',
  // codex exec
  '--approve-for-me', '--enable', '--disable', '--profile', '--cd', '-C', '--trust', '--ignore-rules', '--cloud',
  '--remote', '--remote-auth-token-env', '--oss', '--local-provider', '--strict-config',
]);
// Short flags whose meaning depends on the CLI: for codex, -p is --profile (which can change the sandbox).
// Session reuse breaks the reviewer's independence (a fresh session every call), so those are refused too.
const SESSION_FLAGS = ['--continue', '--resume', '--fork-session', '--session-id'];
for (const f of SESSION_FLAGS) PROTECTED_FLAGS.add(f);
// Short flags, checked on their first two characters so attached forms (-sfoo, -cfoo=bar) are caught too.
// Their meaning depends on the CLI: for codex -p is --profile and -c is config; for claude -c is --continue.
const PROTECTED_SHORT = { all: new Set(['-s', '-C', '-r']), codex: new Set(['-p']), claude: new Set(['-c']), agy: new Set(['-c']) };
const MODEL_FLAGS = new Set(['--model', '-m']);
// Codex `-c key=value` is allowed only for keys that change how the model thinks, never what it may do.
export const SAFE_CODEX_CONFIG_KEYS = new Set(['model_reasoning_effort', 'model_reasoning_summary', 'model_verbosity']);

function extraArgsErrors(role, agent, extraArgs) {
  if (extraArgs == null) return [];
  if (!Array.isArray(extraArgs) || extraArgs.some((arg) => typeof arg !== 'string')) return [`${role}.extraArgs must be an array of strings.`];
  const errors = [];
  const deny = (flag) => errors.push(`${role}.extraArgs cannot change permissions, tool access or the session (${flag}).`);
  for (let i = 0; i < extraArgs.length; i++) {
    const arg = extraArgs[i];
    let flag, attached;
    if (arg.startsWith('--')) [flag, attached] = [arg.split('=')[0], arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : undefined];
    else if (/^-[^-]/.test(arg)) [flag, attached] = [arg.slice(0, 2), arg.length > 2 ? arg.slice(2).replace(/^=/, '') : undefined];
    else continue; // a plain value
    if (PROTECTED_FLAGS.has(flag) || PROTECTED_SHORT.all.has(flag) || PROTECTED_SHORT[agent]?.has(flag)) { deny(flag); continue; }
    if (MODEL_FLAGS.has(flag)) { errors.push(`${role}.extraArgs cannot set the model (${flag}); use "${role}": { "model": "..." } instead.`); continue; }
    if (agent === 'codex' && (flag === '-c' || flag === '--config')) {
      const value = attached ?? extraArgs[++i];
      const [key, ...v] = (value ?? '').split('=');
      if (!key?.trim() || !v.join('=').trim()) errors.push(`${role}.extraArgs: ${flag} needs key=value.`);
      else if (!SAFE_CODEX_CONFIG_KEYS.has(key.trim())) {
        errors.push(`${role}.extraArgs cannot set Codex config "${key.trim()}" (allowed: ${[...SAFE_CODEX_CONFIG_KEYS].join(', ')}).`);
      }
    } else if (flag === '--config') deny(flag);
  }
  return errors;
}

/** The run settings a topic keeps between invocations, so a resume without flags behaves the same. */
export function settingsOf(cfg) {
  return {
    maxRounds: cfg.maxRounds,
    confirmGo: Boolean(cfg.arbiter?.confirmGo),
    timeoutMinutes: cfg.timeoutMinutes,
    commit: cfg.commit,
    models: Object.fromEntries(ROLES.map((r) => [r, { agent: cfg.roles[r]?.agent, model: cfg.roles[r]?.model ?? null }])),
  };
}
