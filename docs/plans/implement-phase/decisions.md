# Decisions

Planner verdicts on each review finding, and arbiter rulings. Append-only.

## Decisions on review 1

### F1.1 accepted
Evidence: dirtyOutside excludes the topic folder (src/git.js:45-50); answerQuestion writes and commits in the root checkout (src/loop.js:527-539) and the CLI prints "tribunal run" (src/cli.js:206). The topic's .gitignore excludes tribunal.json and .runs (src/loop.js:60).
Addressed in: Preconditions (topic folder must be committed; tribunal.json read from the root and pinned) and new section "tribunal answer during implementation" (answers commit on tribunal/<topic>, CLI prints "tribunal implement").

### F1.2 accepted
Evidence: callRole snapshots any needsSnapshot adapter and deletes the snapshot in finally (src/loop.js:184-202); agy.needsSnapshot is true (src/adapters/agy.js:11).
Addressed in: Where the code changes happen (separate callDeveloper; callRole stays read-only) and Step state machine (retry rules, no reset while awaiting a self developer, branch/HEAD check before any reset, crash resume).

### F1.3 accepted
Evidence: plan r1 committed once after develop/test while records were written later; git add -A would stage plan files.
Addressed in: new "Commit model" section (code / records / review / decisions commits, expected HEAD after each, topic folder excluded from code commits and from the reviewer diff, exit 2 if the developer edits the plan files).

### F1.4 accepted
Evidence: arbitrate runs after revise, before the next review (src/loop.js:366-375); amend and conditional go exist (src/loop.js:456-523); ids and the decisions heading are hard-coded (src/validate.js:118, 137, 143, 163); decisions cover all findings (src/loop.js:269, 287).
Addressed in: Step state machine (mirrors the plan loop incl. amend, cap, finalize), validator options with an id pattern and heading, new code-arbiter templates, decisions for all severities, self report contains the decisions block.

### F1.5 accepted
Evidence: run writes all roles into state.roles (src/loop.js:112); settingsOf pins maxRounds (src/config.js:159); --max-rounds maps to cfg.maxRounds (src/cli.js:64).
Addressed in: Command, roles and settings (ROLES unchanged, developer resolved only by implement, implement.maxRounds, roles and settings pinned in impl/state.json).

### F1.6 accepted
Evidence: runProcess spawns without a shell and kills only the child (src/proc.js:16, 32); a fresh worktree has no ignored dependencies.
Addressed in: Tests section of Design (runShell with process-group kill, setupCommand, baseline must pass unless --allow-failing-baseline, deterministic S<N>.<R>.0 blocker that cannot be rejected).

### F1.7 accepted
Evidence: --allowedTools and --allowed-tools are in PROTECTED_FLAGS (src/config.js:115).
Addressed in: Risks (suggestion removed; allow-list left for later) and Docs (cli-notes says claude cannot run shell in this mode).

### F1.8 accepted
Evidence: plansDir has validation (src/config.js:96-98) but worktreeDir had none; assertSafePath exists (src/paths.js).
Addressed in: Where the code changes happen (worktreeDir is a parent folder; path is <parent>/<repo>-<topic>, outside the repo, checked with assertSafePath).

### F1.9 accepted
Evidence: validatePlan uses findSection(md, 'Rollout') (src/validate.js:58); sections() skips fences (src/validate.js:23); VALUE_FLAGS (src/cli.js:14); agentUsageLines hard-codes three roles (src/loop.js:545).
Addressed in: Steps (parseRolloutSteps), Owner gate (word-boundary match, note for unmatched Before), Command (full flag list, VALUE_FLAGS, maxArgs), Status and end of run (agentUsageLines roles parameter, git worktree remove).

## Arbiter ruling at the round cap, after review 2 (codex)

Decision: no-go

The remaining blocker is valid: committing `impl/state.json` while requiring its `expectedHead` to equal the resulting commit creates a circular dependency. The existing commit helper returns the SHA only after committing (`src/git.js:30–36`), and the current ignored-state convention avoids this problem (`src/loop.js:60`). Owner answers also need explicit coordination: today they commit the whole topic folder and suppress commit errors (`src/loop.js:527–538`). The major recovery and approval gaps remain: interrupted processes need not enter the failure handler (`src/loop.js:128–145`), and the existing cap handler approves unconditional arbiter go without a test gate (`src/loop.js:502–511`). Open owner questions are not the reason for this ruling.

## Must change

1. Before implementation starts, move runtime state into gitignored storage. Define recovery across interruptions between a commit and state persistence; update `expectedHead` after every tribunal commit, including owner answers. Owner answers must commit only the intended file and propagate errors.
2. Define setup/baseline failure recovery: preserve readable logs and either safely remove newly created resources or provide a resumable initialization state with working retry instructions.
3. Enforce passing gating tests on every approval path, including unconditional cap go. Tribunal must own synthetic test-blocker closure; reviewers cannot override it.
4. Persist interrupted write-turn markers for develop, revise, amend and finalize. Recover unfinished headless turns without resetting pending `self` work; give amend/finalize distinct reports and freshness checks.
5. During implementation, close the integration gaps: filter plan roles explicitly, separate implementation config pinning, adapt status to implementation roles/questions, protect prior records from developer edits, and specify repository-config command/path trust rules.

## Decisions on review 2

### F2.1 accepted
Evidence: commitPath returns the sha only after the commit (src/git.js:30-36), so a committed file cannot hold it; tribunal.json and .runs are ignored by the topic .gitignore (src/loop.js:60); answerQuestion commits the whole topic folder and swallows errors (src/loop.js:527-540).
Addressed in: Vocabulary (impl state in .runs/implement.json, gitignored), Commit model and the expected HEAD (expectedHead written after every commit, trailer-based commit-then-crash recovery), tribunal answer during implementation (commits only questions.md, errors propagate, --no-commit refused, expectedHead updated). Also closes the remaining parts of F1.1, F1.2 and F1.3.

### F2.2 accepted
Evidence: plan r2 created the worktree and branch before setup/baseline and never removed them.
Addressed in: Setup and baseline (logs copied to the root's ignored .runs, worktree and branch created in this run removed, exit 1, every hint works on re-run; baseline log kept in .runs). Closes the rest of F1.6.

### F2.3 accepted
Evidence: catch is not reached on Ctrl-C/SIGKILL (src/loop.js:128, 141-145); the cap handler approves an unconditional go (src/loop.js:502-511); self freshness uses a hash (src/loop.js:324, 338).
Addressed in: Test gate (no approval path skips it, cap go with failing tests is no-go, .0 owned by tribunal, k >= 1), Step state machine (turn markers recovered regardless of status, kind-qualified report/test/prompt files, new-file check for self, amend/finalize without decisions).

### F2.4 accepted
Evidence: src/loop.js:112 copies all cfg.roles keys; src/cli.js:64 and :189-195 pin from tribunal.json; agentUsageLines expects string roles (src/loop.js:543-558); describe/listTopics read root questions (src/loop.js:572, 605).
Addressed in: Command, roles and settings (developer kept in cfg.developer, loop.js:112 filtered by ROLES, implement config branch in cli.js, timeoutMinutes and extraArgs pinned), Status and end of run (agentUsageLines signature, worktree questions).

### F2.5 accepted
Evidence: PROTECTED_FLAGS boundary for repo config (src/config.js:110-116); pathspecs need repo-relative paths (src/git.js:28).
Addressed in: synopsis now lists --allow-failing-baseline; Commit model (repo-relative real :(exclude) path, any change under the topic folder incl. impl/ fails a headless turn, self limited to its own report); Retries (empty round-1 diff checked in callDeveloper with a code retry prompt); settings (worktreeDir user-config only; repo commands printed with their source, Q5); default path aligned (<parent>/<repo-name>-<topic>, Q1 reworded).

## Decisions on review 3

### F3.1 accepted
Evidence: real() resolves symlinks only on the path it is given (src/git.js:28); test repos live under os.tmpdir() (test/helpers.js:6-8).
Addressed in: Commit model (relative(real(worktree), real(topicDir))) and Where the code changes happen (refuse a worktree equal to the root).

### F3.2 accepted
Evidence: plan r3 reset to startHead without resetting expectedHead, and had no retry rule for topic-folder changes.
Addressed in: Step state machine (rollback sets expectedHead = startHead and clears turn; awaiting and turn cleared together after the last commit) and Retries (topic-folder violation: reset, retry once, then exit 2).

### F3.3 accepted
Evidence: the agent-switch reset runs only inside layer(roles) (src/config.js:50-70); validateReview checks new ids and status-table ids separately (src/validate.js:98, 118).
Addressed in: Command, roles and settings (top-level "developer" key with the same agent-switch reset) and Validators (newIdPattern and priorIdPattern).
