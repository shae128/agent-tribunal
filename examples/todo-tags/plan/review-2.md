# Review of tags, revision 2

## Verdict
Revision 2 cleanly resolves both open major findings from revision 1 (`F1.1` and `F1.2`) along with all earlier minor gaps and internal contradictions, and every claim and line citation matches the actual repository (`src/store.js`, `src/cli.js`, `test/store.test.js`, `package.json`, and `README.md`). The store helpers, CLI argument splitter, fallthrough `list` handling, error behavior, backward-compatible JSON format, and test plan are internally consistent and free of new defects. Readiness note: step 1 cannot start until the owner answers the before-step-1 questions in `docs/plans/tags/questions.md` (Q1, Q2, Q4, and Q7), which are properly tracked with `Blocks plan: no`; the plan itself requires no further revisions.

Verdict: go

## Status of the previous review's findings
| # | severity | status | comment with file:line |
|---|---|---|---|
| F1.1 | major | Fixed | `docs/plans/tags/plan.md:62`, `docs/plans/tags/plan.md:73`, and `docs/plans/tags/plan.md:94` now require `filterByTag` to compute `normalizeTag(tag)` once before inspecting `todos`, ensuring invalid query tags throw even on an empty store (`src/store.js:5-7` returns `[]` when missing) or after an earlier `--tag` exhausts the list. Matching unit and CLI tests are specified at `docs/plans/tags/plan.md:118` and `docs/plans/tags/plan.md:137`. |
| F1.2 | major | Fixed | `docs/plans/tags/plan.md:64` and `docs/plans/tags/plan.md:74` now require a `Map` accumulator (and per-todo deduplication via `new Set(tagsOf(t))`), eliminating `Object.prototype` collisions for valid tags such as `constructor` and `__proto__`. A unit test covering both tags is specified at `docs/plans/tags/plan.md:119`. |

## New findings
none

## Contradictions inside the plan
none

## Assumptions to confirm with the owner
- **Q1** (`docs/plans/tags/questions.md:5-9`): Should tags be case-insensitive (stored lowercased and matched case-insensitively in `list --tag`)? Must be answered **before step 1**.
- **Q2** (`docs/plans/tags/questions.md:11-15`): Which characters are allowed in a tag (including whether a leading `#` such as `--tag #home` is allowed, stripped, or rejected given Q6's `#tag` display)? Must be answered **before step 1**.
- **Q4** (`docs/plans/tags/questions.md:23-27`): Should completed todos count in `tags` and appear in `list --tag`? Must be answered **before step 1**.
- **Q7** (`docs/plans/tags/questions.md:41-45`): In what order should `tags` list tags (count descending then code-point ascending vs alphabetical)? Must be answered **before step 1**.
- **Q5** (`docs/plans/tags/questions.md:29-33`): Should `add --tag <t>` with empty or whitespace-only todo text exit 1 with an error while bare `add` with no arguments keeps today's behavior? Must be answered **before step 2**.
- **Q3** (`docs/plans/tags/questions.md:17-21`): Should multiple `--tag` flags on `list` combine with AND or OR? Must be answered **before step 3**.
- **Q6** (`docs/plans/tags/questions.md:35-39`): Should `list` display each todo's tags, and in what format (` #tag1 #tag2` suffix)? Must be answered **before step 3**.
- **Q8** (`docs/plans/tags/questions.md:47-51`): What line format should `tags` print (`<tag> <count>`), and should it print nothing and exit 0 when no tags exist? Must be answered **before step 3**.

## Things this revision gets right
- **Complete, verified resolution of revision 1 feedback**: Both major defects, all minor edge cases (`splitTagArgs` flag-eating, fallthrough bare `--tag`, whitespace-only `add`, standalone `--` risk, `tags` owner questions, CLI test isolation), and all four contradictions were resolved cleanly across `plan.md`, `questions.md`, and `decisions.md`.
- **Deterministic sorting with a discriminating test**: Replacing `localeCompare` with explicit code-point comparison (`docs/plans/tags/plan.md:74`) and adding an `a-b` vs `aa` tie-break test (`docs/plans/tags/plan.md:119`) prevents locale-dependent output drift.
- **Unambiguous CLI contracts**: Pinning `splitTagArgs` to `src/store.js`, specifying `cmd === 'list' ? rest : process.argv.slice(2)` for the `src/cli.js:8` fallthrough, and preserving `done`'s uncaught throw (`src/store.js:24`) leave no coordination ambiguity across rollout steps 1–4.
- **Self-contained, `cwd`-independent CLI tests**: Resolving `src/cli.js` via `import.meta.url` and giving each CLI test its own `mkdtempSync` `TODO_FILE` (`docs/plans/tags/plan.md:127`) keeps the test suite isolated and zero-dependency.
