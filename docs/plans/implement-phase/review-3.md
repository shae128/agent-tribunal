# Review of implement-phase, revision 3

## Verdict
Revision 3 resolves the remaining blocker and all open major findings from reviews 1 and 2, as well as the arbiter's required changes. Moving implementation state to gitignored `.runs/implement.json` cleanly removes the circular `expectedHead` SHA dependency and protects runtime state from `git reset --hard`, snapshots, and merges; setup/baseline failure now copies logs to the root `.runs/` and tears down only newly created worktree/branch resources so every recovery hint works; `tribunal answer` updates the worktree's `questions.md`, commits only that file, propagates errors, and advances `expectedHead`; the test gate covers every approval path including `cap`; and persistent turn markers plus kind-qualified filenames close the Ctrl-C/`SIGKILL` and `self` `amend`/`finalize` gaps. Step 1 of the rollout can start once the owner confirms the open pre-step-1 questions in `questions.md` (Q1, Q2, Q5); only three minor implementation details remain.

Verdict: go

## Status of the previous review's findings
| # | severity | status | comment with file:line |
|---|---|---|---|
| F1.1 | major | Fixed | Preconditions require a committed topic folder and clean checkout (`plan.md:99-101`), `tribunal answer` commits only the worktree's `questions.md`, refuses `--no-commit`, propagates commit errors, updates `expectedHead`, and prints `Next: tribunal implement <topic>` (`plan.md:216-220`), and `status` reads worktree `questions.md` (`plan.md:241-245`, `src/loop.js:527-540`, `src/loop.js:572, 605`). |
| F1.2 | major | Fixed | `callDeveloper` runs in the worktree with `access: 'write'` while `callRole` stays read-only with snapshots limited to `access === 'read'` (`plan.md:113-115`, `src/adapters/agy.js:11`, `src/loop.js:184-204`); persistent `turn` markers in gitignored `.runs/implement.json` recover crashed/Ctrl-C headless turns without resetting `self` `awaiting` turns (`plan.md:187-191`), and retry behavior is explicit (`plan.md:204-208`). Small rollback/retry edge cases are noted in F3.2. |
| F1.3 | major | Fixed | Separate code, records, review, and decisions/rulings/answer commits each carry `Tribunal:` trailers and update gitignored `expectedHead` (`plan.md:128-140`), `<topicDir>` is excluded from code commits and reviewer diffs (`plan.md:129-130, 143-144`), any change under `<topicDir>` (including `impl/`) fails headless turns (`plan.md:141-142`), and round-1 empty code diffs are checked inside `callDeveloper` (`plan.md:207-208`). A symlink pathspec edge case is noted in F3.1. |
| F1.6 | major | Fixed | `runShell` uses `shell: true`, `detached: true`, and process-group kill (`plan.md:148-149`, `src/proc.js:16, 32`); setup and baseline run on first run with clean teardown and root log preservation on failure (`plan.md:150-157`); `--allow-failing-baseline` is explicitly suite-level and non-gating (`plan.md:158-159`); and `S<N>.<R>.0` is tribunal-owned, non-disputable, excluded from reviewer status tables and `revise` decisions, and closed when a later turn's tests pass (`plan.md:164-167, 199`). |
| F2.1 | blocker | Fixed | Runtime state now lives in gitignored `<worktree>/docs/plans/<topic>/.runs/implement.json` (`plan.md:61-62, 134-135, 222-237`, `src/loop.js:60`, `src/git.js:65`), `expectedHead` is updated after every commit with trailer-based commit-then-crash adoption (`plan.md:135-140`), and `tribunal answer` updates `expectedHead` after committing only `questions.md` (`plan.md:218-220`, `src/git.js:30-36`). |
| F2.2 | major | Fixed | Baseline logs live in gitignored `.runs/baseline-tests.txt` (`plan.md:151, 230`); on setup or baseline failure (without `--allow-failing-baseline`), logs are copied to the root's ignored `.runs/`, the newly created worktree and `tribunal/<topic>` branch are removed, and tribunal exits 1 so all three recovery hints run cleanly on retry (`plan.md:152-157`). |
| F2.3 | major | Fixed | Every approval path including `cap` requires passing gating tests, `.0` is tribunal-owned outside the reviewer status table, and reviewer findings enforce `k >= 1` (`plan.md:164-169, 180-182`); `turn` markers recover interrupted headless turns regardless of `status` (`plan.md:187-191`, `src/loop.js:128, 141-145`); and reports, test logs, and prompts are kind-qualified with new-file existence/hash checks for `self` and no decisions block on `amend`/`finalize` (`plan.md:198-203`). |

## New findings

### F3.1 [minor] `relative(worktree, real(topicDir))` breaks when `worktree` sits under a symlink
Plan section: Design — Commit model and the expected HEAD (`plan.md:129-130, 143`)
Problem: `plan.md:130` computes the `:(exclude)` pathspec as `relative(worktree, real(topicDir))`. If `worktree` itself is not resolved through `real()`—which happens on macOS whenever `worktree` is under `/tmp` (`/private/tmp`) or `os.tmpdir()` (`/var/folders/...` → `/private/var/folders/...`, used by every test repo via `test/helpers.js:6-8`)—`worktree` and `real(topicDir)` have different prefixes, so `relative()` produces `../../../../private/...` and `git add` / `git diff` reject the pathspec as outside the repository.
Evidence: `plan.md:129-130`, `plan.md:143`, `src/git.js:28`, `test/helpers.js:6-8`
Required change: Compute `relative(real(worktree), real(topicDir))` (both sides resolved via `real()`), and verify `real(worktree) !== real(root)` when locating the worktree via `git worktree list --porcelain` so the user's main checkout is never treated as an implementation worktree.

### F3.2 [minor] Turn-marker rollback and topic-folder retry edge cases
Plan section: Design — Commit model and the expected HEAD, Step state machine (`plan.md:135-142, 187-191, 204-208`)
Problem: Three small edge cases in turn recovery and retry:
1. If a headless turn crashes after commit #1 (code, which writes `expectedHead = C1`) and before commit #2 (records, which clears `turn`), resume sees `turn` set and runs `git reset --hard <startHead>`. Unless recovery also resets `expectedHead = startHead` (and clears `turn`), the next `HEAD == expectedHead` check fails with exit 2 (`startHead != C1`).
2. `plan.md:141-142` says a headless change under `<topicDir>` fails `(exit 2 after the retry)`, but `plan.md:204-208` does not list topic-folder violations in the retry rules; without resetting to `startHead` + clean before attempt 2, attempt 2 inherits the dirty `<topicDir>` and fails automatically.
3. For `self` turns, `awaiting` should remain set until `turn` is cleared (after all commits for the turn finish), so a crash between report validation and commit #2 does not trigger the headless `turn` reset and undo the user's edits.
Evidence: `plan.md:135-142`, `plan.md:187-191`, `plan.md:204-208`
Required change: On turn-marker rollback, set `expectedHead = turn.startHead` and clear `turn`; reset to `startHead` and clean before retrying a topic-folder violation (or fail immediately without retrying); and clear `awaiting` and `turn` together after the turn's commits complete.

### F3.3 [minor] `cfg.developer` config key shape and agent-switch stripping, plus dual `validateReview` ID patterns
Plan section: Design — Command, roles and settings, Step state machine (`plan.md:75-79, 166-167, 213-214`)
Problem:
1. `plan.md:75-77` says `loadConfig` reads an optional `developer` block into `cfg.developer`, without stating whether the JSON key in user/repo config files is top-level `"developer"` or `"roles": { "developer": ... }` (r2 used `roles.developer`). In addition, `loadConfig` (`src/config.js:50-70`) strips stale `model` and `extraArgs` on agent switches only inside `layer(roles)`, not in generic `merge(cfg, rest)`; merging `developer` via `merge()` would leak an old agent's `model` or `extraArgs` across config/pinned/flag layers (violating the invariant tested in `test/safety.test.js:47-71`).
2. `validateReview` (`src/validate.js:98, 118`) checks two different patterns: new findings for the current round (`^S<N>.<R>.[1-9]\d*$` enforcing `k >= 1`, `plan.md:166-167`) vs prior-round findings in the status table (`S<N>.\d+.[1-9]\d*`). A single `idPattern` option (`plan.md:213`) cannot enforce both the current round prefix on new findings and earlier rounds in the status table.
Evidence: `src/config.js:50-70`, `test/safety.test.js:47-71`, `src/validate.js:98, 118`, `plan.md:75-79`, `plan.md:166-167`, `plan.md:213-214`
Required change: Specify the exact JSON config key (`developer` vs `roles.developer`) and pass `developer` through the same agent-change reset helper as `ROLES`; give `validateReview` separate options for new-finding IDs (enforcing `k >= 1`) and prior-finding status-table IDs.

## Contradictions inside the plan
| where | contradiction |
|---|---|
| Design: Test gate (`plan.md:168-169`) vs Step state machine (`plan.md:181`) | Lines 168–169 state that an arbiter cap `"go" (with or without Must change)` requires the latest tests to pass (else no-go), whereas line 181 writes `cap: go with Must change → finalize → test → commit → done if tests pass, else no-go` without requiring tests to pass before entering `finalize`. Neither path approves failing tests, so clarify which behavior is intended before step 3. |
| Design: Status and end of run (`plan.md:241-245`) vs Code layout (`plan.md:260-261`) | Lines 260–261 say `src/loop.js` changes only line 112 and `agentUsageLines`' signature, whereas lines 241–245 also update `tribunal status <topic>` and `tribunal status` (`describe` / `listTopics` at `src/loop.js:568-613`) to display implementation status and read the worktree's `questions.md`. |

## Assumptions to confirm with the owner
- Existing open questions in `questions.md` are properly marked `Blocks plan: no`: Q1 (default worktree path), Q2 (default developer agent), and Q5 (repo `.tribunal.json` setup/test commands) must be answered before step 1; Q3 (baseline test failure policy) before step 2; Q4 (push/PR at end of run) before step 4.
- **Should raw test output (`impl/step-N-rR-<kind>-tests.txt`) be committed on `tribunal/<topic>` alongside reports/reviews/decisions (entering permanent repo history on merge, `plan.md:252-255`), or kept untracked under `.runs/`?** Must be answered before step 2.

## Things this revision gets right
- Storing runtime implementation state in gitignored `<worktree>/docs/plans/<topic>/.runs/implement.json` cleanly aligns with `tribunal.json`'s existing `.gitignore` and snapshot exclusion rules (`src/loop.js:60`, `src/git.js:65`), eliminating the circular SHA problem and keeping machine-local paths out of merged history.
- Trailer-based commit-then-crash recovery plus persistent `turn` markers give clean, predictable recovery for both mid-commit crashes and Ctrl-C/`SIGKILL` interruptions without risking `self` edits.
- First-run setup/baseline failure cleanup (preserving logs in the root's ignored `.runs/` and removing only the newly created worktree and branch) ensures every documented recovery hint works from a clean slate.
- Separating `cfg.developer` from `cfg.roles`, adding an `implement` config branch in `src/cli.js`, and updating `agentUsageLines` to handle both string and object role entries preserve existing `tribunal run`/`status`/`doctor` behavior.
- Adding explicit project rule-file instructions (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `CONTRIBUTING*`, `docs/adr/`) across developer, reviewer, and arbiter templates closes the real CLI-specific rule-loading gap.
