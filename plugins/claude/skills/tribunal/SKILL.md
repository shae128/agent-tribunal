---
name: tribunal
description: Plan a feature or change with an independent second opinion. You write the implementation plan, a different coding agent (Claude Code, Codex or Antigravity CLI) reviews it against the code, and the plan is revised until approved, with an arbiter for disputes. Use when the user says "tribunal", "plan X with tribunal", "have codex/claude/antigravity review my plan", "cross-review this plan", "get a second opinion on the plan", "have another AI check this before we build it", or wants a carefully reviewed plan before a risky change.
---

# tribunal: cross-agent plan review

`tribunal` (npm package `agent-tribunal`) runs a planner, a reviewer and an arbiter, each as a separate headless
CLI (`claude`, `codex` or `agy`). The files in `docs/plans/<topic>/` are the contract: `brief.md`, `plan.md`,
`review-N.md`, `decisions.md`, `questions.md`. Git commits record each step (only that folder, never pushed). No
code is changed: tribunal plans, it does not implement.

Check it is installed: `tribunal doctor`. It lists which agent CLIs exist. The plugin brings only this skill,
not the command: if `tribunal` is not found, ask the user to install it with `npm install -g agent-tribunal`
(or use `npx -y agent-tribunal <command>` in its place). Do not install it without asking.

## 1. Agree the setup with the user

Use what the user already said. If they named the roles (or said "use my defaults"), do not ask: state the
setup in one line and go. Otherwise ask only for what is missing, in one short question (in your own question
UI if you have one), with defaults the user can just confirm:
- the topic: a short folder name you derive from the request, e.g. `billing-retries`. If
  `docs/plans/<topic>/` already exists, run `tribunal status <topic>` and offer to resume it instead;
- who plans: **you** (`self`, recommended: you already know the project and this conversation);
- who reviews: an agent that `tribunal doctor` found and that is **not you** (if you are Claude Code, suggest
  `agy` or `codex`; if you are Codex, suggest `claude` or `agy`; if you are Antigravity, suggest `claude` or
  `codex`). Independence is the point. In a folder that is not a git repo, do not pick `agy` for any role:
  tribunal refuses it there, because it cannot isolate agy's shell;
- who arbitrates: another available agent, ideally the third one;
- max review rounds (default 4; 2 or 3 for small changes);
- a model per role only if the user asks for one (`--reviewer-model <id>` and so on). Otherwise each CLI uses its
  own default model.

Tell the user up front that each review is a full agent session that uses that agent's own quota, and the whole
run usually takes 10 to 30 minutes. The plan folder is committed on the current branch; if the user does not
want commits there, add `--no-commit`.

## 2. Write the brief

`tribunal init <topic> --brief-text "<one line>"` creates the folder. Then write `docs/plans/<topic>/brief.md`:
what the plan is for, constraints, decisions already made, and the key files and folders to read. Do not
plan in the brief.

## 3. Run the loop

```
tribunal run <topic> --planner self --reviewer agy --arbiter codex
```

On the first run, pass the three roles you agreed (and `--max-rounds`, `--<role>-model` if set). Only if the
user asked for their configured defaults, run `tribunal run <topic>` without role flags. Later runs of the same
topic reuse the first run's roles and settings. A review or arbiter call can take many minutes. Run the command in the
background (or with a long timeout) and wait for it to exit; do not kill it early. Then act on the exit code:

| Exit | Meaning | What you do |
|---|---|---|
| 4 | your turn as planner | Read the prompt file it prints (under `.runs/`) and do exactly what it says: write `plan.md`, append the decisions block, update `questions.md`. Verify every review finding against the code before accepting or rejecting it. Do not commit. Run `tribunal run <topic>` again. If it prints structure errors, fix those files and run again. |
| 3 | an owner question blocks the plan | Ask the user each open question from `questions.md` (show the recommended answer). Record each answer with `tribunal answer <topic> Q<n> "<answer>"`, then run again. Never answer an owner question yourself. |
| 0 | approved (by the reviewer, or by the arbiter at the round cap) | Report as described below. |
| 5 | arbiter said no-go at the round cap | Report the arbiter's "Must change" list from `decisions.md` and ask the user how to proceed. |
| 2 | a role failed twice (bad output, CLI error, timeout) | Show the error and the `.runs/` folder. `tribunal run <topic>` resumes at the failed step. |

`tribunal status <topic>` shows the round, counts, open findings and questions at any time; `tribunal status`
alone lists every topic in the repo. `tribunal <command> --help` explains any command and its options.

While you wait, give the user a one-line update after each step (for example "Review 1 from agy: 2 major
findings; revising"), not a stream of logs.

## 4. Report the result

Write for someone who may not read code. Keep it short:
1. **Outcome**: approved after N reviews (or the arbiter's ruling), and the path to `plan.md`.
2. **What the plan does**: two or three sentences in plain words.
3. **What the reviews caught**: the two or three most important findings and how the plan changed, one line
   each.
4. **Decisions for you**: each open owner question from `questions.md` with its recommended answer, so the
   user can reply "agree" or give their own answer (record it with `tribunal answer`).
5. **Agents used**: one line from the `agent:` and `cost:` lines of `tribunal status`: each role's agent and
   model. Say "not reported" where the CLI did not report its model; never guess a model, and never turn
   subscription use into a dollar figure.
6. **Next step**: offer to start implementing step 1 of the plan. Do not start without the user's yes.

## Rules

- Reviewer and arbiter are read-only; only the planner changes the plan, and nobody changes code in this loop.
- The planner must not accept findings blindly: check each against the code; reject with file:line evidence.
- Owner questions (business decisions) go to the user, never answered by an agent.
- Do not push or open PRs as part of this loop unless the user asks.
- If `tribunal` exits 1 with "Bad configuration", show the message: it names the setting to fix (for example an
  `extraArgs` flag that would change an agent's permissions, which tribunal refuses).
