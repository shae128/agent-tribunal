# agent-tribunal

Have one coding agent write an implementation plan, a **different** agent review it against your code, and a
third settle disputes. The plan gets revised until the reviewer approves or the round limit is reached.

```
planner ──► plan.md ──► reviewer ──► review-1.md ──► planner checks each finding, revises ──► review-2.md …
                                                         │ rejects a major finding?
                                                         └──► arbiter rules (binding)
```

Each role is one of **Claude Code** (`claude`), **Codex** (`codex`) or **Antigravity CLI** (`agy`), in any
combination. Every role runs in its own fresh headless process, so the reviewer never shares the planner's
context. That independence is why it finds what the planner missed.

> **Status: v0.1, early.** Tested end to end on small repos with all three agents in each role. Expect rough
> edges on large codebases; issues and reports from real runs are welcome.

## Why

A plan reviewed by the agent that wrote it inherits that agent's blind spots. Reviewing it by hand with a second
agent works well, but means copying prompts back and forth, keeping review numbers straight and remembering
which findings were fixed. `tribunal` automates that loop and keeps the record in plain files in your repo.

## Requirements

- Node.js 20 or newer
- At least two of: [Claude Code](https://docs.claude.com/en/docs/claude-code), [Codex CLI](https://github.com/openai/codex),
  Antigravity CLI. Each must be installed and logged in.
- Git (recommended: commits per step, and a sandbox for agents without a read-only mode)

## Install

```bash
npm install -g agent-tribunal
```

```bash
tribunal doctor
```

`doctor` shows which agent CLIs it found and the default roles.

## Quick start (in a terminal)

```bash
tribunal init billing-retries --brief-text "Retry failed card payments up to 3 times with backoff"
```

Edit `docs/plans/billing-retries/brief.md`: what the plan is for, constraints, and the key files to read. Then:

```bash
tribunal run billing-retries --planner claude --reviewer agy --arbiter codex
```

Each call can take several minutes. When it ends:

```bash
tribunal status billing-retries
```

## What a run looks like

A real headless run on a small todo app (planner `claude`, reviewer `agy`, arbiter `codex`, `--confirm-go`):

```
[tribunal] plan: claude ok (1m29s)
[tribunal] review-1: agy ok (3m56s)
[tribunal] review 1: verdict revise; new 0 blocker, 2 major, 6 minor, 0 nit; 0/0 earlier closed
[tribunal] revise-r1: claude ok (1m47s)
[tribunal] review-2: agy ok (1m51s)
[tribunal] review 2: verdict go; new 0 blocker, 0 major, 0 minor, 0 nit; 2/2 earlier closed
[tribunal] arbiter confirming go: go
[tribunal] finished: approved after 2 review(s); plan revision 2: docs/plans/tags/plan.md
[tribunal] open owner questions (8):
[tribunal]   Q1 (before step 1): Should tags be case-insensitive? [recommended: Yes. Lowercase on input …]
```

About 9 minutes in all, and about $0.70 of Claude usage for the two planner calls. Agy and Codex used their
own plans. A review is a full agent session that reads your code, so expect minutes per call, not seconds.

## Using it from inside an agent

Install the CLI first (`npm install -g agent-tribunal`): the plugin adds only the `tribunal` skill, which calls
the CLI. The agent you are talking to plays the planner
in its own session (`--planner self`), and `tribunal` runs the reviewer and the arbiter headless in between.

| Agent | Install |
|---|---|
| Claude Code | `/plugin install agent-tribunal --marketplace shae128/agent-tribunal` (or `/plugin marketplace add shae128/agent-tribunal`, then `/plugin install agent-tribunal`) |
| Codex | `codex plugin marketplace add shae128/agent-tribunal`, then `codex plugin add agent-tribunal@agent-tribunal` |
| Antigravity | `git clone https://github.com/shae128/agent-tribunal`, then `agy plugin install ./agent-tribunal/plugins/agy` |

Then ask, for example: *"Plan the billing retries feature with tribunal; have codex review it."*

The skill text is the same for all three: [skill/SKILL.md](skill/SKILL.md).

## Files

Everything for one plan lives in `docs/plans/<topic>/`:

| File | What |
|---|---|
| `brief.md` | what the plan is for (you write it) |
| `plan.md` | the plan; the planner rewrites it each revision |
| `review-N.md` | review of plan revision N: verdict, findings with severity and file:line evidence |
| `decisions.md` | the planner's verdict on every finding (accepted / partly / rejected, with evidence), and arbiter rulings |
| `questions.md` | owner questions: business decisions no agent may answer, each with a recommended answer and a deadline step |
| `tribunal.json` | local run state (git-ignored) |
| `.runs/` | every prompt, raw output and plan diff (git-ignored) |

Agents never write these files themselves: each returns text, `tribunal` checks its structure and writes the
file. In a git repo, `tribunal` commits the plan folder after each step (`tribunal(<topic>): review 2 (agy)`).
It never pushes.

## How the loop decides

- **Severity**: blocker, major, minor, nit. The reviewer ends with `Verdict: go` or `Verdict: revise`.
- **Approved** when the verdict is `go`, there are no new blockers or majors, and every earlier blocker or major
  is confirmed fixed. Remaining minors get one final planner pass without another review.
- **The planner verifies every finding** against the code and may reject it with evidence.
- **The arbiter runs only when needed**: when the planner rejects a blocker or major (it rules uphold or
  overturn, and upheld findings go straight back to the planner), when the round limit is hit (it rules go or
  no-go), and, with `--confirm-go`, to confirm the reviewer's approval. A "go" that still lists changes is a
  conditional go: the planner applies them in one last pass, without another review.
- **Owner questions** are collected for you. The loop pauses only if one is marked as blocking the plan; answer
  with `tribunal answer <topic> Q2 "…"`.
- **Structure checks**: every answer is checked (sections, verdict line, finding ids, a status for each open
  finding, a decision for each finding). A bad answer is retried once with the exact problems listed; a second
  failure stops the run. `tribunal run` resumes where it stopped.

## Configuration

Defaults: planner `claude`, reviewer `agy`, arbiter `codex`, 4 review rounds, 20-minute timeout per call.
Override them in `~/.config/agent-tribunal/config.json`, in `.tribunal.json` at the repo root, or with flags.
A topic keeps its roles, `--max-rounds`, `--confirm-go`, timeout and commit setting from its first run, so `tribunal run <topic>` with no flags resumes the same way; flags change them.

```json
{
  "roles": {
    "planner":  { "agent": "claude" },
    "reviewer": { "agent": "codex", "model": null },
    "arbiter":  { "agent": "agy", "extraArgs": [] }
  },
  "maxRounds": 4,
  "arbiter": { "confirmGo": false },
  "plansDir": "docs/plans",
  "timeoutMinutes": 20,
  "commit": true,
  "finalTouchUp": true
}
```

| Flag | |
|---|---|
| `--planner`, `--reviewer`, `--arbiter` | `claude`, `codex`, `agy` (planner also `self`) |
| `--max-rounds N` | review rounds before the arbiter decides |
| `--confirm-go` | the arbiter confirms the reviewer's approval |
| `--no-commit` | do not commit |
| `--timeout MIN` | per call |

Exit codes: `0` approved, `1` usage error, `2` failed, `3` waiting for an owner answer, `4` waiting for the
`self` planner, `5` the arbiter said no-go.

## How each agent is run

| | Claude Code | Codex | Antigravity CLI |
|---|---|---|---|
| Command | `claude -p --output-format json` | `codex exec -o <file> -` | `agy -p=… --output-format json` |
| Prompt | stdin | stdin | a prompt file (no stdin support) |
| Read-only | `--permission-mode dontAsk --tools Read,Grep,Glob --strict-mcp-config` | `--sandbox read-only` | `write_file` denied, and run in a throwaway git worktree |

Antigravity CLI has no read-only mode that keeps the shell (plan mode writes its own plan file; default mode
and `--sandbox` both allow writes), so `tribunal` runs it in a disposable worktree and reports any file it
touched there. Details: [docs/cli-notes.md](docs/cli-notes.md).

**Reviewers can be strict.** Codex in particular tends to find a new edge case every round (file modes,
symlinks, partial writes). The reviewer prompt asks it to match severity to the project's stakes, and the
round limit plus the arbiter stop an endless loop, but expect the planner to reject some findings with
evidence. That is the loop working.

**Cost**: each call is a full agent session that reads your code. Claude Code also loads your global
CLAUDE.md, plugins and settings into every headless call; pass `"extraArgs": ["--bare"]` if you use an API
key and want lean calls.

## Development

```bash
npm test
```

Tests mock the three CLIs (`test/fixtures/bin/`) through the `TRIBUNAL_CLAUDE_BIN`, `TRIBUNAL_CODEX_BIN` and
`TRIBUNAL_AGY_BIN` environment variables; no agent is called. After editing `skill/SKILL.md`, run
`npm run sync-plugins` to update the plugin copies.

Design: [docs/design.md](docs/design.md). Background: [docs/origin.md](docs/origin.md).

## Not yet

A developer role that implements the approved plan step by step with a review per step; ACP sessions instead of
one-shot processes; several reviewers in parallel.

## License

MIT
