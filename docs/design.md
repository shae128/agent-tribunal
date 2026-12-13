# agent-tribunal: design

Status: implemented in v0.1 (this document is kept in step with the code). Background: [origin.md](origin.md). CLI facts: [cli-notes.md](cli-notes.md).

## 1. What it does

`tribunal` runs a plan → review → revise loop across different coding agents. Each role runs in its own fresh,
headless process, so the reviewer never shares the planner's context. Files in the repo are the only contract
between roles.

Roles:

| Role | Writes? | Job |
|---|---|---|
| planner | plan text (via the core) | writes `plan.md`, verifies each finding against the code, revises |
| reviewer | no intended repository edits | audits the plan against the code, writes findings with severity and evidence |
| arbiter | no intended repository edits | rules on disputed findings, decides at the round cap, optionally confirms "go" |
| developer | yes (later) | implements the approved plan step by step (v2; out of scope for v1) |

Each role is one of `claude`, `codex`, `agy`. Any combination works, including the same CLI in two roles
(still separate processes and contexts).

## 2. Role config

Resolved in this order, later wins:

1. built-in defaults
2. user config `~/.config/agent-tribunal/config.json`
3. repo config `.tribunal.json` at the repo root
4. command-line flags: `--planner codex --reviewer agy --arbiter claude`

```json
{
  "roles": {
    "planner":  { "agent": "claude" },
    "reviewer": { "agent": "agy", "model": null, "extraArgs": [] },
    "arbiter":  { "agent": "codex" }
  },
  "maxRounds": 4,
  "arbiter": { "confirmGo": false },
  "plansDir": "docs/plans",
  "timeoutMinutes": 20,
  "commit": true
}
```

Defaults: planner `claude`, reviewer `agy`, arbiter `codex`. `tribunal doctor` says which are installed. The
skill entry points ask the user in their own agent UI which roles to use and pass flags.

A fourth agent value, `self`, means "the agent that called tribunal". Only the planner may be `self`: the loop
then pauses at each planner turn (exit code 4) with the rendered prompt, the calling agent writes `plan.md`,
`decisions.md` and `questions.md` in its own session, and the next `tribunal run` validates those files,
commits them and goes on. This is how the skills keep the user talking to one agent.

## 3. Files per plan

Everything for one plan lives in `<plansDir>/<topic>/`:

| File | Written by | Content |
|---|---|---|
| `brief.md` | human / calling agent | what the plan is for, constraints, key files |
| `plan.md` | planner (through the core) | the plan; skeleton from origin.md minus the findings map |
| `review-N.md` | reviewer (through the core) | review of plan revision N, fixed structure (section 6) |
| `decisions.md` | planner, arbiter (through the core) | append-only: per review, each finding → accepted / rejected / partly, evidence, where addressed; arbiter rulings |
| `questions.md` | planner (through the core), human | owner questions: id, question, recommended answer, must be answered before step X, status, answer |
| `tribunal.json` | core | local run state: roles and run settings (rounds, confirm-go, timeout, commit) kept from the first run, round, next step, commit per revision, review counts (git-ignored: it records the sha of commits made after it) |
| `.runs/` | core | per call: prompt, argv, raw output, stderr, answer; plan diffs (git-ignored) |

The findings map moves out of `plan.md` into `decisions.md`, so the plan the developer gets stays clean.

**Agents never write plan or review files directly.** Every role returns text on stdout; the core validates it
and writes the file. Claude and Codex reviewer/arbiter calls use read-only CLI controls. Antigravity denies its
direct file-write tool and runs against a disposable Git snapshot, but its shell can still execute commands;
this isolates repository edits, not arbitrary operating-system side effects. Run it only against trusted code.
(The planner returns the whole `plan.md` each revision, between file markers; the git diff shows what changed.)

**What tribunal writes, and where.** Every file it writes lives under `<plansDir>/<topic>/`. `plansDir` must be
a relative path without `..`. A symlink above the topic folder (a repo whose `docs/` links to another folder in
it) is allowed when its real path stays inside the repo; nothing from the topic folder down may be a symlink.
Git is given the real path, since it refuses pathspecs through a symlink. These errors exit 1.

**Config the repo cannot loosen.** `extraArgs` may not carry flags that change permissions, tools or the model
(`--dangerously-*`, `--permission-mode`, `--sandbox`, `--add-dir`, Codex `--profile`/`-p`, `--approve-for-me`,
…). Codex `-c` is allowed only for `model_reasoning_effort`, `model_reasoning_summary` and `model_verbosity`. The
model is set with each role's `model` (or `--<role>-model`).

**Models.** A topic keeps each role's model with the agent it was chosen for, so switching the role to another
CLI drops it. Each call records the model and its source: `reported` (Claude: the `modelUsage` entry that cost
the most; Codex: the `model:` line of its stderr header), `requested` (configured, not confirmed), or `not
reported` (Antigravity's JSON has no model). Only Claude reports a dollar cost.

**Git.** If the repo is a git repo and `commit` is on, the core commits only the plan folder after each step:
`tribunal(<topic>): plan r1 (claude)`, `review 1 (agy)`, `plan r2`, … It never pushes. The commit of each plan
revision is stored in `tribunal.json`; the next reviewer gets `git diff <prev> <curr> -- plan.md` precomputed in
its prompt, so it does not need a shell to see what changed.

## 4. The loop

```
init ─► plan r1 ─► review 1 ─► stop? ──yes──► done (approved)
                     ▲           │no
                     │           ▼
                     │      planner verifies findings + revises (r N+1) + decisions
                     │           │
                     │      disputes? ──yes──► arbiter rules ─► overturned? ─► planner revises once more
                     │           │no
                     └───────────┘   (until maxRounds; then arbiter decides)
```

**Stop rule**, checked after each review (counts parsed from `review-N.md`, section 6):

- **approved**: verdict is `go`, no open blockers or majors among new findings, and every earlier blocker/major
  is `Fixed` or `Fixed differently (acceptable)`. Remaining minors/nits get one last planner pass with no
  further review (origin lesson: round 5 was unnecessary).
- **revise**: otherwise, if `round < maxRounds`.
- **round cap**: at `maxRounds` the arbiter reads the plan, the last review and `decisions.md` and returns
  `go` / `no-go` with the list of what must still change. A `go` with a non-empty "Must change" list is a
  conditional go: the planner applies the list in one final pass (no further review), and the run ends
  approved by the arbiter. A `no-go` ends the run for the human. The same applies to a confirm-go ruling.

The planner must verify each finding against the code and may reject it with evidence (origin lesson: one
reviewer claim was wrong).

## 5. Arbiter and owner questions

The arbiter runs **on demand** (default), never as a fourth voice every round:

1. **Dispute**: the planner rejected or partly rejected a blocker or major. The arbiter gets the finding, the
   planner's evidence and the code, and returns `uphold` (reviewer right: planner must address it) or
   `overturn` (planner right: closed). Rulings are binding and appended to `decisions.md`. Upheld findings send
   the planner back for one more revision before the next review.
2. **Round cap** (section 4).
3. **Confirm go** (only if `arbiter.confirmGo`): a final independent read before `approved`.

**Owner questions** are business decisions no agent may answer. Reviewer and planner list them; the planner
keeps `questions.md` (id, question, recommended answer assumed until decided, "before step X"). The loop does
not stop for them unless one is marked `blocks: plan`; then it pauses with exit code 3. At the end the core
prints all open questions. In a terminal, `tribunal answer <topic> Q3 "…"` records the answer; inside an
agent, the skill asks the human in the agent's own UI and records it the same way. The next revision reads the
answers.

## 6. Structure checks and one retry

Each produced file is validated before it is written:

- **plan.md**: required sections (Summary, What exists today, Design, Tests, Risks and open questions, Phased
  rollout), non-empty, file markers balanced.
- **review-N.md**: required headings from the origin template; a `## Verdict` that ends with `Verdict: go` or
  `Verdict: revise`; each new finding as `### F<N>.<k> [blocker|major|minor|nit] <title>` with an
  `Evidence:` line; the previous-findings table has a status from the allowed set for every earlier
  blocker/major; counts are derived from the headings, not trusted from prose.
- **decisions block**: one entry per finding of the review, each `accepted|rejected|partly` with evidence.
- **arbiter ruling**: one `uphold|overturn` per disputed finding, or `go|no-go` at the cap.

On failure the core reruns the same role once, with the exact list of failed checks appended. A second failure
stops the run (`status: failed`, exit 2) and keeps the raw output in `.runs/`. A CLI that exits non-zero, times
out, or reports an error counts as a failure the same way.

## 7. Adapters

One small module per CLI with the same interface:

```js
run({ prompt, cwd, access: "read" | "write", timeoutMs, model, extraArgs, promptFile })
  → { text, exitCode, durationMs, usage, raw }
```

| | claude | codex | agy |
|---|---|---|---|
| call | `claude -p --output-format json --no-session-persistence` | `codex exec --ephemeral --skip-git-repo-check -o <file> -` | `agy -p="Read and follow <promptFile>" --output-format json --add-dir <runDir> --print-timeout` |
| prompt | stdin | stdin | prompt file |
| read-only | `--permission-mode plan --tools Read,Grep,Glob` | `--sandbox read-only` | deny `write_file` + snapshot worktree |
| answer | `.result` | the `-o` file | `.response` (`status` must be `SUCCESS`) |

The core enforces the timeout for all three (kill after `timeoutMinutes`). `agy` read-only roles run in a
throwaway `git worktree` at HEAD (a warning if the checkout has uncommitted changes the reviewer will not see);
the core reports and discards any change found there. The binary path can be overridden per CLI with an
environment variable (`TRIBUNAL_CLAUDE_BIN`, …), which is how tests swap in mock CLIs.

## 8. Packaging

```
bin/tribunal.js          CLI entry (Node ≥ 20, no runtime dependencies)
src/                     core: config, loop, state, git, prompts, validators, adapters/
templates/               prompt templates per role, plan skeleton, review skeleton
skill/SKILL.md           one skill text, shared by all three agents
plugins/claude/          Claude Code plugin: .claude-plugin/plugin.json + skills/tribunal → skill/
plugins/codex/           Codex plugin manifest + the same skill
plugins/agy/             Antigravity plugin.json + the same skill
test/                    node:test, mock CLIs in test/fixtures/bin
```

Commands:

```
tribunal init <topic> [--brief file]     create the folder and brief.md
tribunal run <topic> [role flags]        the whole loop, every role headless
tribunal status <topic>                  round, verdict, counts, open questions
tribunal answer <topic> <Qid> "<text>"   record an owner answer
tribunal doctor                          which CLIs are installed and logged in
```

**Two ways to drive it.** `tribunal run` with three CLI roles is fully headless. Inside an agent, the skill
runs `tribunal run --planner self`: the agent plans and revises in its own session, `tribunal` runs reviewer
and arbiter headless in between. Both write the same files. The state in `tribunal.json` records the next
step, so `run` is resumable after a pause, a failure or Ctrl-C.

Exit codes: 0 approved, 1 usage error, 2 failed (bad output twice, CLI error, timeout), 3 paused for an owner
question, 4 paused for a `self` planner turn, 5 ended without approval (arbiter `no-go` at the cap).

## 9. Not in v1

Developer role (gets the approved plan step by step, one commit per step, reviewer checks each step); ACP
sessions instead of one-shot processes; parallel reviewers; cost budgets per run.
