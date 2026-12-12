---
name: tribunal
description: Run a plan → review → revise loop across different coding agents (Claude Code, Codex, Antigravity CLI). Use when the user wants an implementation plan written and then independently reviewed by another agent, revised until approved, with an arbiter for disputes — "tribunal", "have codex review my plan", "cross-review this plan", "plan with an independent reviewer".
---

# tribunal: cross-agent plan review

`tribunal` (npm package `agent-tribunal`) runs a planner, a reviewer and an arbiter, each as a separate headless
CLI (`claude`, `codex` or `agy`). The files in `docs/plans/<topic>/` are the contract: `brief.md`, `plan.md`,
`review-N.md`, `decisions.md`, `questions.md`. Git commits record each step.

Check it is installed: `tribunal doctor`. It lists which agent CLIs exist. The plugin brings only this skill,
not the command: if `tribunal` is not found, ask the user to install it with `npm install -g agent-tribunal`
(or use `npx -y agent-tribunal <command>` in its place). Do not install it without asking.

## 1. Agree the setup with the user

Ask (in your own question UI if you have one), unless the user already said:
- the topic: a short folder name, e.g. `billing-retries`;
- who plans: **you** (`self`, recommended when the user is talking to you) or a headless agent;
- who reviews and who arbitrates: `claude`, `codex` or `agy`. Defaults: reviewer `agy`, arbiter `codex`.
  The reviewer should be a different agent from the planner: independence is the point.
- max review rounds (default 4).

## 2. Write the brief

`tribunal init <topic> --brief-text "<one line>"` creates the folder. Then write `docs/plans/<topic>/brief.md`:
what the plan is for, constraints, decisions already made, and the key files and folders to read. Do not
plan in the brief.

## 3. Run the loop

```
tribunal run <topic> --planner self --reviewer agy --arbiter codex
```

A review or arbiter call can take many minutes. Run the command in the background (or with a long timeout)
and wait for it to exit; do not kill it early. Then act on the exit code:

| Exit | Meaning | What you do |
|---|---|---|
| 4 | your turn as planner | Read the prompt file it prints (under `.runs/`) and do exactly what it says: write `plan.md`, append the decisions block, update `questions.md`. Verify every review finding against the code before accepting or rejecting it. Do not commit. Run `tribunal run <topic>` again. If it prints structure errors, fix those files and run again. |
| 3 | an owner question blocks the plan | Ask the user each open question from `questions.md` (show the recommended answer). Record each answer with `tribunal answer <topic> Q<n> "<answer>"`, then run again. Never answer an owner question yourself. |
| 0 | approved (by the reviewer, or by the arbiter at the round cap) | Report: rounds, findings per round, open owner questions, path to `plan.md`. |
| 5 | arbiter said no-go at the round cap | Report the arbiter's "Must change" list from `decisions.md` and ask the user how to proceed. |
| 2 | a role failed twice (bad output, CLI error, timeout) | Show the error and the `.runs/` folder. `tribunal run <topic>` resumes at the failed step. |

`tribunal status <topic>` shows the round, counts, open findings and questions at any time.

## Rules

- Reviewer and arbiter are read-only; only the planner changes the plan, and nobody changes code in this loop.
- The planner must not accept findings blindly: check each against the code; reject with file:line evidence.
- Owner questions (business decisions) go to the user, never answered by an agent.
- Do not push or open PRs as part of this loop unless the user asks.
