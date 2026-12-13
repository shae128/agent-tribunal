# Brief: an implement phase for tribunal

## Goal

Today tribunal stops when a plan is approved (`docs/design.md` lists a "developer" role as out of scope for v1;
README roadmap: "A developer role that implements the approved plan step by step, with a review per step").
Add that phase: after a plan is approved, one agent (the developer) builds it step by step, and a different
agent reviews the code of each step against the plan, with the same revise loop and arbiter that plans get.

The user wants to pick the developer like any other role (`claude`, `codex`, `agy` or `self`), so that, for
example, Claude can orchestrate, Codex can implement and Antigravity can review the code.

## Constraints and decisions already made

- Zero runtime dependencies, Node 20+, ESM, `node:test` (as today).
- Same CLIs and adapters as today (`src/adapters/*`). The developer is the first role that needs write access
  to the repository; adapters already take `access: 'read' | 'write'` but only `'read'` is used today
  (`src/loop.js` callRole).
- Reviews stay read-only and independent: a code reviewer never edits code. agy still runs read-only roles in a
  snapshot worktree (`src/git.js` createSnapshot).
- Git is required for this phase (code changes must be reviewable as diffs and revertible).
- Safety first: never push, never open PRs, never touch the user's main branch directly, never run on a dirty
  working tree. The user merges the result themselves.
- Owner questions keep their rule: an agent never answers them. A question marked "before step N" must be
  answered before step N is implemented.
- `self` as developer works like `self` as planner today: tribunal pauses with exit 4 and a prompt file, the
  calling agent does the work, then runs the command again.
- Keep it small. A first version that is useful and safe beats a complete one. Say what is left for later.
- Existing commands, files and exit codes keep working unchanged.

## Questions the plan must answer

- Command shape (a new `tribunal implement <topic>` or more steps in `run`), and the role names and flags.
- Where the code changes happen (branch, worktree, the user's checkout) and how they are committed.
- What one "step" is, how the plan's rollout steps are found, and what the reviewer gets (diff, plan step,
  test output).
- How tests are run and what a failing test means for the loop.
- State: where implementation progress lives and how a stopped run resumes.
- How the round cap and arbiter work per step.

## Key files

- `src/loop.js` (state machine, callRole, review and arbiter steps, self planner)
- `src/validate.js` (structure checks of agent answers), `src/prompts.js`, `templates/*.md`
- `src/adapters/*.js` (how each CLI is called, read vs write access)
- `src/git.js`, `src/paths.js`, `src/config.js`, `src/cli.js`, `src/help.js`
- `docs/design.md`, `docs/cli-notes.md`, `README.md`, `skill/SKILL.md`
- `test/*.test.js`
