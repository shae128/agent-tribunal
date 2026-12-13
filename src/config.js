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

/** Normalise "codex" or { agent: "codex" } to { agent: "codex", ... }. */
function normaliseRoles(cfg) {
  for (const r of ROLES) {
    const v = cfg.roles?.[r];
    if (typeof v === 'string') cfg.roles[r] = { agent: v };
  }
  return cfg;
}

/**
 * defaults < user config < repo .tribunal.json < pinned roles and settings from state < command-line flags.
 * flags: { planner, reviewer, arbiter, plannerModel, reviewerModel, arbiterModel, maxRounds, confirmGo, commit,
 *   timeoutMinutes }
 */
export function loadConfig({ root, flags = {}, pinnedRoles, pinnedSettings, env = process.env }) {
  let cfg = normaliseRoles(merge(structuredClone(DEFAULTS), normaliseRoles(readJson(userConfigPath(env)))));
  cfg = normaliseRoles(merge(cfg, normaliseRoles(readJson(join(root, '.tribunal.json')))));
  if (pinnedRoles) cfg = merge(cfg, { roles: pinnedRoles });
  if (pinnedSettings) {
    const { maxRounds, confirmGo, timeoutMinutes, commit } = pinnedSettings;
    if (maxRounds != null) cfg.maxRounds = maxRounds;
    if (confirmGo != null) cfg.arbiter = { ...cfg.arbiter, confirmGo };
    if (timeoutMinutes != null) cfg.timeoutMinutes = timeoutMinutes;
    if (commit != null) cfg.commit = commit;
  }
  for (const r of ROLES) if (flags[r]) cfg.roles[r] = { ...cfg.roles[r], agent: flags[r] };
  for (const r of ROLES) {
    // A model is kept with the agent it was chosen for: switching the role to another CLI drops it.
    const pinned = pinnedSettings?.models?.[r];
    if (pinned && typeof pinned === 'object' && pinned.agent === cfg.roles[r].agent) cfg.roles[r] = { ...cfg.roles[r], model: pinned.model ?? undefined };
    const model = flags[`${r}Model`];
    if (model !== undefined) cfg.roles[r] = { ...cfg.roles[r], model };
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
const PROTECTED_BY_AGENT = { codex: new Set(['-p']) };
const MODEL_FLAGS = new Set(['--model', '-m']);
// Codex `-c key=value` is allowed only for keys that change how the model thinks, never what it may do.
export const SAFE_CODEX_CONFIG_KEYS = new Set(['model_reasoning_effort', 'model_reasoning_summary', 'model_verbosity']);

function extraArgsErrors(role, agent, extraArgs) {
  if (extraArgs == null) return [];
  if (!Array.isArray(extraArgs) || extraArgs.some((arg) => typeof arg !== 'string')) return [`${role}.extraArgs must be an array of strings.`];
  const errors = [];
  for (let i = 0; i < extraArgs.length; i++) {
    const arg = extraArgs[i];
    const [flag, ...rest] = arg.split('=');
    if (PROTECTED_FLAGS.has(flag) || PROTECTED_BY_AGENT[agent]?.has(flag)) errors.push(`${role}.extraArgs cannot change permissions or tool access (${flag}).`);
    else if (MODEL_FLAGS.has(flag)) errors.push(`${role}.extraArgs cannot set the model (${flag}); use "${role}": { "model": "..." } instead.`);
    else if (flag === '-c' || flag === '--config') {
      const value = rest.length ? rest.join('=') : extraArgs[++i];
      const key = value?.split('=')[0]?.trim();
      if (!key || !value.includes('=')) errors.push(`${role}.extraArgs: ${flag} needs key=value.`);
      else if (!SAFE_CODEX_CONFIG_KEYS.has(key)) {
        errors.push(`${role}.extraArgs cannot set Codex config "${key}" (allowed: ${[...SAFE_CODEX_CONFIG_KEYS].join(', ')}).`);
      }
    }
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
