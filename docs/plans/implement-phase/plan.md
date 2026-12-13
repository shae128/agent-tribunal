# Implement phase: build an approved plan step by step, with an independent code review per step

## Summary

Add `tribunal implement <topic>`. It takes an approved, committed plan, finds its numbered rollout steps, and
for each step: a **developer** agent writes the code in a dedicated git worktree on its own branch
`tribunal/<topic>`; tribunal runs the project's tests and commits; the **reviewer** (a different agent,
read-only) reviews that step's diff against the plan. Findings go back to the developer, who fixes or rejects
them with evidence; disputes and the round cap go to the **arbiter**, with the same state machine as the plan
loop. Owner questions marked "before step N" pause the run before step N. Every agent is told to follow the
project's own rule files. Tribunal never pushes, merges or opens a PR: the user gets a branch whose history
holds the code and the full review record, to inspect, merge and push themselves.

The first version is sequential, one branch per topic, no PRs. `tribunal run`, `status`, `answer`, `doctor`,
their output and the plan files keep working unchanged.

## What exists today

- The plan loop is a state machine over `tribunal.json` (`src/loop.js:89` `run`): plan, review, revise,
  arbitrate (after revise, before the next review, `src/loop.js:366-375`), amend (upheld findings), cap and
  confirm (`src/loop.js:486`), finalize. It ends at `next: 'done'`. On Ctrl-C or SIGKILL the `catch` that
  marks `failed` does not run (`src/loop.js:128`, `:141-145`); status stays `running`.
- `tribunal.json` and `.runs/` are ignored by the topic folder's own `.gitignore` (`src/loop.js:60`), so state
  and raw logs are never committed, never touched by `git reset --hard` / `git clean -fd`, and not copied into
  agy snapshots (`src/git.js:65`).
- Every agent call goes through `callRole` with `access: 'read'` hard-coded (`src/loop.js:196`); adapters with
  `needsSnapshot` (agy, `src/adapters/agy.js:11`) run in a throwaway worktree deleted afterwards
  (`src/loop.js:184-204`).
- Adapters have an unused write mode: claude `--permission-mode acceptEdits` (`src/adapters/claude.js:13`),
  codex `--sandbox workspace-write` (`src/adapters/codex.js:13`), agy `--mode accept-edits`
  (`src/adapters/agy.js:28`). Tool allow-list flags are refused in `extraArgs` because a repo's
  `.tribunal.json` is not trusted with permissions (`src/config.js:110-116`).
- Tribunal makes all commits itself (`src/loop.js:161`); `commitPath` returns the sha after committing
  (`src/git.js:30-36`) and resolves symlinks (`src/git.js:28`).
- `self` as planner pauses with exit 4 and checks freshness with a hash (`src/loop.js:310-347`).
- Validators hard-code plan ids and headings (`src/validate.js:118`, `:137`, `:143`, `:163`); decisions cover
  every finding of the previous review (`src/loop.js:269`, `:287`). `validatePlan` finds the rollout section
  by "Rollout" (`src/validate.js:58`); `sections()` skips fenced code (`src/validate.js:23`).
- Roles are `ROLES = ['planner','reviewer','arbiter']` (`src/config.js:5`), but `run` copies every key of
  `cfg.roles` into `state.roles` (`src/loop.js:112`). `--max-rounds` maps to `cfg.maxRounds` (`src/cli.js:64`)
  and `loadConfig` pins from `tribunal.json` before dispatch (`src/cli.js:189-195`). `agentUsageLines`
  expects string roles and three role names (`src/loop.js:543-558`).
- `runProcess` spawns without a shell and kills only the direct child (`src/proc.js:16`, `:32`).
- `answerQuestion` writes the root checkout's `questions.md`, commits the whole topic folder and swallows
  commit errors (`src/loop.js:527-540`); `describe` / `listTopics` read the root's `questions.md`
  (`src/loop.js:572`, `:605`).
- Project rule files: each CLI loads only its own when run headless in a repo (checked by hand with a codeword
  in each file): claude loads `CLAUDE.md`, codex loads `AGENTS.md`, agy loads `AGENTS.md` and `GEMINI.md`.
  The reviewer template already tells reviewers to read CLAUDE.md, AGENTS.md, CONTRIBUTING and docs/adr
  (`templates/reviewer.md`).
- `docs/design.md:18` reserves a "developer" role for v2.

## Vocabulary

- **step**: one top-level numbered item of the plan's rollout section.
- **turn**: one developer call of a given kind: `develop` (round 1), `revise` (later rounds), `amend` (after the
  arbiter upholds findings), `finalize` (arbiter's conditional go).
- **step round**: develop/revise turn → tests → commits → review.
- **implementation worktree**: the git worktree holding branch `tribunal/<topic>`; never the user's checkout.
- **impl folder**: `docs/plans/<topic>/impl/` on the branch: committed records (reports, reviews, test output,
  decisions). **impl state**: `docs/plans/<topic>/.runs/implement.json` in the worktree: gitignored runtime
  state.

## Design

### Command, roles and settings

```
tribunal implement <topic> [--developer <agent|self>] [--reviewer <agent>] [--arbiter <agent>]
    [--developer-model M] [--reviewer-model M] [--arbiter-model M]
    [--test "<command>"] [--no-tests] [--setup "<command>"] [--allow-failing-baseline]
    [--max-rounds N] [--through <step>] [--timeout <minutes>]
```

- `ROLES` stays `planner, reviewer, arbiter`. The developer is **not** put in `cfg.roles`: `loadConfig` reads an
  optional top-level `"developer"` key in user/repo config (`{ agent, model, extraArgs }`, layered with the same
  agent-switch reset of `model` / `extraArgs` as the roles, validated only when present, agents `claude |
  codex | agy | self`) into `cfg.developer`. `src/loop.js:112` is changed to copy only `ROLES` keys, so `run`
  and `status` output cannot change. Resolution: `--developer`, else `cfg.developer`, else the topic's
  planner agent from the root `tribunal.json` (`self` stays `self`, Q2).
- Reviewer and arbiter resolve as today (flags, config, pinned plan roles). Same agent as developer → warning.
- `implement` settings: `implement.testCommand` (default `npm test` when `package.json` has a `test` script,
  else none), `implement.setupCommand` (default none), `implement.maxRounds` (default 2),
  `implement.worktreeDir` (parent folder; **user config only**, ignored with a warning in `.tribunal.json`,
  because it is a machine path). Commands from `.tribunal.json` are used (the repo can already run any code
  through its `test` script), but on the first run tribunal prints every command it will run and where it
  came from (Q5).
- `src/cli.js`: `implement` gets its own config branch before the `tribunal.json` pinning: flags map to
  implement settings (`--max-rounds` → `implement.maxRounds`), pinned values come from the impl state, not
  `tribunal.json`. All flags above go in `VALUE_FLAGS` / boolean flags and `COMMAND_FLAGS.implement`.
- On the first run the resolved roles (agent, model, extraArgs), `timeoutMinutes` and implement settings are
  pinned in the impl state; later runs reuse them unless a flag overrides.
- `--through N` stops after step N is approved; running again continues.
- Exit codes: 0 done (or through N), 1 usage/precondition, 2 failed, 3 owner question blocks the next step,
  4 your turn (developer = self), 5 no-go on a step.

### Preconditions (before anything is created)

- Git repo; root `tribunal.json` status `approved` or `approved-by-arbiter`; at least one rollout step.
- The topic folder's tracked files are committed (`git status --porcelain -- <topicDir>` empty; ignored
  `tribunal.json` / `.runs/` do not count), and the rest of the checkout is clean. Otherwise exit 1 ("commit
  the plan folder first").

### Where the code changes happen

- Worktree path `<parent>/<repo-name>-<topic>`; `<parent>` is `implement.worktreeDir` or
  `<repo-parent>/<repo-name>.tribunal` (Q1). Must be outside the repo, not exist on first run, and pass
  `assertSafePath` with no symlinks below `<parent>`.
- First run: `git worktree add -b tribunal/<topic> <path> HEAD`. A pre-existing `tribunal/<topic>` branch with
  no impl state → exit 1.
- Later runs find it via `git worktree list --porcelain` (branch `refs/heads/tribunal/<topic>`), refuse it if
  `real(worktree) === real(root)`, and read the impl state there. `implement` never writes the root checkout's topic folder, except setup/baseline failure
  logs under the root's ignored `.runs/` (below).
- Developer turns run through a new `callDeveloper` in `src/implement.js` with `cwd` = worktree and
  `access: 'write'`. `callRole` stays read-only; its snapshot rule is limited to `access === 'read'`. Reviewer
  and arbiter use `callRole` with root = worktree (agy: snapshot of the worktree's `HEAD`).

### Project rules

- The developer, reviewer and arbiter prompts tell the agent to read and follow the project's rule files
  before working: `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `CONTRIBUTING*`, `docs/adr/`, and any nested rule
  files in the folders it touches, because each CLI loads only its own file (see What exists today). The
  worktree holds every tracked file of the repo, so these files are present. A rule conflict with the plan is
  reported under "Deviations from the plan" (developer) or as a finding (reviewer), not silently resolved.
- The CLIs also load the user's own global instructions (e.g. `~/.claude/CLAUDE.md`), as they do today.

### Commit model and the expected HEAD

- Records committed on the branch, each commit carrying a trailer `Tribunal: step=N round=R kind=<k>`:
  1. **code** (`step N round R <turn> (<agent>)`): `git add -A -- . ':(exclude)<rel>'` where `<rel>` is the
     repo-relative real path of the topic folder (`relative(real(worktree), real(topicDir))`, both sides
     resolved so `/tmp` → `/private/tmp` style links cannot break it).
  2. **records** (`step N round R report and tests`): the turn's report and test output under `impl/`.
  3. **review** (`step N review R (<agent>)`): `impl/step-N-review-R.md`.
  4. **decisions / rulings / owner answers** when they occur.
- The impl state is gitignored, so it can hold `expectedHead`, absolute paths, history and usage without ever
  being merged. After every tribunal commit, tribunal writes the new sha to `expectedHead` at once.
- Check before every developer turn, every commit and every `tribunal answer`: branch is `tribunal/<topic>`
  and `HEAD == expectedHead`. **Commit-then-crash recovery**: if `HEAD != expectedHead` but `HEAD`'s parent
  is `expectedHead` and `HEAD` carries the `Tribunal:` trailer for the step/round/kind the state expects next,
  tribunal adopts `HEAD` (a crash between commit and state write). Anything else → exit 2 with the two shas;
  tribunal does not repair it.
- Topic folder protection: after a headless turn, any change under `<topicDir>` (tracked or untracked, `impl/`
  included) fails the turn (exit 2 after the retry). A `self` turn may only create its own report file.
- The reviewer's diff is `git diff <stepBase> <latest code commit> -- . ':(exclude)<rel>'`, saved under
  `.runs/`.

### Setup and baseline

- Commands run through a new `runShell(command, { cwd, timeoutMs, env })` in `src/proc.js`: `shell: true`,
  `detached: true`, process-group kill on timeout.
- First run, after creating the worktree: `setupCommand` (if any), then the test command once as baseline.
  Logs go to the worktree's `.runs/`.
- If setup fails, or the baseline fails without `--allow-failing-baseline`: tribunal copies the logs to the
  root checkout's `<topicDir>/.runs/` (ignored), removes the worktree it just created
  (`git worktree remove --force`) and deletes the branch it just created (`git branch -D tribunal/<topic>`),
  then exits 1 with the log path and the hints (`--setup "npm ci"`, fix the tests and commit, or
  `--allow-failing-baseline`). Every hint then works from a clean slate. Only resources created in this run
  are removed.
- With `--allow-failing-baseline`, test results are shown to reviewers but never gate, and every step summary
  says "tests not gating (baseline failed)" (Q3). The baseline is suite-level pass/fail in v1.
- With no test command, prompts say "no automated tests were run" and nothing gates on tests.

### Test gate

- When tests gate, a failing run adds `S<N>.<R>.0 [blocker] Tests fail` (command, exit code, log path) to the
  step's open items. Tribunal owns it: it is not in the reviewer's status table, cannot be rejected or
  disputed, and tribunal closes every `S<N>.*.0` when a later turn's tests pass. Reviewer finding ids must
  have `k >= 1` (validator).
- **No approval path skips the gate**: a review "go", an arbiter cap "go" (with or without Must change) and a
  finalize all require the latest tests to pass; a cap "go" with failing tests becomes no-go (exit 5).

### Step state machine

```
owner-gate → develop(R=1) → test → commit → review(R)
review: go, no open serious items, tests pass  → step done → next step
review: otherwise, R < maxRounds               → revise(R+1)
review: otherwise, R = maxRounds               → cap (arbiter)
revise(R+1) → test → commit → disputed serious findings? → arbitrate → upheld? → amend → test → commit
                                                                        → review(R+1)
cap: go, tests pass, no Must change → step done
cap: go with Must change            → finalize → test → commit → done if tests pass, else no-go
cap: go with failing tests, or no-go → stop, exit 5, branch kept
```

- **Owner gate**: before step N's first turn, open questions whose `Before:` matches `/\bstep\s*N\b/i` pause
  with exit 3. Unmatched `Before:` values are listed as a note, not blocking.
- **Turn markers**: before any developer turn, tribunal writes `turn: { kind, step, round, startHead }` to the
  impl state and clears it after the turn's commits. On any run that finds a `turn` set and no `awaiting`
  (a crash, Ctrl-C or SIGKILL of a headless turn, whatever `status` says), tribunal checks branch/`HEAD`,
  then `git reset --hard <startHead>` and `git clean -fd` (ignored files such as `node_modules` and `.runs/`
  survive), sets `expectedHead = startHead`, clears `turn` and redoes the turn. With `awaiting` set (a `self`
  turn), it never resets; `awaiting` and `turn` are cleared together only after the turn's last commit.
- **Developer prompt** (`templates/developer.md`, one template with a kind section): worktree root, brief,
  plan, the step's text, decisions so far, answered owner questions, project rule files (above), and per kind:
  the review findings (revise), the upheld findings (amend), the arbiter's Must change list (finalize). Rules:
  implement only this step; add the tests the plan names; do not touch the topic folder; do not commit, push,
  switch branches, or write outside the worktree.
- **Report** (the answer for headless, a file for `self`), checked by `validateDevReport`: `## Summary`,
  `## Files changed`, `## Tests`, `## Deviations from the plan`; for `revise` also
  `## Decisions on step N review R` covering every finding of review R (all severities; `.0` excluded) in the
  existing decisions format. `amend` and `finalize` need no decisions block.
- **Files are kind-qualified**: `impl/step-N-rR-<kind>-report.md`, `impl/step-N-rR-<kind>-tests.txt`,
  `.runs/self-step-N-rR-<kind>.prompt.md`. A `self` report must be a new file that did not exist when the
  turn started (checked by existence and hash in `awaiting`).
- **Retries** (`callDeveloper`, two attempts):
  - process failure or timeout: reset to `startHead` and clean, retry from scratch;
  - report structure errors only: edits kept, retry asks for "a corrected report only";
  - a change under the topic folder: reset to `startHead` and clean, retry with a note naming the forbidden
    paths; a second violation fails the turn (exit 2);
  - round-1 empty code diff without a reason in "Deviations": checked inside `callDeveloper` before the
    commit; retry prompt says "no code changes were made; implement the step".
- **Review** (`templates/code-reviewer.md`): step text, report, code diff, test log, earlier reviews of the
  step, project rule files. Same structure and severities as plan reviews, ids `S<N>.<R>.<k>`.
- **Arbiter** (`templates/code-arbiter-disputes.md`, `templates/code-arbiter-go.md`): step text, diff, report,
  test log, reviews; same answer formats, so `validateRulings` / `validateGoRuling` apply.
- **Validators** gain options with unchanged defaults: `validateReview(md, { round, openItems, newIdPattern,
  priorIdPattern })` (new findings must be `S<N>.<R>.<k≥1>`; the status table takes `S<N>.<any R>.<k≥1>`),
  `validateDecisions(md, { heading, findings, idPattern })`, `validateRulings(md, { disputed, idPattern })`.

### `tribunal answer` during implementation

If an implementation worktree exists for the topic: check branch/`expectedHead`, write the worktree's
`questions.md`, commit **only that file** on `tribunal/<topic>` (refuse `--no-commit`; a commit error is an
error, not swallowed), update `expectedHead`, print `Next: tribunal implement <topic>`. Otherwise unchanged.

### Impl state (`.runs/implement.json` in the worktree, gitignored)

```json
{
  "branch": "tribunal/<topic>", "worktree": "/abs/path", "base": "<sha>", "planHash": "…",
  "roles": { "developer": {"agent": "codex", "model": null, "extraArgs": []}, "reviewer": {…}, "arbiter": {…} },
  "settings": { "testCommand": "npm test", "setupCommand": null, "maxRounds": 2,
                "allowFailingBaseline": false, "timeoutMinutes": 20 },
  "baseline": { "ok": true, "log": ".runs/baseline-tests.txt" },
  "expectedHead": "<sha>", "turn": null, "awaiting": null,
  "steps": [{ "n": 1, "title": "…", "status": "pending|active|done|no-go", "round": 1, "base": "<sha>",
              "openItems": [], "disputed": [], "upheld": [], "reviews": {}, "tests": {} }],
  "current": 1, "next": "develop|revise|arbitrate|amend|review|cap|finalize|done",
  "status": "running|needs-owner|your-turn|done|no-go|failed", "history": []
}
```

### Status and end of run

- `tribunal status <topic>`: if an implementation worktree exists, an "implement" block (branch, worktree,
  step N of M, round, open findings, last test result) and the worktree's `questions.md` for owner questions.
  `agentUsageLines(s, roles)` takes the role list, accepts string or `{agent, model}` entries, pads to the
  longest role name.
- `tribunal status` (topic list): "implementing 2/5" or "implemented", using the worktree's questions.
- End of run: branch, worktree and the commands `git log <base>..tribunal/<topic>`,
  `git diff <base>...tribunal/<topic>`, `git merge tribunal/<topic>`, `git push` (theirs to run, Q4),
  `git worktree remove <path>`.

### What ends up in the repository and on GitHub

Everything except runtime state is committed on `tribunal/<topic>`: the code, and under `impl/` every report,
review, test log, decision and owner answer, one commit per event with the `Tribunal:` trailer. Nothing leaves
the machine until the user merges and pushes; then the branch history and `impl/` are on GitHub like any
other commit, so the review trail is part of the project's history. Raw prompts and agent output stay in the
ignored `.runs/`.

### Code layout

`src/implement.js` (new). `src/loop.js` exports the helpers it shares and changes only line 112 (filter by
`ROLES`) and `agentUsageLines`' signature; plan-loop behaviour is unchanged.

## Tests

Fake `runAgent`, fake shell runner, real temporary git repos:

- `parseRolloutSteps`: numbered items, `1)`, nested lists and fences ignored, heading variants.
- Preconditions → exit 1 (not approved, uncommitted topic folder, dirty checkout, no git, foreign branch,
  worktree dir inside the repo, `worktreeDir` from `.tribunal.json` ignored with a warning).
- Setup or baseline failure: logs in the root `.runs/`, worktree and branch removed, exit 1; re-run after the
  hint succeeds. `--allow-failing-baseline` continues without gating.
- Happy path, 2 steps: user's checkout, branch and topic folder untouched; commits per event with trailers;
  impl state never committed; diff excludes the topic folder; end hints printed.
- Revise with decisions; dispute → overturn / uphold → amend; cap go; cap go with Must change → finalize;
  cap go with failing tests → exit 5; cap no-go → exit 5.
- Test gate: `.0` blocker added, not in the reviewer table, closed by a passing run; reviewer `k = 0` refused.
- Owner gate: `step 2` blocks only step 2; `step 1` does not match `step 10`; `tribunal answer` during
  implementation commits only `questions.md` on the branch and updates `expectedHead`.
- Safety: developer edits plan or `impl/` → exit 2; developer commits / switches branch → exit 2.
- Recovery: commit written but state not updated → adopted via trailer; Ctrl-C mid headless turn (status
  `running`, `turn` set) → reset and redo; `self` awaiting → never reset; `amend` / `finalize` with `self`
  use new report files.
- Retries: timeout → reset; report-only error → edits kept; empty round-1 diff → code retry prompt.
- Prompts mention the project rule files; pinned settings reused on resume; `--through 1` then continue.
- `runShell`: shell string; timeout kills a grandchild.
- Plan loop unchanged: existing tests green; `run` with `developer` in config does not write it to
  `tribunal.json`; `status` output unchanged without an implementation.

## Docs

- `docs/design.md`: developer role, state machine, commit model, recovery, safety rules, what goes to GitHub.
- `docs/cli-notes.md`: write mode per CLI headless (claude edits but runs no shell; codex workspace sandbox,
  no network by default; agy writes and runs shell), and which rule file each CLI loads.
- `README.md`: "Implement the plan" section (inspect, merge, push, remove worktree); roadmap item ticked.
- `skill/SKILL.md` (+ `npm run sync-plugins`): after approval offer `tribunal implement`, propose a developer
  and a different reviewer, exit codes 3/4/5 in this phase, never merge or push without asking.
- `CHANGELOG.md`, version bump.

## Risks and open questions

- The developer agent can run commands outside the worktree (agy always; codex and claude within their own
  sandbox / permission mode): the same trust the user gives those CLIs directly; documented plainly.
- `--setup "npm ci"` costs time and network once per implementation (opinion: acceptable, explicit).
- A step too big for one call times out; docs advise small steps; `--timeout` raises the limit.
- Suite-level baseline cannot tell old from new failures; v1 refuses a failing baseline by default.
- Left for later: parallel steps, opening a PR, per-test diffing, re-planning mid-flight, a developer tool
  allow-list.

## Phased rollout

1. Foundations (M): `cfg.developer` and `implement` settings with the trust rules; `src/loop.js:112` filter;
   `parseRolloutSteps`; validator options; `runShell`; `src/implement.js` preconditions, worktree path rules
   and creation, impl state and pinning; `implement` command, flags, config branch and help. Tests.
2. Develop, test and commit (M), after 1: `callDeveloper` (branch/HEAD checks, turn markers, retries, topic
   folder protection), developer template with project rules, report validation, `self` turns, setup and
   baseline with cleanup, the commit model with trailers and recovery, `tribunal answer` routing. Tests.
3. Code review loop (M), after 2: code-reviewer and code-arbiter templates, revise / arbitrate / amend / cap /
   finalize per step, the test gate, owner gate, `--through`. Tests.
4. Status, docs and skill (S), after 3 (docs can be drafted alongside 3): status block, topic list,
   `agentUsageLines`, design.md, cli-notes.md, README, SKILL.md + plugin sync, CHANGELOG.
