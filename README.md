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
  <a href="#-get-started-in-2-minutes"><b>Install</b></a> ·
  <a href="#-call-it-from-your-agent"><b>Call it from your agent</b></a> ·
  <a href="examples/todo-tags">See a real result</a> ·
  <a href="#-faq">FAQ</a>
</p>

---

## ⚡ Get started in 2 minutes

**You need:** Node.js 20+, git, and at least two of [Claude Code](https://docs.claude.com/en/docs/claude-code),
[Codex CLI](https://github.com/openai/codex) and Antigravity CLI, installed and logged in. The agents' command-line
tools are needed even if you work in their desktop apps: tribunal runs the reviewer and arbiter through them.

**1. Install the `tribunal` command** (once per machine):

```bash
npm install -g agent-tribunal
tribunal doctor        # shows which agents it found
```

**2. Add the skill to the agent you work in**, from its desktop app or its command line (CLI). Either way
works, and both share the same install:

<img src="https://img.shields.io/badge/Claude_Code-d97706" alt="Claude Code">

- 🖥️ **Desktop app:** Settings → **Plugins** → **Add** → add marketplace, enter `shae128/agent-tribunal`, then
  install **Agent tribunal**. (Typing `/plugin` in the app opens this same window.)
- ⌨️ **CLI:** inside Claude Code, type

  ```text
  /plugin install agent-tribunal --marketplace shae128/agent-tribunal
  ```

  or from your shell: `claude plugin marketplace add shae128/agent-tribunal`, then
  `claude plugin install agent-tribunal@agent-tribunal`.

<img src="https://img.shields.io/badge/Codex-10b981" alt="Codex">

- ⌨️ **CLI:**

  ```bash
  codex plugin marketplace add shae128/agent-tribunal
  codex plugin add agent-tribunal@agent-tribunal
  ```

- 🖥️ **Desktop app** (the ChatGPT app): it has no button to add your own GitHub marketplace, so run the two
  commands above once. The app uses the same Codex settings as the CLI, so the skill is then available there too.

<img src="https://img.shields.io/badge/Antigravity-6366f1" alt="Antigravity">

- ⌨️ **CLI:**

  ```bash
  agy plugin install https://github.com/shae128/agent-tribunal/tree/main/plugins/agy
  ```

- 🖥️ **Desktop app:** its Plugins page installs from Google's marketplace only, so run the command above once.
  The plugin then shows up in the app under **Plugins → Installed**, and in the Antigravity IDE.

**3. Start a new session** in that agent, so it loads the skill. That's it.

## 💬 Call it from your agent

Open your project in the agent and either call the skill by name or just ask in plain words. In the Claude app,
use the **Code** tab: the skill runs commands on your computer, so it needs a local session.

| Agent | Call it directly (app and CLI) | Or just say |
|---|---|---|
| **Claude Code** | `/agent-tribunal:tribunal plan rate limiting for the API` | *"Plan rate limiting with tribunal"* |
| **Codex** | type `$`, pick **agent-tribunal:tribunal**, then your request | *"Use tribunal to plan rate limiting"* |
| **Antigravity** | `/tribunal plan rate limiting for the API` | *"Plan rate limiting with tribunal"* |

The agent proposes a setup in one question (topic, itself as planner, another agent as reviewer, a third as
arbiter) and skips the question if your request already names the roles. It writes the plan itself and runs
the other agents as reviewer and arbiter in separate sessions. When it finishes you get the approved plan, what
each review found, and the business questions only you can answer.

**Things to ask:**

- *"Plan the CSV export feature with tribunal. Have Codex review it."*
- *"I want to move sessions from cookies to Redis. Make a plan with tribunal, Antigravity reviews, max 3 rounds."*
- *"Cross-review this migration plan with another agent before we start."*
- *"Plan how to add dark mode. Keep it small; ask me before anything that changes the database."*

> [!TIP]
> **It plans; it does not code.** tribunal only writes and commits Markdown in `docs/plans/<topic>/`, and never
> pushes. Claude and Codex review read-only; Antigravity runs in a throwaway git copy of your repo (its shell
> still runs, so use it on code you trust). [More in the FAQ](#-faq)

## 👀 See a real result

[`examples/todo-tags`](examples/todo-tags) is an unedited run: Claude Code planned tags for a small todo app,
Antigravity reviewed, Codex confirmed. Open [review-1.md](examples/todo-tags/plan/review-1.md) to see the kind
of findings you get, for example:

> **F1.2 [major] `tagCounts` does not guard against `Object.prototype` key collisions.** Valid tags include
> `constructor` and `__proto__` … a plain-object implementation will corrupt output … Required change: accumulate
> counts in a `Map`, and add a unit test.

The planner had missed it; the approved plan now requires a `Map`, with a test.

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

## 🔄 How it works inside your agent

The agent you talk to plays the planner in its own session (`--planner self`), so it plans with everything it
already knows about your project. `tribunal` runs the reviewer and the arbiter as separate headless agents in
between, and keeps the record.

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

## 🖥️ Run it from a terminal

No agent app needed: every role, the planner included, runs headless.

A **topic** is one plan: a short name you choose (like `billing-retries`) that is also the name of its folder,
`docs/plans/<topic>/`. You create it with `tribunal init`, and every other command takes the same name. In your
repo:

```bash
tribunal init billing-retries --brief-text "Retry failed card payments up to 3 times with backoff"
# edit docs/plans/billing-retries/brief.md: goal, constraints, key files to read
tribunal run billing-retries --planner claude --reviewer agy --arbiter codex
```

Pick a model per role if you want one; otherwise each CLI uses its own default:

```bash
tribunal run billing-retries --reviewer codex --reviewer-model <model-id> --arbiter claude --arbiter-model <model-id>
```

Each call is a full agent session, so a run takes minutes. Check on it at any time:

```bash
tribunal status billing-retries
tribunal status                    # every topic in this repo
```

`status` also shows which model each role used and where that name comes from: **reported** by the CLI
(Claude, Codex), **requested** by you, or **not reported** (Antigravity does not say which model it used). Only
Claude reports a dollar cost; subscription use is never turned into one.

Every command explains itself: `tribunal --help` for the overview, `tribunal <command> --help` (or `-h`, or
`tribunal help <command>`) for one command, and `tribunal --version` (or `-v`). A mistyped command, option or
topic gets a "did you mean".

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

Agy and Codex used their own plans. All the files from this run are in [examples/todo-tags](examples/todo-tags).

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

## 🔨 Build the plan

Once a plan is approved, `tribunal implement` builds it, one rollout step at a time, with the same idea: one
agent writes the code, a **different** agent reviews it.

```bash
tribunal implement billing-retries --developer codex --reviewer agy --arbiter claude --setup "npm ci"
```

For each step:
1. The **developer** writes the code for that step only.
2. Tribunal runs your tests and commits.
3. The **reviewer** reads that step's diff against the plan and your project's rules.
4. Findings go back to the developer, who fixes them or rejects them with evidence; the **arbiter** settles
   disputes and decides at the round limit (2 per step by default).

Failing tests always block a step. A question marked "before step N" pauses the build before step N.

**Where the code goes.** Into a separate git worktree next to your repo (`<repo>.tribunal/<repo>-<topic>`), on its
own branch, `tribunal/<topic>`. Your checkout and branches are never touched, and nothing is pushed or merged.

**Your project's rules.** Each CLI loads only its own rules file (Claude Code `CLAUDE.md`, Codex `AGENTS.md`,
Antigravity `AGENTS.md` and `GEMINI.md`), so every prompt tells the agents to read all of them, plus
`CONTRIBUTING` and `docs/adr`.

**What ends up in git.** Every change is a commit on `tribunal/<topic>`, and the full record sits next to it in
`docs/plans/<topic>/impl/`: the developer's report and test log for every round, every review, every decision
and ruling. When you merge and push, all of it goes to GitHub with the code.

```bash
git log --oneline main..tribunal/billing-retries    # what was built, step by step
git diff main...tribunal/billing-retries            # the whole change
git merge tribunal/billing-retries                  # take it (then push as usual)
git worktree remove ../myrepo.tribunal/myrepo-billing-retries
```

`--through 2` stops after step 2; run it again to continue. `--developer self` lets the agent you are talking
to write the code (tribunal stops with exit 4 when it is its turn). `tribunal implement --help` lists everything.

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

## ❓ FAQ

<details>
<summary><b>Will it change my code?</b></summary>

No. It writes Markdown files in `docs/plans/<topic>/` and commits only that folder. It never pushes.

- Claude and Codex review with read-only settings (read tools only; read-only sandbox).
- Antigravity has no read-only mode. tribunal denies its file-write tool and runs it in a throwaway git copy of
  your repo, then discards anything it changed there. Its shell still runs, so this protects your repo, not
  your whole computer: use it on code you trust.
- A repo's `.tribunal.json` cannot loosen any of this: flags that change permissions, tools or the model are
  refused.

</details>

<details>
<summary><b>Do I need all three agents?</b></summary>

Two is enough: one plans, the other reviews and arbitrates. Three is best, because the arbiter is then
independent of both. `tribunal doctor` shows what you have.

</details>

<details>
<summary><b>How long does it take, and what does it cost?</b></summary>

Each review is a full agent session that reads your code: expect a few minutes per call and 10 to 30 minutes for a
whole plan. Each agent uses your own subscription or API key. In the example run, Claude's two planner calls cost
about $0.70; Codex and Antigravity used their own plans.

</details>

<details>
<summary><b>I'm not a developer. Is this for me?</b></summary>

If you ask an AI agent to build things, yes. You don't need to read the reviews: what comes back is a plan two
agents agreed on, plus a short list of business questions in plain language (each with a recommended answer).
Answer those, and hand the plan to your agent to build.

</details>

<details>
<summary><b>What if the agents disagree forever?</b></summary>

They can't: there is a round limit (4 by default). At the limit the arbiter reads everything and decides go or
no-go, with a list of what must still change.

</details>

<details>
<summary><b>Does it work without git?</b></summary>

Yes, without commits, with Claude and Codex in the headless roles. Antigravity needs git for its throwaway
copy, so outside a git repo tribunal refuses it in any role (before running anything).

</details>

<details>
<summary><b>Can I run it without an agent app, just from the terminal?</b></summary>

Yes, see [Run it from a terminal](#%EF%B8%8F-run-it-from-a-terminal). A headless agent then plays the planner too.

</details>

## ⚙️ Configuration

Defaults: planner `claude`, reviewer `agy`, arbiter `codex`, 4 review rounds, 20-minute timeout per call.
Override them in `~/.config/agent-tribunal/config.json`, in `.tribunal.json` at the repo root, or with flags.
A topic keeps its roles, models and settings from its first run, so `tribunal run <topic>` with no flags resumes
the same way. Switching a role to another agent drops the model and `extraArgs` set for the old one.

| Flag | |
|---|---|
| `--planner`, `--reviewer`, `--arbiter` | `claude`, `codex`, `agy` (planner also `self`) |
| `--planner-model`, `--reviewer-model`, `--arbiter-model` | a model id for that role's CLI (default: the CLI's own) |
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

`extraArgs` adds flags to a role's CLI, but never ones that change permissions, tools or the model (use
`"model"` for that). For Codex, `-c` is allowed only for `model_reasoning_effort`, `model_reasoning_summary` and
`model_verbosity`, e.g. `"extraArgs": ["-c", "model_reasoning_effort=high"]`. `plansDir` must be a relative
path inside the repo.

</details>

<details>
<summary><b>Exit codes</b></summary>

| Code | Meaning |
|:---:|---|
| `0` | approved |
| `1` | usage or configuration error |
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

- [x] A developer role that implements the approved plan step by step, with a review per step (`tribunal implement`, 0.2)
- [ ] Open a pull request at the end of `tribunal implement` (opt-in)
- [ ] ACP sessions instead of one-shot processes
- [ ] Several reviewers in parallel

> **Status: v0.2, early.** Tested end to end on small repos: Claude Code as planner, Codex and Antigravity as
> both reviewer and arbiter. Expect rough edges on large codebases; issues and reports from real runs are welcome.

## 📄 License

[MIT](LICENSE)
