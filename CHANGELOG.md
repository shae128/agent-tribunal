# Changelog

## 0.2.0 (2026-12-13)

New: `tribunal implement <topic>` builds an approved plan step by step.
- One rollout step at a time: a developer agent (`--developer claude|codex|agy|self`) writes the code, tribunal
  runs the tests and commits, and a different agent reviews the step's diff against the plan and the project's
  rules. Revise rounds, disputes, the arbiter and owner questions work as in the plan loop.
- The code goes to its own git worktree on branch `tribunal/<topic>`; the user's checkout is never touched and
  nothing is pushed or merged. Every change and every report, test log, review and ruling is a commit on that
  branch (`docs/plans/<topic>/impl/`).
- Tests gate every step (`--test`, default `npm test`); `--setup` installs dependencies in the new worktree; a
  failing baseline stops before anything is built.
- Resumable after Ctrl-C or a crash: an interrupted developer turn is rolled back and redone.
- `tribunal status` shows the build; `tribunal answer` during a build commits on its branch.
- Designed with tribunal: three review rounds by Antigravity, one arbiter ruling by Codex
  (docs/plans/implement-phase/).

Also: every prompt now names `GEMINI.md` among the project rule files (each CLI loads only its own).

## 0.1.3 (2026-12-13)

Command line:
- Every command has its own help: `tribunal <command> --help`, `-h`, or `tribunal help <command>`, with what it
  does, its options, examples and what to run next. The main help explains what a topic is.
- `tribunal --version`, `-v` or `tribunal version`.
- `tribunal status` without a topic lists every topic in the repo with its status.
- A missing topic explains what a topic is and lists the ones that exist; an unknown topic, command or option
  suggests the closest match ("did you mean"); options a command does not take, and extra words, are refused
  instead of ignored.
- `tribunal doctor` says whether you are ready and what to run next.

## 0.1.2 (2026-12-13)

Safety (from PR #2, then adjusted):
- A repo's `.tribunal.json` can no longer loosen an agent's permissions: `extraArgs` flags that change
  permissions, tools or the model are refused. Codex `-c` is allowed for reasoning effort, reasoning summary and
  verbosity only.
- `plansDir` must be a relative path inside the repo; topic names and config are checked before anything is
  written; tribunal refuses to write through a symlink from the topic folder down, or to a path a symlink takes
  out of the repo. A repo whose `docs/` links to another folder in it now works, commits included.
- Antigravity needs a git repo in any headless role (it used to run unisolated with a warning); the check runs
  before any agent is called.
- Configuration and path errors exit 1.

Models (from PR #1, then adjusted):
- `--planner-model`, `--reviewer-model`, `--arbiter-model`. A model and `extraArgs` stay with the agent they were
  set for: switching the role to another CLI, in any config layer or by flag, drops them.
- Each call records the model the CLI reported (Claude, Codex), the one requested, or "not reported"
  (Antigravity). `tribunal status` shows one line per role and Claude's reported cost; subscription use is never
  priced.

Skill:
- Still proposes you as planner and a reviewer that is not you, in one question; skips the question when the
  roles are already named. Always passes the agreed roles on the first run. Offers to resume an existing topic,
  avoids Antigravity outside git, mentions `--no-commit`, and reports the agents and models used.

Fixes:
- `loadConfig` no longer writes into the shared defaults (one call could leak into the next in the same process).

## 0.1.1 (2026-12-12)

- Skill: triggers on plain requests ("get a second opinion on the plan"), suggests a reviewer other than the
  calling agent, gives short progress updates and a plain-language final report.
- Codex marketplace file (`.agents/plugins/marketplace.json`), so Codex installs its own plugin folder.
- README: install and calling the skill first, FAQ, and a real example run in `examples/todo-tags`.

## 0.1.0 (2026-12-12)

First release.

- `tribunal` CLI: init, run, status, answer, doctor. Plan → review → revise loop with an on-demand arbiter for
  disputes, the round cap and (optionally) confirming "go".
- Adapters for Claude Code (`claude -p`), Codex (`codex exec`) and Antigravity CLI (`agy -p`), all read-only
  for reviewer and arbiter; agy runs in a disposable git worktree.
- `self` planner: the agent that runs `tribunal` writes the plan in its own session.
- Structure checks with one retry; owner questions with recommended answers; a commit per step, never a push.
- Shared skill with plugin wrappers for Claude Code, Codex and Antigravity.
- Tested end to end: Claude Code as planner, Codex and Antigravity as reviewer and arbiter (see docs/cli-notes.md).
