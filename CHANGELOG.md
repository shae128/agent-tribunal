# Changelog

## Unreleased

- Add per-role model flags and record configured/reported model and provider usage metadata per agent call.
- Keep the configured role defaults when invoking the skill; ask about roles only when configuration is invalid
  or the user explicitly requests a choice.
- Clarify that CLI defaults may not expose the effective model and that subscription quota is not a dollar cost.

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
