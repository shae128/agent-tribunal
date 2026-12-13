// Help texts for `tribunal --help` and `tribunal <command> --help`. Kept apart from cli.js so they read as prose.

const TOPIC = `A topic is one plan. It is a short name you choose, like "billing-retries" or "dark-mode",
and the name of the folder that holds everything for that plan: docs/plans/<topic>/ (the brief, the plan,
each review, the decisions and the open questions). Create it with "tribunal init <topic>"; the other
commands then take the same name. Use letters, digits, ".", "_" and "-" (no spaces).`;

export const COMMANDS = {
  init: {
    summary: 'start a new plan (a topic) and write its brief',
    usage: 'tribunal init <topic> [--brief <file> | --brief-text "<text>"]',
    text: `Creates docs/plans/<topic>/ with an empty plan, a decisions log, a questions file and a brief.
The brief is what the plan is for: the goal, constraints, decisions already made and the key files to read.
Write it before "tribunal run", or pass it here.

Options
  --brief <file>         use this file as the brief
  --brief-text "<text>"  use this text as the brief
  --no-commit            do not commit the new folder

Examples
  tribunal init billing-retries --brief-text "Retry failed card payments up to 3 times with backoff"
  tribunal init dark-mode --brief notes/dark-mode.md

Next: tribunal run <topic>`,
  },
  run: {
    summary: 'run the plan → review → revise loop for a topic (or resume it)',
    usage: 'tribunal run <topic> [options]',
    text: `Runs the loop until the plan is approved, the arbiter decides, or it needs you. Each step is a full
session of an agent CLI, so a run takes minutes (often 10 to 30). Run it again to resume after an answer, an
error or your turn as planner: it continues where it stopped.

The first run of a topic fixes its roles and settings; later runs reuse them unless you pass a flag.

Roles (agents: claude, codex, agy)
  --planner A            who writes the plan: claude, codex, agy, or self (you, or the agent you are
                         talking to, write it; tribunal stops with exit 4 when it is your turn)
  --reviewer A           who reviews the plan against the code (pick a different agent than the planner)
  --arbiter A            who settles disputes and decides at the round cap

Models (default: each CLI's own default model)
  --planner-model ID, --reviewer-model ID, --arbiter-model ID

Loop
  --max-rounds N         review rounds before the arbiter decides (default 4)
  --confirm-go           also ask the arbiter to confirm the reviewer's approval
  --timeout MIN          time limit per agent call (default 20)
  --no-commit            do not commit the plan folder after each step

Examples
  tribunal run billing-retries --planner claude --reviewer agy --arbiter codex
  tribunal run billing-retries --planner self --reviewer codex --arbiter agy --max-rounds 2
  tribunal run billing-retries                    (resume with the same settings)

Exit codes
  0 approved   1 usage or config error   2 a step failed twice (run again to retry)
  3 waiting for your answer (see tribunal answer)   4 your turn as planner (self)   5 arbiter said no-go`,
  },
  status: {
    summary: 'show where a topic stands (no topic: list all topics)',
    usage: 'tribunal status [<topic>]',
    text: `With a topic: its status, the round, which agent and model plays each role, each review's
verdict and counts, open findings and open questions.
Without a topic: every topic in this repo with its status.

Examples
  tribunal status
  tribunal status billing-retries`,
  },
  answer: {
    summary: 'answer an open question the plan needs from you',
    usage: 'tribunal answer <topic> <question-id> "<answer>"',
    text: `Some decisions are yours, not the agents' (business rules, scope, trade-offs). The planner lists them
in docs/plans/<topic>/questions.md as Q1, Q2, ... with a recommended answer. When one blocks the plan, "tribunal
run" stops with exit 3; answer it here, then run again.

Example
  tribunal answer billing-retries Q1 "Yes, retry at most 3 times, then email the customer"
  tribunal run billing-retries`,
  },
  doctor: {
    summary: 'check which agent CLIs are installed, and the current settings',
    usage: 'tribunal doctor',
    text: `Shows whether claude, codex and agy are installed (with versions), whether this folder is a git repo,
and the default roles and models that "tribunal run" would use here.`,
  },
};

const pad = (s, n) => s + ' '.repeat(Math.max(1, n - s.length));

export function mainHelp(version) {
  return `tribunal ${version}: plan a change with one agent, have another review it, and a third settle disputes

Usage
  tribunal <command> [<topic>] [options]
  tribunal <command> --help       help for one command

Commands
${Object.entries(COMMANDS).map(([name, c]) => `  ${pad(name, 9)}${c.summary}`).join('\n')}

What is a topic?
${TOPIC.replace(/^/gm, '  ')}

Quick start
  tribunal doctor
  tribunal init billing-retries --brief-text "Retry failed card payments up to 3 times with backoff"
  tribunal run billing-retries --planner claude --reviewer agy --arbiter codex
  tribunal status billing-retries

Options for every command
  --cwd <dir>       work in this folder (default: the current one; its git root if it is in a repo)
  -h, --help        show help
  -v, --version     show the version

Defaults: planner claude, reviewer agy, arbiter codex, 4 rounds. Change them with flags, in .tribunal.json at
the repo root, or in ~/.config/agent-tribunal/config.json.
Docs: https://github.com/shae128/agent-tribunal
`;
}

export function commandHelp(name) {
  const c = COMMANDS[name];
  const needsTopic = c.usage.includes('<topic>') && !c.usage.includes('[<topic>]');
  return `tribunal ${name}: ${c.summary}

Usage
  ${c.usage}

${c.text}
${needsTopic ? `\nWhat is a topic?\n${TOPIC.replace(/^/gm, '  ')}\n` : ''}`;
}

/** The flags each command accepts (beyond --cwd, --help and --version). */
export const COMMAND_FLAGS = {
  init: ['brief', 'brief-text', 'no-commit'],
  run: ['planner', 'reviewer', 'arbiter', 'planner-model', 'reviewer-model', 'arbiter-model', 'max-rounds',
    'confirm-go', 'timeout', 'no-commit'],
  status: [],
  answer: ['no-commit'],
  doctor: [],
};

export { TOPIC };
