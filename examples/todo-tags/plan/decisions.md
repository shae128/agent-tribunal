# Decisions

Planner verdicts on each review finding, and arbiter rulings. Append-only.

## Decisions on review 1

### F1.1 accepted
Evidence: the plan text has `filterByTag` keep the todos where `tagsOf(t).includes(normalizeTag(tag))` (plan r1 §3). Written inside `todos.filter`, the normalize call never runs on `[]`, so `list --tag "a,b"` would exit 0 on an empty store, or after an earlier `--tag` matched nothing. `src/store.js:5-7` returns `[]` for a missing file, so an empty store is a real case.
Addressed in: Design §3 now says `filterByTag` calls `normalizeTag(tag)` once, before it looks at `todos`. §2 and §5 now say query validation does not depend on what is in the store. Tests: unit tests `filterByTag([], 'a,b')` and a second tag after an empty result. CLI tests for an empty store and for `--tag nomatch --tag "a b"`.

### F1.2 accepted
Evidence: under Q2's rules, `constructor` and `__proto__` pass `normalizeTag` (they are lowercase with no whitespace or comma). With a plain-object accumulator, `counts.constructor` starts out as `Object`'s function and assigning `counts['__proto__']` sets the prototype, so the counts come out wrong as the review describes. Plan r1 §3 did not name the data structure.
Addressed in: §2 now requires a `Map`/`Set` for anything keyed by tag name. §3 says `tagCounts` builds a `Map` and returns `[...map]`. Added a store test for `constructor` and `__proto__`.

### F1.3 accepted
Evidence: the r1 §4 rule "`--tag <value>` takes the next argument" would take `--tag` or `--` as the value. `--tag ""` was not specified. All three cases hold.
Addressed in: §4 now says `--tag` throws `--tag needs a value` when the next argument is missing, empty, or starts with `--` (this covers `--`, `--tag` and `--tag=…`). `--tag=<val>` stays as the way to pass a value that starts with `--`. Unit tests cover each case. CLI tests cover `add a --tag --tag b`.

### F1.4 accepted
Evidence: `src/cli.js:4` splits off `cmd`, so `node src/cli.js --tag home` gives `cmd='--tag'` and `rest=['home']`. If the fallthrough at `src/cli.js:8` parses only `rest`, the filter is silently dropped.
Addressed in: §5 fallthrough now uses `cmd === 'list' ? rest : process.argv.slice(2)`. With no arguments the result is still `[]`, so behavior there is unchanged. Added a Risks note and CLI tests for `--tag home` and bare `--tag`. Rollout step 3 now mentions this case.

### F1.5 accepted
Evidence: bare `localeCompare` uses the host locale and ICU collation. Allowed punctuation such as `-` sorts differently from code-point order (`a-b` vs `aa`), so output and tests would depend on the environment.
Addressed in: §3 now sorts by code point with an explicit comparator and no `localeCompare`. Added a tie-break test with `a-b` vs `aa`.

### F1.6 accepted
Evidence: brief.md:1 says only "lists tags with counts". Plan r1 Risks said the `tags` format "should be settled before release", but questions.md had no question about it.
Addressed in: added Q7 (sort order, before step 1) and Q8 (line format and empty output, before step 3). §3 and §5 now refer to them. Risks, "Open questions" and Phased rollout steps 1 and 3 updated.

### F1.7 accepted
Evidence: (1) "text comes out empty" did not say whether whitespace-only text counts. (2) `src/cli.js:5` keeps a standalone `--` in the text today, and r1 §4 drops it, so `add call mom -- urgent` changes even without `--tag`.
Addressed in: §5 now errors when `tags.length > 0 && text.trim() === ''`. Without tags nothing changes, and the stored text is not trimmed. §4 now says only the first `--` is dropped and later ones stay positional. Added a Risks bullet and a README sentence about the `--` change. Added CLI tests for `add "   " --tag home` and a unit test for `a -- b -- c`.

### F1.8 accepted
Evidence: the r1 Tests section had no cases for dangling or invalid `list --tag`, empty `tags`, a bare-`add` non-regression check, whitespace-only text, `add -- --tag is literal`, a non-array `tagsOf` (promised in r1 §1), or the duplicate-tag dedupe in `tagCounts` (promised in r1 §3). It also used a relative `'src/cli.js'` and did not say how CLI tests are isolated.
Addressed in: Tests now has all of those cases. Each CLI test creates its own `mkdtempSync` file. The CLI path is resolved with `fileURLToPath(new URL('../src/cli.js', import.meta.url))`, and `node:url` is added to the list of modules.

Contradictions table: all four are fixed in the plan. (a) §5 no longer says "prints exactly what it prints today" for a tagged list. (b) §4 now puts `splitTagArgs` only in `src/store.js`. (c) Q7 and Q8 are added and referenced from Risks. (d) §5 now gives the full stderr text, `error: todo text is required`.

## Arbiter ruling confirming go, after review 2 (codex)

Decision: go

The plan resolves both major findings: query validation runs before filtering, including empty stores (`src/store.js:5-7`), and tag counts use a `Map` to handle prototype-like names safely. Compatibility is sound: existing records omit tags (`src/store.js:16`), loading preserves their shape (`src/store.js:5-7`), and updates preserve additional fields (`src/store.js:9-10`, `src/store.js:21-30`). CLI parsing accounts for the command/rest split (`src/cli.js:4-8`). Owner questions have recommended answers and explicit decision deadlines, so they do not block this ruling.

## Must change
none
