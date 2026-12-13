import { readFileSync, existsSync } from 'node:fs';
import { resolve, relative, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, validateConfig, ROLES } from './config.js';
import { AGENT_NAMES, detect } from './adapters/index.js';
import * as git from './git.js';
import {
  initTopic, run, answerQuestion, describe, topicPaths, loadState, validTopic, listTopics, TribunalError, EXIT,
} from './loop.js';
import { COMMANDS, COMMAND_FLAGS, TOPIC, mainHelp, commandHelp } from './help.js';
import {
  implement, findImplementation, answerInImplementation, implementationLines, implementationLabel,
} from './implement.js';

export const VERSION = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')).version;

const VALUE_FLAGS = new Set(['planner', 'reviewer', 'arbiter', 'planner-model', 'reviewer-model', 'arbiter-model', 'max-rounds', 'timeout', 'brief', 'brief-text', 'cwd',
  'developer', 'developer-model', 'test', 'setup', 'through']);
const GLOBAL_FLAGS = new Set(['cwd', 'help', 'version']);

export function parseArgs(argv) {
  const out = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') out.flags.help = true;
    else if (a === '-v' || a === '--version') out.flags.version = true;
    else if (a.startsWith('--')) {
      let [k, v] = a.slice(2).split(/=(.*)/s);
      if (VALUE_FLAGS.has(k) && v === undefined) {
        v = argv[++i];
        if (v === undefined || v.startsWith('--')) throw new TribunalError(`--${k} needs a value, e.g. --${k} ${example(k)}`, EXIT.usage);
      }
      out.flags[k] = v === undefined ? true : v;
    } else if (/^-[a-z]/i.test(a)) {
      throw new TribunalError(`Unknown option ${a}. Short options are -h (help) and -v (version); the rest are --long.`, EXIT.usage);
    } else out._.push(a);
  }
  return out;
}

const example = (k) => ({
  planner: 'claude', reviewer: 'agy', arbiter: 'codex', 'max-rounds': '3', timeout: '20', brief: 'brief.md',
  'brief-text': '"what the plan is for"', cwd: 'path/to/repo', developer: 'codex', 'developer-model': '<id>',
  test: '"npm test"', setup: '"npm ci"', through: '2',
}[k] ?? '<id>');

/** Levenshtein distance, for "did you mean". */
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return d[a.length][b.length];
}
/** The closest option, if it is close enough: a prefix either way, or a few edits (more for longer words). */
const closest = (word, options) => {
  const limit = Math.max(2, Math.floor(word.length / 4));
  return options
    .map((o) => [o, o.startsWith(word) || word.startsWith(o) ? 0 : distance(word, o)])
    .sort((x, y) => x[1] - y[1])
    .find(([o, n]) => n <= limit && o.length > 1)?.[0];
};

function configFlags(f) {
  return {
    planner: f.planner, reviewer: f.reviewer, arbiter: f.arbiter,
    plannerModel: f['planner-model'], reviewerModel: f['reviewer-model'], arbiterModel: f['arbiter-model'],
    maxRounds: f['max-rounds'], timeoutMinutes: f.timeout,
    confirmGo: f['confirm-go'] ? true : undefined,
    commit: f['no-commit'] ? false : undefined,
  };
}

function topicTable(topics) {
  if (!topics.length) return '  (none yet: start one with tribunal init <topic>)';
  const w = Math.max(5, ...topics.map((t) => t.topic.length)) + 2;
  return topics.map((t) => {
    const extra = t.status === 'unreadable' ? '' : `  reviews: ${t.reviews}${t.openQuestions ? `  open questions: ${t.openQuestions}` : ''}`;
    return `  ${t.topic.padEnd(w)}${t.status}${extra}`;
  }).join('\n');
}

function missingTopic(cmd, topics) {
  return new TribunalError(`"tribunal ${cmd}" needs a topic: ${COMMANDS[cmd].usage}

What is a topic?
${TOPIC.replace(/^/gm, '  ')}

Topics in this repo:
${topicTable(topics)}

More: tribunal ${cmd} --help`, EXIT.usage);
}

function unknownTopic(topic, root, plansDir, topics) {
  const near = closest(topic, topics.map((t) => t.topic));
  return new TribunalError(`No topic "${topic}" here (looked for ${relative(root, join(root, plansDir, topic)) || '.'}/).${near ? ` Did you mean "${near}"?` : ''}

Topics in this repo:
${topicTable(topics)}

Start a new one with: tribunal init ${topic}`, EXIT.usage);
}

export async function main(argv, { stdout = process.stdout, env = process.env } = {}) {
  const { _: args, flags } = parseArgs(argv);
  let [cmd, topic, ...rest] = args;

  if (flags.version || cmd === 'version') {
    stdout.write(`tribunal ${VERSION}\n`);
    return EXIT.approved;
  }
  if (cmd === 'help') {
    if (topic && COMMANDS[topic]) stdout.write(commandHelp(topic));
    else stdout.write(mainHelp(VERSION));
    return EXIT.approved;
  }
  if (!cmd) {
    stdout.write(mainHelp(VERSION));
    return EXIT.approved;
  }
  if (!COMMANDS[cmd]) {
    if (flags.help) { stdout.write(mainHelp(VERSION)); return EXIT.approved; }
    const near = closest(cmd, Object.keys(COMMANDS));
    throw new TribunalError(`Unknown command "${cmd}".${near ? ` Did you mean "tribunal ${near}"?` : ''}\nCommands: ${Object.keys(COMMANDS).join(', ')}. See tribunal --help.`, EXIT.usage);
  }
  if (flags.help) {
    stdout.write(commandHelp(cmd));
    return EXIT.approved;
  }
  for (const k of Object.keys(flags)) {
    if (GLOBAL_FLAGS.has(k) || COMMAND_FLAGS[cmd].includes(k)) continue;
    const near = closest(k, [...COMMAND_FLAGS[cmd], ...GLOBAL_FLAGS]);
    throw new TribunalError(`"tribunal ${cmd}" has no option --${k}.${near ? ` Did you mean --${near}?` : ''} See tribunal ${cmd} --help.`, EXIT.usage);
  }
  const maxArgs = { init: 1, run: 1, implement: 1, status: 1, doctor: 0, answer: Infinity }[cmd];
  if (args.length - 1 > maxArgs) {
    const extra = args.slice(1 + maxArgs).join(' ');
    throw new TribunalError(`Too many arguments for "tribunal ${cmd}": ${extra}\nUsage: ${COMMANDS[cmd].usage}${cmd !== 'doctor' ? '\n(Quote text that has spaces.)' : ''}`, EXIT.usage);
  }

  const cwd = resolve(flags.cwd || process.cwd());
  if (!existsSync(cwd)) throw new TribunalError(`--cwd: no such folder: ${cwd}`, EXIT.usage);
  const gitRoot = git.repoRoot(cwd);
  const root = gitRoot || cwd;
  const isRepo = Boolean(gitRoot);

  if (cmd === 'doctor') {
    const d = await detect(env);
    for (const [n, v] of Object.entries(d)) stdout.write(`${n.padEnd(7)} ${v.installed ? `ok   ${v.version}` : 'not found'}\n`);
    stdout.write(`git     ${isRepo ? `repo at ${root}` : 'not a git repo (no commits; agy cannot be used here)'}\n`);
    const cfg = loadConfig({ root, env });
    stdout.write(`roles   ${ROLES.map((r) => `${r}=${cfg.roles[r].agent}`).join('  ')}   (defaults for a new topic)\n`);
    stdout.write(`models  ${ROLES.map((r) => `${r}=${cfg.roles[r].model || 'CLI default'}`).join('  ')}\n`);
    const found = Object.values(d).filter((v) => v.installed).length;
    if (found < 2) stdout.write(`\nYou need at least two of claude, codex and agy installed and logged in.\n`);
    else stdout.write(`\nReady. Start a plan with: tribunal init <topic>   (tribunal init --help explains topics)\n`);
    return EXIT.approved;
  }

  const base = loadConfig({ root, env });
  const baseErrors = validateConfig(base, AGENT_NAMES);
  if (baseErrors.length) throw new TribunalError(`Bad configuration:\n  ${baseErrors.join('\n  ')}`, EXIT.usage);
  // Implementations live on tribunal/<topic> branches in their own worktrees.
  const implementations = () => {
    const out = {};
    if (!isRepo) return out;
    let list = [];
    try { list = git.worktrees(root); } catch { return out; }
    for (const w of list) {
      const t = w.branch?.startsWith('refs/heads/tribunal/') ? w.branch.slice('refs/heads/tribunal/'.length) : null;
      if (!t || !validTopic(t)) continue;
      try {
        const found = findImplementation({ root, cfg: base, topic: t, git });
        if (found?.state) out[t] = { found, label: implementationLabel(found), questionsPath: found.paths.questionsPath };
      } catch { /* not ours */ }
    }
    return out;
  };
  const topics = () => listTopics({ root, cfg: base, implementations: implementations() });

  if (cmd === 'status' && !topic) {
    stdout.write(`Topics in ${relative(root, join(root, base.plansDir)) || '.'}/:\n${topicTable(topics())}\n`);
    if (topics().length) stdout.write(`\nDetails: tribunal status <topic>\n`);
    return EXIT.approved;
  }
  if (!topic) throw missingTopic(cmd, topics());
  if (!validTopic(topic)) {
    throw new TribunalError(`"${topic}" is not a valid topic name: use letters, digits, ".", "_" or "-" (no spaces), e.g. billing-retries.`, EXIT.usage);
  }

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
    else stdout.write(`next: tribunal run ${topic} --planner claude --reviewer agy --arbiter codex   (see tribunal run --help)\n`);
    return EXIT.approved;
  }

  // Everything below works on an existing topic; pin roles and settings from its state unless flags change them.
  if (!existsSync(topicPaths(root, base.plansDir, topic).statePath)) throw unknownTopic(topic, root, base.plansDir, topics());
  const state = loadState(topicPaths(root, base.plansDir, topic));
  if (cmd === 'implement') return runImplement({ root, topic, flags, state, base, env, stdout });
  const pinned = state.roles ? Object.fromEntries(Object.entries(state.roles).map(([r, a]) => [r, { agent: a }])) : undefined;
  const cfg = loadConfig({ root, flags: configFlags(flags), pinnedRoles: pinned, pinnedSettings: state.settings, env });
  const cfgErrors = validateConfig(cfg, AGENT_NAMES);
  if (cfgErrors.length) throw new TribunalError(`Bad configuration:\n  ${cfgErrors.join('\n  ')}`, EXIT.usage);

  const impl = isRepo ? implementations()[topic] : null;
  if (cmd === 'status') {
    let text = describe({ root, cfg, topic, questionsPath: impl?.questionsPath }).text;
    if (impl) text += '\n' + implementationLines(impl.found).join('\n');
    stdout.write(text + '\n');
    return EXIT.approved;
  }
  if (cmd === 'answer') {
    const [id, ...words] = rest;
    if (!id || !words.length) {
      throw new TribunalError(`Usage: ${COMMANDS.answer.usage}\nOpen questions are in ${relative(root, topicPaths(root, base.plansDir, topic).questionsPath)}; tribunal status ${topic} lists them.`, EXIT.usage);
    }
    const answer = words.join(' ');
    const qi = isRepo ? answerInImplementation({ root, cfg, topic, id, answer, commit: !flags['no-commit'], git }) : null;
    if (qi) {
      stdout.write(`${qi.id} answered on ${impl?.found.state.branch ?? `tribunal/${topic}`}. Next: tribunal implement ${topic}\n`);
      return EXIT.approved;
    }
    const q = answerQuestion({ root, cfg, topic, id, answer, git, isRepo });
    stdout.write(`${q.id} answered. Next: tribunal run ${topic}\n`);
    return EXIT.approved;
  }
  if (cmd === 'run') {
    const { code } = await run({ root, topic, cfg, deps: { env, isRepo } });
    stdout.write(describe({ root, cfg, topic }).text + '\n');
    return code;
  }
  throw new TribunalError(`Unknown command "${cmd}". See tribunal --help.`, EXIT.usage);
}

const positiveInt = (flag, v) => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new TribunalError(`--${flag} must be a whole number of at least 1, not "${v}".`, EXIT.usage);
  return n;
};

/** tribunal implement: roles come from the implementation once it exists, else from the approved plan. */
async function runImplement({ root, topic, flags, state, base, env, stdout }) {
  const found = findImplementation({ root, cfg: base, topic, git });
  const st = found?.state;
  const planModel = (r) => {
    const m = state.settings?.models?.[r];
    return m && m.agent === state.roles?.[r] ? m.model ?? undefined : undefined;
  };
  const pinnedRoles = st
    ? { reviewer: st.roles.reviewer, arbiter: st.roles.arbiter }
    : state.roles ? { reviewer: { agent: state.roles.reviewer, model: planModel('reviewer') }, arbiter: { agent: state.roles.arbiter, model: planModel('arbiter') } } : undefined;
  // The developer: --developer, else the pinned one, else your config, else whoever planned the topic.
  const pinnedDeveloper = st ? st.roles.developer : base.developer ? undefined : state.roles?.planner ? { agent: state.roles.planner } : undefined;
  if (flags['no-tests'] && flags.test) throw new TribunalError('Use either --test or --no-tests, not both.', EXIT.usage);
  const cfg = loadConfig({
    root, env, pinnedRoles, pinnedDeveloper,
    flags: {
      reviewer: flags.reviewer, arbiter: flags.arbiter, reviewerModel: flags['reviewer-model'], arbiterModel: flags['arbiter-model'],
      developer: flags.developer, developerModel: flags['developer-model'], timeoutMinutes: positiveInt('timeout', flags.timeout),
    },
  });
  if (!cfg.developer) cfg.developer = { agent: 'claude' };
  const errors = validateConfig(cfg, AGENT_NAMES);
  if (errors.length) throw new TribunalError(`Bad configuration:\n  ${errors.join('\n  ')}`, EXIT.usage);
  const opts = {
    testCommand: typeof flags.test === 'string' ? flags.test : undefined,
    noTests: Boolean(flags['no-tests']),
    setupCommand: typeof flags.setup === 'string' ? flags.setup : undefined,
    allowFailingBaseline: Boolean(flags['allow-failing-baseline']),
    maxRounds: positiveInt('max-rounds', flags['max-rounds']),
    through: positiveInt('through', flags.through),
  };
  const { code } = await implement({ root, topic, cfg, opts, deps: { env } });
  const now = findImplementation({ root, cfg: base, topic, git });
  if (now) stdout.write(implementationLines(now).join('\n') + '\n');
  return code;
}
