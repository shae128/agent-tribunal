---
name: tribunal
description: Plan a feature or change with an independent second opinion. You write the implementation plan, a different coding agent (Claude Code, Codex or Antigravity CLI) reviews it against the code, and the plan is revised until approved, with an arbiter for disputes. Use when the user says "tribunal", "plan X with tribunal", "have codex/claude/antigravity review my plan", "cross-review this plan", "get a second opinion on the plan", "have another AI check this before we build it", or wants a carefully reviewed plan before a risky change.
---

# tribunal: cross-agent plan review

`tribunal` (npm package `agent-tribunal`) runs a planner, a reviewer and an arbiter, each as a separate headless
CLI (`claude`, `codex` or `agy`). The files in `docs/plans/<topic>/` are the contract: `brief.md`, `plan.md`,
`review-N.md`, `decisions.md`, `questions.md`. Git commits record each step. No code is changed.

Check it is installed: `tribunal doctor`. It lists which agent CLIs exist. The plugin brings only this skill,
not the command: if `tribunal` is not found, ask the user to install it with `npm install -g agent-tribunal`
(or use `npx -y agent-tribunal <command>` in its place). Do not install it without asking.

## 1. Agree the setup with the user

Use the configured role and model defaults without asking the user to select agents on every run. Ask about
agent/model configuration only when it is missing or invalid. If the user names a role or model, override it
for this run and leave unspecified roles at their configured defaults. Ask about the topic or missing feature
requirements only when needed. Do not ask for confirmation of defaults. Use these role rules:
- the topic: a short folder name you derive from the request, e.g. `billing-retries`;
- who plans: use the configured planner; when it is `self`, you are the planner and retain this conversation;
- who reviews: an agent that `tribunal doctor` found and that is **not you** (if you are Claude Code, suggest
  `agy` or `codex`; if you are Codex, suggest `claude` or `agy`; if you are Antigravity, suggest `claude` or
  `codex`). Independence is the point;
- who arbitrates: another available agent, ideally the third one;
- max review rounds: use configured default (4); use 2 or 3 for a small change when the user asks or config sets it.

Before starting, report the selected CLI and model for each role. A configured model is a requested model, not
proof of the model the CLI actually used. If no model is configured or the CLI does not report its effective
model, label it "CLI default; actual model not reported". Never claim a model or cost that the CLI did not
confirm. Do not select a high-cost model unless the user or configuration requests it.

Tell the user up front that each review is a full agent session and the whole run usually takes 10 to 30
minutes.

## 2. Write the brief

`tribunal init <topic> --brief-text "<one line>"` creates the folder. Then write `docs/plans/<topic>/brief.md`:
what the plan is for, constraints, decisions already made, and the key files and folders to read. Do not
plan in the brief.

## 3. Run the loop

```
tribunal run <topic>
```

A review or arbiter call can take many minutes and each call consumes that agent's quota. Run the command in the background (or with a long timeout)
and wait for it to exit; do not kill it early. Then act on the exit code:

| Exit | Meaning | What you do |
|---|---|---|
| 4 | your turn as planner | Read the prompt file it prints (under `.runs/`) and do exactly what it says: write `plan.md`, append the decisions block, update `questions.md`. Verify every review finding against the code before accepting or rejecting it. Do not commit. Run `tribunal run <topic>` again. If it prints structure errors, fix those files and run again. |
| 3 | an owner question blocks the plan | Ask the user each open question from `questions.md` (show the recommended answer). Record each answer with `tribunal answer <topic> Q<n> "<answer>"`, then run again. Never answer an owner question yourself. |
| 0 | approved (by the reviewer, or by the arbiter at the round cap) | Report as described below. |
| 5 | arbiter said no-go at the round cap | Report the arbiter's "Must change" list from `decisions.md` and ask the user how to proceed. |
| 2 | a role failed twice (bad output, CLI error, timeout) | Show the error and the `.runs/` folder. `tribunal run <topic>` resumes at the failed step. |

`tribunal status <topic>` shows the round, counts, open findings and questions at any time.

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
5. **Agent usage**: list the CLI and model/source for each role, plus any cost or usage metadata the CLI
   reported. State explicitly when a model is an unconfirmed CLI default; do not estimate subscription costs.
6. **Next step**: offer to start implementing step 1 of the plan. Do not start without the user's yes.

## Rules

- Reviewer and arbiter are read-only; only the planner changes the plan, and nobody changes code in this loop.
- The planner must not accept findings blindly: check each against the code; reject with file:line evidence.
- Owner questions (business decisions) go to the user, never answered by an agent.
- Do not push or open PRs as part of this loop unless the user asks.
