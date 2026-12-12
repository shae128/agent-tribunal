# Origin: the manual process this project automates

Written by the session that ran the process by hand (a tournament-app feature plan, 2026-12-03 to 12-12).
This is starting material, not a spec: the new project designs the real thing.

## What happened by hand

1. The planner agent (Claude Code) wrote a detailed implementation plan as a Markdown file and committed it locally.
2. The planner wrote a prompt for a reviewer agent. The user copied it into another agent.
3. The reviewer read the plan and the code, wrote `review-N.md` (fixed structure, severity tiers, file:line evidence)
   and replied with a one-paragraph verdict.
4. The user told the planner "review written to <path>". The planner verified every finding against the code (one
   reviewer claim was wrong and was rejected), revised the plan, added a "findings → where addressed" section,
   committed, and wrote the next reviewer prompt (based on the previous prompt, absolute paths, git diff range).
5. Repeat. Findings narrowed: review 1 had 22, review 2 had 12 (3 blockers), review 3 had 4 majors, review 4 had
   2 majors, and review 5 had 1 major and said "go". Round 5 was arguably unnecessary: review 4 already said no
   further cycle was needed.

## Lessons to keep

- Independence: each role runs in its own fresh context. That is why the reviewer found what the planner missed.
- Files are the contract: plan, review-N, a findings map per review, a git commit per revision, a diff range for the
  next reviewer. Nothing depends on one tool's chat.
- Both sides verify claims against the code. The planner must not accept findings blindly.
- Severity tiers (blocker / major / minor / nit) and a verdict (ready / ready after small changes / needs another
  revision; finally an explicit yes/no to start implementing) make the stop rule obvious.
- Reviewer prompts must not be rewritten from scratch each round: keep one template, update the revision number,
  files (absolute paths), diff range, and the list of new designs to audit.
- "Do not invent findings to fill the template" belongs in the final rounds.
- Owner questions (business decisions) are collected for the human, never answered by agents; each tagged with the
  step it must be answered before.
- Reviewer and arbiter are read-only; only the planner (and later the developer) write.

## Proposed design (from the conversation; refine it)

- Roles are configuration: planner, reviewer, arbiter, developer, each one of `claude`, `codex`, `agy`
  (Gemini CLI is excluded: Google sunset it for Antigravity CLI on 2026-06-18). The agent the user talks to
  orchestrates; it plays its own role and runs the others headless.
- Headless invocations checked on this Mac (2026-12-12):
  - Claude Code: `claude -p`, read-only via `--permission-mode plan`
  - Codex 0.177: `codex exec` (prompt as arg or stdin), read-only via `--sandbox read-only`
  - Antigravity CLI 1.5 (`agy`): `agy -p`, read-only via `--mode plan`, `--json-schema` for structured output,
    `--output-format json`, `--print-timeout`; also `agy acp` (Agent Client Protocol server)
- Shared folder per plan, e.g. `docs/plans/<topic>/plan.md`, `review-N.md`, `decisions.md`.
- Loop: plan → review (read-only) → planner verifies and revises → arbiter only for disagreements, the round cap,
  or confirming "go" → owner questions to the human → developer gets the plan step by step.
- Stop rule: no blockers and every major fixed and verified, or max rounds (default 4).
- One portable core (loop, templates, adapters per CLI) plus thin entry points per tool (Claude plugin/skill, Codex,
  Antigravity plugin). Built to be published on GitHub.
- Structure checks on every produced file; a malformed or missing file is a failed run (retry once).

## Reviewer prompt template (the last one used, revision 5)

The structure that worked. Project-specific parts are marked <…>.

```text
Your task: review REVISION <N> of an implementation plan. <purpose of this round>. Write your feedback as a Markdown
file.

Files (absolute paths):
- Plan, revision <N>: <abs path>
- Previous review: <abs path>
- Earlier reviews, if a finding points back to them: <abs paths>
- What changed: run `git diff <prev> <curr> -- <plan path>` in <repo abs path>

<2–3 sentences: the project and what the plan does. Nothing is implemented yet.>

Read in full: the plan, the previous review and <project rules file>. Check everything against the code, mainly:
<list of key files and folders>.

What to do
A. Finding by finding: the plan's mapping section maps each previous finding to where it is addressed. For each:
   read the new text, verify against the code that the fix works (not just mentioned, but sound), give a status:
   Fixed / Partly fixed / Not fixed / Fixed differently (and whether acceptable).
B. New designs in this revision: <list, each with what to try to break>.
C. Messages / wording rules: <project-specific>.
D. Consistency between sections; list contradictions, including older text the edits did not reach.
E. Readiness: can step 1 start now? If not, list only what blocks it. Do not invent findings to fill the template.
F. Open questions: confirm before which step each must be answered.

Rules
- Read only. Do not change the plan or any code, do not commit, push, open PRs, deploy or touch data. The one file
  you create is your feedback file.
- No personal names or emails.
- Ground every finding in the code (file:line) or a doc. Say plainly when something is opinion.

Deliverable 1: the feedback file at <abs path>/review-<N>.md, structure:
  # Review of <plan>, revision <N>
  ## Verdict  (one paragraph; end with yes/no: can step 1 start now?)
  ## Status of the previous review's findings  (table: # | severity | status | comment with file:line)
  ## Status of the previous review's contradictions  (table)
  ## New findings  (numbered, most severe first, or "none": severity, plan section, problem, evidence file:line,
     required change)
  ## Contradictions inside the plan  (table or "none")
  ## Message corrections  (table or "none")
  ## Assumptions to confirm with the owner  (with the step each must be answered before)
  ## Things this revision gets right

Deliverable 2: the chat answer: the file's absolute path; the verdict paragraph; counts of Fixed / Partly / Not fixed;
number of new findings per severity.
```

## Plan skeleton that worked

Summary · What exists today (read from the code, with file:line) · Vocabulary · Matrix (case × variant: OK / Warning /
Blocked) · Message catalogue · Per-variant rules · Design (contract, state, algorithm, commands, audit, UI, data,
concurrency) · Tests · Docs and ADR · Risks and open questions (recommended answer assumed until the owner decides) ·
Phased rollout (steps, dependencies, sizes, which can run in parallel) · One "findings → where addressed" section per
review.
