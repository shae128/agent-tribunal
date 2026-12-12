# Review of tags, revision 1

## Verdict
This is a clear, well-scoped plan that preserves zero dependencies and backward compatibility with existing `todos.json` files, and its codebase survey matches the actual repository accurately. However, two major design defects in the store helpers (`filterByTag` skipping validation on empty arrays and `tagCounts` risking prototype-key collisions on tags such as `constructor` or `__proto__`) must be fixed before step 1, alongside several minor CLI parsing, locale-sorting, and test-coverage gaps. Step 1 also cannot start yet because the before-step-1 owner questions (Q1, Q2, Q4 in `questions.md`, plus the missing question on `tags` sort order) remain unanswered.

Verdict: revise

## New findings

### F1.1 [major] `filterByTag` skips tag validation on empty or exhausted lists
Plan section: Design §3 (`Store API`), Design §5 (`Commands`)
Problem: `filterByTag(todos, tag)` is specified as keeping todos where `tagsOf(t).includes(normalizeTag(tag))`. If implemented inside `todos.filter(...)`, `normalizeTag(tag)` will never execute when `todos` is empty (`[]`)—either on an empty store or on the second `--tag` of a multi-tag `list` query after the first tag filters the list to `[]`. In both cases, an invalid query such as `list --tag "a,b"` would silently exit 0 instead of throwing `invalid tag` and exiting 1, violating §2 and §5. It also re-normalizes `tag` on every todo instead of once.
Evidence: `docs/plans/tags/plan.md:62`, `docs/plans/tags/plan.md:71`, `docs/plans/tags/plan.md:92`, `docs/plans/tags/plan.md:96`
Required change: Specify that `filterByTag(todos, tag)` calls `const normalized = normalizeTag(tag)` before filtering `todos`. Add unit and CLI tests for invalid tag queries on an empty store and as a second `--tag` after a non-matching first tag.

### F1.2 [major] `tagCounts` does not guard against `Object.prototype` key collisions
Plan section: Design §3 (`Store API`)
Problem: Under Q2's recommended character rules, valid lowercase tags include `constructor` and `__proto__` (and if Q1 is answered case-sensitively, `toString`, `valueOf`, `hasOwnProperty`, etc.). Because `tagCounts` does not specify its accumulator data structure, a standard plain-object implementation (`counts[tag] = (counts[tag] || 0) + 1`) will corrupt output on `--tag constructor` (producing `"function Object() { [native code] }1"` and `NaN` in the count sort) and silently drop `--tag __proto__` from `Object.entries(counts)`.
Evidence: `docs/plans/tags/plan.md:56-58`, `docs/plans/tags/plan.md:72`
Required change: Specify that `tagCounts` must accumulate counts in a `Map` (or null-prototype object), and add a unit test in `test/store.test.js` covering `constructor` and `__proto__`.

### F1.3 [minor] `splitTagArgs` consumes `--` or `--tag` as a tag value and leaves `--tag ""` ambiguous
Plan section: Design §4 (`CLI argument parsing`)
Problem: The rule "`--tag <value>` takes the next argument as a tag" has three unaddressed edge cases:
1. `add buy milk --tag --tag errands` consumes the second `--tag` as a literal tag value and puts `errands` into the todo text, silently producing corrupted data instead of an error.
2. `add --tag -- --tag literal` consumes `--` as a tag value (`"--"`) and never terminates option parsing, breaking the `--` escape hatch.
3. `--tag ""` (empty string as a separate argument) is unspecified compared to `--tag=` (which throws `--tag needs a value`); depending on whether `splitTagArgs` checks `!next` or `i + 1 >= args.length`, it either throws `--tag needs a value` or defers to `normalizeTag` (`invalid tag: ""`).
Evidence: `docs/plans/tags/plan.md:79-83`
Required change: Define how `splitTagArgs` handles `--tag` followed by `--`, `--tag`/`--tag=...`, and `""` (recommended: treat missing/empty next arg, `--`, and `--tag` as `--tag needs a value`, while still allowing explicit `--tag=<val>` if a tag starts with `-`), and add unit tests for these cases.

### F1.4 [minor] Fallthrough `list` branch silently drops `--tag` when no subcommand is given
Plan section: Design §5 (`Commands`)
Problem: Today, running `node src/cli.js` with no subcommand falls through to `else` (`src/cli.js:8`) and lists all todos. The plan states that the `else` branch runs `splitTagArgs(rest)`, where `[cmd, ...rest] = process.argv.slice(2)` (`src/cli.js:4`). If a user runs `node src/cli.js --tag home` or `node src/cli.js --tag=home`, `cmd` captures `'--tag'`/`'--tag=home'` and `rest` is `['home']` or `[]`, so `splitTagArgs(rest)` sees no `--tag` flag and silently prints every todo unfiltered (`node src/cli.js --tag` also fails to error).
Evidence: `src/cli.js:4`, `src/cli.js:8`, `docs/plans/tags/plan.md:28`, `docs/plans/tags/plan.md:90-93`
Required change: In the fallthrough branch, pass `cmd === 'list' ? rest : process.argv.slice(2)` to `splitTagArgs` (or explicitly branch on `cmd === undefined || cmd === 'list'`) so bare `--tag` invocations filter and validate consistently with `list --tag`.

### F1.5 [minor] `localeCompare` tie-break in `tagCounts` is locale-dependent
Plan section: Design §3 (`Store API`)
Problem: Sorting tie-breaks with bare `localeCompare()` depends on the host's runtime locale (`LC_ALL`/`LANG`). Punctuation such as `-` and `_` (allowed under Q2) and non-ASCII characters sort differently across locales (for example, `'a-b'` vs `'aa'` differs between `en-US` collation and ASCII code-point order), which makes output and tests environment-dependent even though Risks notes that scripts may rely on `tags` output.
Evidence: `docs/plans/tags/plan.md:72`, `docs/plans/tags/plan.md:115`, `docs/plans/tags/plan.md:140`
Required change: Specify deterministic code-point comparison (`a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0`)—or explicitly pin a locale if locale-aware collation is intended.

### F1.6 [minor] Missing owner question for `tags` output format and sort order
Plan section: Design §3 (`Store API`), Design §5 (`Commands`), Risks and open questions
Problem: The brief only asks for "a `tags` command that lists tags with counts" without specifying the line format (`home 2` vs `home: 2` vs `2 home`) or sort order (count descending then alphabetical vs alphabetical). The plan itself acknowledges in Risks that `tags` output format will be relied on by scripts and "should be settled before release", yet `questions.md` contains no question for `tags` format or sort order.
Evidence: `docs/plans/tags/brief.md:1`, `docs/plans/tags/plan.md:72`, `docs/plans/tags/plan.md:94`, `docs/plans/tags/plan.md:140`, `docs/plans/tags/questions.md:1-39`
Required change: Add an owner question to `questions.md` for `tags` sort order (before step 1) and output format (before step 3), and link it from Design §3/§5 and Phased rollout.

### F1.7 [minor] `add` empty-text check is ambiguous for whitespace-only input and omits `--` behavior change
Plan section: Design §4 (`CLI argument parsing`), Design §5 (`Commands`), Risks and open questions
Problem: Two small specification gaps in `add`:
1. "If the text comes out empty" does not specify whether `add "   " --tag home` (whitespace-only positional text) counts as empty (`text.trim() === ''`) or only `text === ''`, nor whether `add "" --tag home` is caught (an implementer checking `positional.length === 0` would miss it).
2. Because `splitTagArgs` always treats standalone `--` as an option terminator, an existing invocation without `--tag` such as `node src/cli.js add call mom -- urgent` silently changes from storing `"call mom -- urgent"` (`src/cli.js:5`) to `"call mom urgent"`. Risks only mentions `--tag` inside todo text.
Evidence: `src/cli.js:5`, `docs/plans/tags/plan.md:81`, `docs/plans/tags/plan.md:89`, `docs/plans/tags/plan.md:138-139`
Required change: Specify `text.trim() === ''` (when `tags.length > 0`) for the empty-text error, and note the standalone `--` stripping behavior in Risks.

### F1.8 [minor] Missing test cases and unspecified CLI test isolation
Plan section: Tests
Problem: Several specified behaviors have no planned test coverage, and CLI test isolation is underspecified:
- `test/cli.test.js` has no test for invalid tags on `list --tag`, dangling `list --tag`, `tags` on an empty/untagged store (empty stdout, exit 0), bare `add` continuing to succeed with no arguments (Q5 non-regression), `add "   " --tag home`, or `add -- --tag is literal`.
- `test/cli.test.js` does not state whether each test gets its own fresh temp `TODO_FILE` (unlike `test/store.test.js`, which explicitly resets via `save([])`), and uses the relative path `'src/cli.js'` in `spawnSync`, which assumes `cwd` is the repo root.
- `test/store.test.js` has no test for `tagsOf` when `todo.tags` is present but not an array (explicitly promised at `plan.md:47`), nor for `tagCounts` deduplicating a todo that contains the same tag twice in a hand-edited file (promised at `plan.md:72`).
Evidence: `docs/plans/tags/plan.md:47`, `docs/plans/tags/plan.md:72`, `docs/plans/tags/plan.md:89`, `docs/plans/tags/plan.md:94`, `docs/plans/tags/plan.md:106-125`
Required change: Add the missing test cases above, specify per-test temp `TODO_FILE` isolation in `test/cli.test.js`, and resolve `src/cli.js` relative to `import.meta.url` (opinion: cleaner than relying on `cwd`).

## Contradictions inside the plan

| where | contradiction |
| --- | --- |
| `plan.md:91` vs `plan.md:95, 120` | Line 91 says that when `list` receives no `--tag` flags "it prints exactly what it prints today", whereas line 95 and line 120 state that `list` appends `#tag1 #tag2` to tagged todos (only *untagged* todos print as today). |
| `plan.md:77` vs `plan.md:11, 116, 146` | §4 says `splitTagArgs` lives in `src/store.js` or a new `src/args.js` ("whichever the implementer prefers"), while Summary, Tests, and Phased rollout step 1 commit to `src/store.js` and `test/store.test.js`. Leaving the import path open also creates a coordination hazard if steps 2 and 3 run in parallel. |
| `plan.md:140` vs `plan.md:142` and `questions.md` | Risks states that "Q6 and the `tags` format should be settled before release", but `questions.md` only includes Q6 and omits any question for `tags` format or sort order. |
| `plan.md:89` vs `plan.md:96` | Line 89 says empty text with tags should "print `todo text is required`", whereas line 96 specifies writing `error: <message>` to stderr (i.e. `error: todo text is required`). |

## Assumptions to confirm with the owner

- **Q1 (already in `questions.md`)**: Should tags be case-insensitive (lowercased on storage and in `list --tag` queries)? Must be answered **before step 1**.
- **Q2 (already in `questions.md`)**: Which characters are allowed in a tag (including whether a leading `#` such as `--tag #home` should be allowed—which would render as `##home` under Q6—stripped, or rejected)? Must be answered **before step 1**.
- **Q4 (already in `questions.md`)**: Should completed todos count in `tags` and appear in `list --tag`? Must be answered **before step 1**.
- **New — `tags` sort order**: Should `tags` sort by count descending then tag name ascending, or purely alphabetically by tag name? Must be answered **before step 1** (implemented in `tagCounts`).
- **Q5 (already in `questions.md`)**: Should `add --tag <t>` with no todo text (or whitespace-only text) exit with an error while bare `add` with no arguments keeps today's behavior? Must be answered **before step 2**.
- **Q3 (already in `questions.md`)**: Should multiple `--tag` flags on `list` combine with AND or OR? Must be answered **before step 3**.
- **Q6 (already in `questions.md`)**: Should `list` display each todo's tags, and in what format (`#tag1 #tag2` suffix vs another format)? Must be answered **before step 3**.
- **New — `tags` output format**: What line format should `tags` print (e.g. `<tag> <count>` like `home 2`, `<tag>: <count>`, `<count> <tag>`, etc.), and should it print nothing and exit 0 when no tags exist? Must be answered **before step 3**.

## Things this revision gets right
- **Accurate codebase inventory**: Every file, line citation, and existing behavior in "What exists today" matches `package.json`, `README.md`, `src/store.js`, `src/cli.js`, and `test/store.test.js`, including the module-load `TODO_FILE` read and the pre-existing `length + 1` duplicate-id quirk.
- **Solid backward and forward storage compatibility**: Omitting `tags` when empty keeps untagged todos identical to today's format, `load()` requires no migration, and older binaries preserve unknown `tags` fields across `complete` and `remove`.
- **Well-reasoned parser choice**: Avoiding `node:util` `parseArgs` to preserve `add`'s acceptance of arbitrary `--foo` words in todo text is grounded in `src/cli.js:5` and clearly marked as opinion.
- **Practical phased rollout and testing strategy**: Separating pure store helpers from CLI wiring enables fast unit tests in `test/store.test.js` plus real subprocess checks in `test/cli.test.js` with zero dependencies.
