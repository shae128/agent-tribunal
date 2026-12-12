<p align="center">
  <img src="docs/assets/banner.svg" alt="agent-tribunal: one agent plans, another reviews, a third arbitrates" width="100%">
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/agent-tribunal"><img src="https://img.shields.io/npm/v/agent-tribunal?color=f59e0b&label=npm" alt="npm version"></a>
  <a href="https://github.com/shae128/agent-tribunal/actions/workflows/test.yml"><img src="https://github.com/shae128/agent-tribunal/actions/workflows/test.yml/badge.svg" alt="tests"></a>
  <img src="https://img.shields.io/node/v/agent-tribunal?color=10b981" alt="node version">
  <img src="https://img.shields.io/badge/dependencies-0-6366f1" alt="zero dependencies">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/shae128/agent-tribunal?color=64748b" alt="MIT license"></a>
</p>

<p align="center">
  <b>Cross-agent plan review for coding agents.</b><br>
  One agent writes the implementation plan, a <i>different</i> agent reviews it against your code, and a third
  settles disputes, until the plan is approved.
</p>

<p align="center">
  <a href="#-quick-start">Quick start</a> ·
  <a href="#-use-it-from-inside-your-agent">Inside your agent</a> ·
  <a href="#-how-the-loop-decides">How it decides</a> ·
  <a href="#%EF%B8%8F-configuration">Configuration</a>
</p>

---

## ✨ Why

A plan reviewed by the agent that wrote it inherits that agent's blind spots. A second agent, in its own fresh
session, checks every claim against the code and finds what the first one missed. Doing that by hand means
copying prompts back and forth, keeping review numbers straight and remembering which findings were fixed.

`tribunal` runs that loop for you and keeps the whole record in plain Markdown files in your repo.

<table>
<tr>
<td width="33%" valign="top">

### 📝 Planner
Writes `plan.md` from your brief, grounded in the code with `file:line` references. Checks every review
finding and accepts, partly accepts or rejects it with evidence.

</td>
<td width="33%" valign="top">

### 🔍 Reviewer
Reads the plan and the code in a **separate session**, read-only. Returns findings by severity and a verdict:
`go` or `revise`.

</td>
<td width="33%" valign="top">

### ⚖️ Arbiter
Called only when needed: rules on disputed findings, decides at the round limit, and (optionally) confirms the
final `go`.

</td>
</tr>
</table>

Each role can be **Claude Code** (`claude`), **Codex** (`codex`) or **Antigravity CLI** (`agy`), in any
combination. The planner can also be **you**: the agent you are already talking to.

## 🔁 The loop

```mermaid
flowchart TD
    B([📄 brief.md]) --> P[📝 Planner writes plan.md]
    P --> R[🔍 Reviewer writes review-N.md]
    R -->|go| OK([✅ Approved])
    R -->|revise| D{📝 Planner checks<br/>each finding}
    D -->|accepts, revises| P
    D -->|rejects a major| A[⚖️ Arbiter rules]
    A -->|uphold: fix it| P
    A -->|overturn: dropped| R
    R -.->|round limit| C[⚖️ Arbiter: go or no-go]
    C -.-> OK
```

Every step is committed to git (`tribunal(<topic>): review 2 (agy)`), so the plan's history is easy to
follow. `tribunal` never pushes.

## 🚀 Quick start

**Requirements:** Node.js 20+, git, and at least two of
[Claude Code](https://docs.claude.com/en/docs/claude-code), [Codex CLI](https://github.com/openai/codex) and
Antigravity CLI, each installed and logged in.

```bash
npm install -g agent-tribunal
tribunal doctor
```

`doctor` shows which agent CLIs it found and the default roles. Then, in your repo:

```bash
tribunal init billing-retries --brief-text "Retry failed card payments up to 3 times with backoff"
# edit docs/plans/billing-retries/brief.md: goal, constraints, key files to read
tribunal run billing-retries --planner claude --reviewer agy --arbiter codex
```

Each call is a full agent session, so a run takes minutes. Check on it at any time:

```bash
tribunal status billing-retries
```

## 🎬 What a run looks like

A real headless run on a small todo app (`claude` plans, `agy` reviews, `codex` arbitrates, `--confirm-go`):

```console
$ tribunal run tags --planner claude --reviewer agy --arbiter codex --confirm-go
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

| ⏱️ Time | 💵 Claude usage | 🔍 Reviews | ❓ Owner questions |
|:---:|:---:|:---:|:---:|
| ~9 min | ~$0.70 | 2 (8 findings → 0) | 8, each with a recommended answer |

Agy and Codex used their own plans.

## 🤖 Use it from inside your agent

Install the CLI first (`npm install -g agent-tribunal`), then the plugin for your agent. The plugin adds a
`tribunal` skill: the agent you are talking to plays the planner in its own session (`--planner self`), and
`tribunal` runs the reviewer and the arbiter headless in between.

| Agent | Install the plugin |
|---|---|
| <img src="https://img.shields.io/badge/Claude_Code-d97706" alt="Claude Code"> | `/plugin install agent-tribunal --marketplace shae128/agent-tribunal` |
| <img src="https://img.shields.io/badge/Codex-10b981" alt="Codex"> | `codex plugin marketplace add shae128/agent-tribunal`<br>`codex plugin add agent-tribunal@agent-tribunal` |
| <img src="https://img.shields.io/badge/Antigravity-6366f1" alt="Antigravity"> | `git clone https://github.com/shae128/agent-tribunal`<br>`agy plugin install ./agent-tribunal/plugins/agy` |

Then just ask:

> *"Plan the billing retries feature with tribunal; have codex review it."*

```mermaid
sequenceDiagram
    participant You
    participant Agent as Your agent (planner)
    participant T as tribunal
    participant Rev as Reviewer (headless)
    You->>Agent: "Plan X with tribunal"
    Agent->>T: tribunal run X --planner self
    T-->>Agent: exit 4: your turn, prompt file
    Agent->>Agent: writes plan.md
    Agent->>T: tribunal run X
    T->>Rev: review revision 1
    Rev-->>T: review-1.md
    T-->>Agent: exit 4: revise
    Note over Agent,T: …until approved (exit 0)
    Agent-->>You: plan, findings per round, owner questions
```

The skill text is the same for all three agents: [skill/SKILL.md](skill/SKILL.md).

## 📁 What ends up in your repo

Everything for one plan lives in `docs/plans/<topic>/`:

```text
docs/plans/billing-retries/
├── brief.md        you write it: goal, constraints, files to read
├── plan.md         the plan, rewritten each revision
├── review-1.md     verdict + findings with severity and file:line evidence
├── review-2.md     …plus the status of every earlier finding
├── decisions.md    planner verdict on every finding, arbiter rulings
├── questions.md    owner questions, each with a recommended answer
├── tribunal.json   local run state (git-ignored)
└── .runs/          every prompt, raw output and plan diff (git-ignored)
```

Agents never write these files themselves: each one returns text, `tribunal` checks its structure and writes the
file.

## 🧭 How the loop decides

| Topic | Rule |
|---|---|
| **Severity** | `blocker`, `major`, `minor`, `nit`. The reviewer ends with `Verdict: go` or `Verdict: revise`. |
| **✅ Approved** | The verdict is `go`, there are no new blockers or majors, and every earlier one is confirmed fixed. Remaining minors get one final planner pass, without another review. |
| **📝 Planner pushback** | The planner verifies every finding against the code and may reject it with evidence. |
| **⚖️ Arbiter** | Runs only when needed: a rejected blocker or major (uphold / overturn), the round limit (go / no-go), and with `--confirm-go`, the final approval. A "go" that still lists changes is a conditional go: the planner applies them in one last pass. |
| **❓ Owner questions** | Business decisions no agent may make are collected for you, each with a recommended answer. The loop pauses only for one marked as blocking; answer with `tribunal answer <topic> Q2 "…"`. |
| **🧪 Structure checks** | Every answer is checked (sections, verdict line, finding ids, a status for each open finding, a decision for each finding). A bad answer is retried once with the exact problems listed; `tribunal run` resumes where it stopped. |

> [!NOTE]
> **Reviewers can be strict.** Codex in particular tends to find a new edge case every round. The reviewer
> prompt asks it to match severity to the project's stakes, and the round limit plus the arbiter stop an
> endless loop. Expect the planner to reject some findings with evidence: that is the loop working.

## ⚙️ Configuration

Defaults: planner `claude`, reviewer `agy`, arbiter `codex`, 4 review rounds, 20-minute timeout per call.
Override them in `~/.config/agent-tribunal/config.json`, in `.tribunal.json` at the repo root, or with flags.
A topic keeps its roles and settings from its first run, so `tribunal run <topic>` with no flags resumes the
same way.

| Flag | |
|---|---|
| `--planner`, `--reviewer`, `--arbiter` | `claude`, `codex`, `agy` (planner also `self`) |
| `--max-rounds N` | review rounds before the arbiter decides |
| `--confirm-go` | the arbiter confirms the reviewer's approval |
| `--no-commit` | do not commit |
| `--timeout MIN` | per call |

<details>
<summary><b>Config file example</b></summary>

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

</details>

<details>
<summary><b>Exit codes</b></summary>

| Code | Meaning |
|:---:|---|
| `0` | approved |
| `1` | usage error |
| `2` | a role failed twice; `tribunal run` resumes at that step |
| `3` | waiting for an owner answer |
| `4` | waiting for the `self` planner |
| `5` | the arbiter said no-go |

</details>

<details>
<summary><b>How each agent is run (read-only, headless)</b></summary>

| | Claude Code | Codex | Antigravity CLI |
|---|---|---|---|
| Command | `claude -p --output-format json` | `codex exec -o <file> -` | `agy -p=… --output-format json` |
| Prompt | stdin | stdin | a prompt file (no stdin support) |
| Read-only | `--permission-mode dontAsk --tools Read,Grep,Glob --strict-mcp-config` | `--sandbox read-only` | `write_file` denied, and run in a throwaway git worktree |

Antigravity CLI has no read-only mode that keeps the shell (plan mode writes its own plan file; default mode
and `--sandbox` both allow writes), so `tribunal` runs it in a disposable worktree and reports any file it
touched there. Details: [docs/cli-notes.md](docs/cli-notes.md).

</details>

<details>
<summary><b>Cost</b></summary>

Each call is a full agent session that reads your code. Claude Code also loads your global CLAUDE.md, plugins
and settings into every headless call; pass `"extraArgs": ["--bare"]` if you use an API key and want lean calls.

</details>

## 🛠️ Development

```bash
npm test
```

Tests mock the three CLIs (`test/fixtures/bin/`) through the `TRIBUNAL_CLAUDE_BIN`, `TRIBUNAL_CODEX_BIN` and
`TRIBUNAL_AGY_BIN` environment variables; no agent is called. After editing `skill/SKILL.md`, run
`npm run sync-plugins` to update the plugin copies.

Design: [docs/design.md](docs/design.md) · CLI notes: [docs/cli-notes.md](docs/cli-notes.md) ·
Background: [docs/origin.md](docs/origin.md) · [Changelog](CHANGELOG.md)

## 🗺️ Roadmap

- [ ] A developer role that implements the approved plan step by step, with a review per step
- [ ] ACP sessions instead of one-shot processes
- [ ] Several reviewers in parallel

> **Status: v0.1, early.** Tested end to end on small repos: Claude Code as planner, Codex and Antigravity as
> both reviewer and arbiter. Expect rough edges on large codebases; issues and reports from real runs are welcome.

## 📄 License

[MIT](LICENSE)
