import { readFileSync, existsSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import { loadConfig, validateConfig, ROLES } from './config.js';
import { AGENT_NAMES, detect } from './adapters/index.js';
import * as git from './git.js';
import { initTopic, run, answerQuestion, describe, topicPaths, loadState, validTopic, TribunalError, EXIT } from './loop.js';

const HELP = `tribunal: plan → review → revise across different coding agents

Usage
  tribunal init <topic> [--brief <file> | --brief-text "<text>"]
  tribunal run <topic> [--planner A] [--reviewer A] [--arbiter A] [--max-rounds N]
                       [--planner-model MODEL] [--reviewer-model MODEL] [--arbiter-model MODEL]
                       [--confirm-go] [--no-commit] [--timeout MIN]
  tribunal status <topic>
  tribunal answer <topic> <Qid> "<answer>"
  tribunal doctor

Agents: ${AGENT_NAMES.join(', ')}; the planner may also be "self" (the agent that runs tribunal writes the plan).
Defaults: planner claude, reviewer agy, arbiter codex; override in .tribunal.json, ~/.config/agent-tribunal/config.json
or with flags. A topic keeps its roles, rounds, --confirm-go, timeout and commit setting from its first run; flags change them.

Common options: --cwd <dir> (default: current directory; the git root is used when there is one)

Exit codes: 0 approved, 1 usage, 2 failed, 3 waiting for an owner answer, 4 waiting for the self planner,
5 arbiter said no-go.
`;

export function parseArgs(argv) {
  const out = { _: [], flags: {} };
  const valueFlags = new Set(['planner', 'reviewer', 'arbiter', 'planner-model', 'reviewer-model', 'arbiter-model', 'max-rounds', 'timeout', 'brief', 'brief-text', 'cwd']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') out.flags.help = true;
    else if (a.startsWith('--')) {
      let [k, v] = a.slice(2).split(/=(.*)/s);
      if (valueFlags.has(k) && v === undefined) {
        v = argv[++i];
        if (v === undefined) throw new TribunalError(`--${k} needs a value`, EXIT.usage);
      }
      out.flags[k] = v === undefined ? true : v;
    } else out._.push(a);
  }
  return out;
}

function configFlags(f) {
  return {
    planner: f.planner, reviewer: f.reviewer, arbiter: f.arbiter,
    plannerModel: f['planner-model'], reviewerModel: f['reviewer-model'], arbiterModel: f['arbiter-model'],
    maxRounds: f['max-rounds'], timeoutMinutes: f.timeout,
    confirmGo: f['confirm-go'] ? true : undefined,
    commit: f['no-commit'] ? false : undefined,
  };
}

export async function main(argv, { stdout = process.stdout, env = process.env } = {}) {
  const { _: args, flags } = parseArgs(argv);
  const [cmd, topic, ...rest] = args;
  if (!cmd || flags.help || cmd === 'help') {
    stdout.write(HELP);
    return EXIT.approved;
  }
  const cwd = resolve(flags.cwd || process.cwd());
  const gitRoot = git.repoRoot(cwd);
  const root = gitRoot || cwd;
  const isRepo = Boolean(gitRoot);

  if (cmd === 'doctor') {
    const d = await detect(env);
    for (const [n, v] of Object.entries(d)) stdout.write(`${n.padEnd(7)} ${v.installed ? `ok   ${v.version}` : 'not found'}\n`);
    stdout.write(`git     ${isRepo ? `repo at ${root}` : 'not a git repo (no commits, no snapshots)'}\n`);
    const cfg = loadConfig({ root, env });
    stdout.write(`roles   ${ROLES.map((r) => `${r}=${cfg.roles[r].agent}`).join('  ')}\n`);
    stdout.write(`models  ${ROLES.map((r) => `${r}=${cfg.roles[r].model || 'CLI default (actual model unknown)'}`).join('  ')}\n`);
    return EXIT.approved;
  }

  if (!topic) throw new TribunalError(`"${cmd}" needs a topic. See tribunal --help.`, EXIT.usage);
  if (!validTopic(topic)) throw new TribunalError(`Topic "${topic}" must be letters, digits, ".", "_" or "-".`, EXIT.usage);

  if (cmd === 'init') {
    const cfg = loadConfig({ root, flags: configFlags(flags), env });
    const errors = validateConfig(cfg, AGENT_NAMES);
    if (errors.length) throw new TribunalError(`Bad configuration:\n  ${errors.join('\n  ')}`, EXIT.usage);
    let brief = flags['brief-text'] || '';
    if (flags.brief) {
      if (!existsSync(flags.brief)) throw new TribunalError(`No such file: ${flags.brief}`, EXIT.usage);
      brief = readFileSync(flags.brief, 'utf8');
    }
    const { paths, briefIsPlaceholder } = initTopic({ root, cfg, topic, brief, git, isRepo });
    stdout.write(`created ${relative(root, paths.topicDir)}/\n`);
    if (briefIsPlaceholder) stdout.write(`next: write the brief in ${paths.briefPath}, then: tribunal run ${topic}\n`);
    else stdout.write(`next: tribunal run ${topic}\n`);
    return EXIT.approved;
  }

  // Everything below works on an existing topic; pin roles and settings from its state unless flags change them.
  const base = loadConfig({ root, env });
  const baseErrors = validateConfig(base, AGENT_NAMES);
  if (baseErrors.length) throw new TribunalError(`Bad configuration:\n  ${baseErrors.join('\n  ')}`, EXIT.usage);
  const state = loadState(topicPaths(root, base.plansDir, topic));
  const pinned = state.roles ? Object.fromEntries(Object.entries(state.roles).map(([r, a]) => [r, { agent: a }])) : undefined;
  const cfg = loadConfig({ root, flags: configFlags(flags), pinnedRoles: pinned, pinnedSettings: state.settings, env });
  const cfgErrors = validateConfig(cfg, AGENT_NAMES);
  if (cfgErrors.length) throw new TribunalError(`Bad configuration:\n  ${cfgErrors.join('\n  ')}`, EXIT.usage);

  if (cmd === 'status') {
    stdout.write(describe({ root, cfg, topic }).text + '\n');
    return EXIT.approved;
  }
  if (cmd === 'answer') {
    const [id, ...words] = rest;
    if (!id || !words.length) throw new TribunalError('Usage: tribunal answer <topic> <Qid> "<answer>"', EXIT.usage);
    const q = answerQuestion({ root, cfg, topic, id, answer: words.join(' '), git, isRepo });
    stdout.write(`${q.id} answered.\n`);
    return EXIT.approved;
  }
  if (cmd === 'run') {
    const { code } = await run({ root, topic, cfg, deps: { env, isRepo } });
    stdout.write(describe({ root, cfg, topic }).text + '\n');
    return code;
  }
  throw new TribunalError(`Unknown command "${cmd}". See tribunal --help.`, EXIT.usage);
}
