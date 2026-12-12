# Tags for toy-todo: `add --tag`, `list --tag`, and a `tags` command

## Summary

This plan adds free-form tags to todos with no new dependencies:

- `add 'buy milk' --tag home --tag errands` stores the todo with `tags: ["home", "errands"]`.
- `list --tag X` prints only the todos that carry tag `X`.
- `tags` prints each tag in use with the number of todos that carry it.

Tags go in an optional `tags` array on each todo object. A todo with no `tags` key counts as having no tags. That way every `todos.json` written by today's code loads without change and behaves as before. The argument parsing is a small hand-written function rather than `node:util` `parseArgs`. The reason is that today's CLI never rejects a word: `add` joins every argument into the text (`src/cli.js:5`), and a hand-written parser that only picks out `--tag` keeps that true. The tag logic and the argument splitter go in pure helper functions in `src/store.js`, so they can be unit-tested. The CLI gets a few end-to-end tests that run it with `node:child_process`.

## What exists today

- **Package**: `package.json:1`. It is an ES module (`"type": "module"`), has no dependencies or devDependencies and no `engines` field, and its test script is `node --test test/`.
- **Storage**: `src/store.js`
  - The file path comes from `process.env.TODO_FILE || 'todos.json'`. It is read once, when the module loads (`src/store.js:3`).
  - `load()` returns the parsed JSON array, or `[]` if the file is missing (`src/store.js:5-7`). It does no validation or migration: whatever objects are in the file come back as they are.
  - `save(todos)` writes `JSON.stringify(todos, null, 2)` (`src/store.js:9-11`), so every field on every object is written back.
  - `add(text)` sets `id = todos.length + 1`, pushes `{ id, text, done: false }`, saves, and returns the id (`src/store.js:13-19`).
  - `complete(id)` finds the todo, sets `done = true` and saves. It throws `no todo ${id}` if the id is missing (`src/store.js:21-27`).
  - `remove(id)` filters out the id and saves (`src/store.js:29-31`).
  - What the code implies for the stored format today: an array of `{ id: number, text: string, done: boolean }`. Nothing else is written.
- **CLI**: `src/cli.js`
  - `const [cmd, ...rest] = process.argv.slice(2)` (`src/cli.js:4`).
  - `add` → `add(rest.join(' '))` and prints `added <id>` (`src/cli.js:5`). Every argument, including anything that starts with `--` and a standalone `--`, becomes part of the text today.
  - `done` / `rm` → `Number(rest[0])` (`src/cli.js:6-7`).
  - Anything else, including `list`, no command at all, an argument such as `--tag` in the command position, and today's `tags`, falls through and prints every todo as `${id}. [x| ] ${text}` (`src/cli.js:8`). So `list --tag X` currently prints every todo and ignores `--tag X`.
  - There is no error handling. The error thrown by `complete` reaches the top as an uncaught exception.
- **Tests**: `test/store.test.js`
  - The test sets `TODO_FILE` to a file in a fresh temp directory before it dynamically imports the store (`test/store.test.js:7-8`). It has to, because of the read at module load (`src/store.js:3`).
  - There is one test, "add and complete" (`test/store.test.js:10-14`). There are no CLI tests.
- **Docs**: `README.md:2` gives the usage line `node src/cli.js add|done|rm|list`. There is no CLAUDE.md, AGENTS.md, CONTRIBUTING or `docs/adr` in the repo.
- **Existing quirk, not caused by this work**: ids are `length + 1` (`src/store.js:15`). If you remove a todo and then add one, two todos can end up with the same id (for example, add 1, add 2, rm 1, add → id 2 again). Tags do not change this. See Risks.

## Vocabulary

- **Tag**: a short label attached to a todo, such as `home`. It is stored in normalized form (see Design §2).
- **Tagged todo**: a todo whose `tags` array is non-empty.
- **Legacy todo**: a todo object that has no `tags` key. Today's code writes only these.

## Design

### 1. Data format (backward compatible)

- Todo objects get one optional key, `tags: string[]`.
- Reading: the code treats a missing `tags` key, or one that is not an array, as `[]`. This is done by a helper, `tagsOf(todo)`, that returns `Array.isArray(todo.tags) ? todo.tags : []`. `load()` itself does not change (`src/store.js:5-7`). Legacy files are not migrated or rewritten just because they were read.
- Writing: `add` writes the `tags` key **only when the list is non-empty**. Todos without tags therefore keep exactly today's shape, `{ id, text, done }`, and files with no tagged todos look the same as files from today's version. (This is my design choice. Always writing `tags: []` would also load fine.)
- Older binary reading a newer file: today's code keeps unknown keys, because `complete` changes the object in place and `remove` filters whole objects, and `save` writes everything back (`src/store.js:9-11`, `21-31`). Running the old version on a file with tags therefore does not lose the tags. The old `list` just doesn't show them.
- The file stays a bare array. There is no version field, so the top-level format does not change.

### 2. Tag normalization and validation

The function `normalizeTag(raw)` in `src/store.js`:

1. Trims surrounding whitespace.
2. Lowercases the tag (assumed answer to Q1).
3. Rejects it, by throwing `invalid tag: "<raw>"`, if it is empty or contains whitespace or a comma (assumed answer to Q2). Commas are reserved in case a comma-separated form is added later.

The function `normalizeTags(list)` maps `normalizeTag` over the list and removes duplicates, keeping the order in which tags first appear. So `--tag Home --tag home` stores `["home"]`.

The same normalization applies to the value of `list --tag X`. That way `list --tag Home` matches todos stored with `home`. Validation of a query tag never depends on what is in the store: an invalid query fails even when the store is empty or an earlier `--tag` already filtered everything out (see `filterByTag` in §3).

Under these rules, names such as `constructor`, `__proto__` and `tostring` are valid tags. All code that keys on tag names must therefore use a `Map` (or a `Set`), never a plain object (see `tagCounts` in §3).

### 3. Store API (`src/store.js`)

- `add(text, tags = [])` stores `normalizeTags(tags)` as described in §1. The default argument keeps today's one-argument calls working, including `test/store.test.js:11`.
- New pure helpers, exported. None of them read or write the file:
  - `tagsOf(todo) → string[]`
  - `normalizeTag(raw) → string`
  - `normalizeTags(list) → string[]`
  - `filterByTag(todos, tag) → todo[]` first computes `const wanted = normalizeTag(tag)` once, **before** looking at `todos`, so an invalid tag throws even when `todos` is `[]`. It then returns `todos.filter((t) => tagsOf(t).includes(wanted))`. Done todos are included, the same as `list` shows them today (assumed answer to Q4).
  - `tagCounts(todos) → Array<[tag, count]>` accumulates in a `Map` (not a plain object, see §2). For each todo it iterates `new Set(tagsOf(t))`, so a hand-edited todo that lists the same tag twice is counted once. Done todos are included (Q4). The result is `[...map]` sorted by count, highest first, then by tag name in ascending code-point order, `a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0`. No `localeCompare`, so the order does not depend on the host locale. (Sort order is the assumed answer to Q7.)
  - `splitTagArgs(args) → { positional, tags }`, see §4.
- `complete` and `remove` do not change.

### 4. CLI argument parsing (`splitTagArgs` in `src/store.js`)

`splitTagArgs(args) → { positional: string[], tags: string[] }` is a small hand-written function. It lives in `src/store.js` and is unit-tested in `test/store.test.js`. It returns raw tag strings; normalization happens later in `add` / `filterByTag`. It walks the arguments left to right:

- `--tag <value>` takes the next argument as a tag. If there is no next argument, or the next argument is the empty string, or it starts with `--` (this covers `--`, `--tag` and `--tag=…`), it throws `--tag needs a value`. So `add buy milk --tag --tag errands` and `add --tag -- x` are errors instead of silently storing `--tag` or `--` as a tag.
- `--tag=<value>` takes the text after `=` as a tag. An empty value (`--tag=`) throws `--tag needs a value`. This form is the way to pass a value that starts with `--`; it then goes through `normalizeTag` like any other.
- The **first** standalone `--` ends option parsing and is dropped. Every argument after it is positional, including any later `--`, so `add -- --tag is literal` adds the text `--tag is literal`, and `add a -- b -- c` adds `b -- c` after `a`, i.e. `a b -- c`.
- Every other argument, including other `--foo` words, is positional. This keeps today's behavior where `add` accepts any words (`src/cli.js:5`).

**Why not `node:util` `parseArgs`** (this is my opinion): in strict mode it rejects unknown options, so `add fix --verbose flag` would start failing where it works today. Non-strict mode changes how unknown flags are handled. `parseArgs` also needs Node ≥ 18.3 and was experimental before Node 20, and the repo pins no Node version (`package.json:1` has no `engines`). The hand-written function is about 20 lines and has none of these problems.

### 5. Commands

- **`add`**: `const { positional, tags } = splitTagArgs(rest)`, then `const text = positional.join(' ')`, then `add(text, tags)`, then print `added <id>` as today. Where the flags go doesn't matter: `add --tag home buy milk` and `add buy milk --tag home` give the same todo. If `tags.length > 0` and `text.trim() === ''`, it is an error with the message `todo text is required` (assumed answer to Q5); this catches `add --tag home`, `add "" --tag home` and `add "   " --tag home`. Without tags nothing changes: bare `add` still stores an empty text and `add "   "` still stores `"   "`, as today. The stored text is not trimmed.
- **`list` / fallthrough**: the final `else` branch (`src/cli.js:8`) computes `const args = cmd === 'list' ? rest : process.argv.slice(2)` and runs `splitTagArgs(args)`. So when there is no command word, a leading `--tag` is still parsed: `node src/cli.js --tag home` filters like `list --tag home`, and `node src/cli.js --tag` fails with `--tag needs a value`. With no arguments at all, `args` is `[]` and it prints every todo as today.
  - If there are no tags, it prints every todo, using the list line format below (so untagged todos print exactly as today).
  - If there are tags, it applies `filterByTag` once for each tag, starting from `load()`, so several `--tag` flags mean AND (assumed answer to Q3). Because `filterByTag` validates before filtering, every query tag is validated even after the list is already empty.
  - Positional words left over are ignored, as they are today.
- **`tags`** (new branch, placed before the fallthrough): prints one `<tag> <count>` line per entry of `tagCounts(load())`, for example `home 2` (assumed answer to Q8). If no tags exist it prints nothing and exits 0, the same as `list` on an empty store.
- **List line format**: tagged todos get their tags appended after the text, each with a `#` in front: `1. [ ] buy milk #home #errands`. Untagged todos print exactly as they do today (assumed answer to Q6).
- **Errors**: tag errors (from `normalizeTag` and `splitTagArgs`) and the empty-text error are caught in `cli.js`. The CLI writes `error: <message>` to stderr (for example `error: todo text is required`), sets `process.exitCode = 1`, and writes nothing to the file. The uncaught throw from `done` with a missing id (`src/store.js:24`) is left as it is, because it is outside this brief.

### 6. Concurrency

This plan adds nothing new here. Every command does load, change, then save on one file with no locking (`src/store.js:13-31`), so two commands running at once can lose a write, as they can today. That is not in scope.

## Tests

All tests use only `node:test`, `node:assert/strict`, `node:fs`, `node:os`, `node:path`, `node:url` and `node:child_process`, so no dependencies are added. `node --test` runs each test file in its own process, so each file can set its own `TODO_FILE` before importing the store, following the pattern at `test/store.test.js:7-8`.

**`test/store.test.js`** (extend the existing file). Tests that use the file call `save([])` (or write the file by hand to `process.env.TODO_FILE`) first, so they don't depend on the state left by earlier tests:

- The existing "add and complete" test still passes without edits.
- **Legacy load**: write a file by hand in today's shape (`[{"id":1,"text":"a","done":false}]`). Check that `load()` returns it deep-equal, `tagsOf` returns `[]`, and `filterByTag(load(), 'x')` is `[]`.
- **Legacy round-trip**: on a legacy file, `complete(1)` then reading the raw file gives an object with no `tags` key.
- `tagsOf({ id: 1, text: 'a', done: false, tags: 'home' })` and `tagsOf({ …, tags: null })` return `[]`.
- `add('milk', ['Home', ' errands ', 'home'])` stores `tags: ["home","errands"]`.
- `add('x')` stores no `tags` key.
- `normalizeTag` rejects `''`, `'  '`, `'a b'` and `'a,b'`.
- `filterByTag` includes done todos, matches regardless of case in the query, and does not match a tag that is only a substring (`home` must not match `homework`).
- `filterByTag([], 'a,b')` throws `invalid tag`, and so does `filterByTag(filterByTag(todos, 'nomatch'), 'a b')` (validation on an already-empty list).
- `tagCounts` checks the counts, the tie-break order (including a pair where code-point order and common locale order differ, e.g. `a-b` vs `aa`: expect `a-b` first), that legacy todos are ignored, that a todo with `tags: ["home","home"]` counts once, and that tags `constructor` and `__proto__` come out as `['constructor', 1]` and `['__proto__', 1]`.
- `splitTagArgs` checks:
  - both `--tag v` and `--tag=v`, flags placed anywhere;
  - the `--` terminator, and that only the first `--` is dropped (`['a','--','b','--','c']` → positional `['a','b','--','c']`);
  - an unknown `--foo` kept as a positional;
  - `--tag needs a value` for: a dangling `--tag`, `--tag=`, `['--tag', '']`, `['--tag', '--']`, `['--tag', '--tag', 'x']` and `['--tag', '--tag=x']`;
  - `['--tag=--x']` returns tag `--x` (no throw from the splitter).

**`test/cli.test.js`** (new). The CLI path is resolved from the test file, `fileURLToPath(new URL('../src/cli.js', import.meta.url))`, so the tests do not depend on `cwd`. A helper `run(file, ...args)` calls `spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, TODO_FILE: file }, encoding: 'utf8' })` and returns stdout, stderr and the exit status. **Each test creates its own fresh file** with `join(mkdtempSync(join(tmpdir(), 'todo-cli-')), 't.json')`, so no test sees state from another.

- `add buy milk --tag home --tag errands` prints `added 1`, and `list` shows `1. [ ] buy milk #home #errands`.
- `list --tag home` filters correctly, and `list --tag home --tag errands` uses AND.
- `--tag home` with no command word filters the same as `list --tag home`; bare `--tag` exits 1.
- `tags` prints the lines in the expected order; `tags` on an empty store and on a store with only untagged todos prints nothing and exits 0.
- `add --tag home` with no text, and `add "   " --tag home`, each give exit code 1, `error: todo text is required` on stderr, and an unchanged file.
- Bare `add` with no arguments still exits 0 and stores an empty text (Q5 non-regression).
- `add a --tag` and `add a --tag --tag b` give exit code 1 with `error: --tag needs a value`.
- `add -- --tag is literal` stores the text `--tag is literal` with no tags.
- `list --tag "a,b"` on an empty store exits 1 with `invalid tag`; `list --tag nomatch --tag "a b"` on a store with todos exits 1.
- `list` with no `--tag` on a legacy file prints exactly what it prints today.

## Docs

- `README.md`: change the usage line (`README.md:2`) to include `tags`, and add a few lines of examples for `add … --tag`, `list --tag`, `tags` and the `--` terminator. Add one sentence saying tags are lowercased and may not contain spaces or commas, and that older todo files load unchanged. Add one sentence saying a standalone `--` in `add` arguments is now an option terminator and is dropped from the text (only the first one).
- No ADR. The repo has no `docs/adr`, and this is one optional field. (That is my opinion. If the owner wants ADRs, the content would be §1 together with the reasoning for not using `parseArgs` in §4.)

## Risks and open questions

**Risks**

- **Duplicate ids** (existing, `src/store.js:15` together with `29-31`): after an `rm`, a new todo can reuse an id. Tags make it no worse, but `list --tag` output could show two todos with the same number. Fixing it, for example with `max(id)+1`, is out of scope. I suggest it as a separate change.
- **Lowercasing is lossy**: if the owner later wants tags kept as typed, existing stored tags will already be lowercase. That is why Q1 must be answered before step 1.
- **New errors**: the CLI gains error exits (empty text with tags, bad tag, `--tag` with no value) where today it silently accepts everything. Only invocations that contain `--tag` (or `--tag=…`) are affected.
- **Anyone who already has `--tag` inside todo text** (unlikely): after this change those words are parsed as a tag. The `--` terminator is the escape hatch, and the README documents it.
- **Standalone `--` in todo text changes meaning**: today `add call mom -- urgent` stores `call mom -- urgent` (`src/cli.js:5`). After this change the first `--` is dropped, so it stores `call mom urgent`. This affects invocations without `--tag` too. Later `--` words are kept, so `add -- call mom -- urgent` stores the old text. Documented in the README.
- **Bare `--tag` as a command word**: today `node src/cli.js --tag home` prints every todo; after this change it filters. Same as `list --tag home`, which is the intent.
- **Output format** of `tags` and of tagged `list` lines will be relied on by anyone scripting against them. Q6, Q7 and Q8 settle this before steps 1 and 3.

**Open questions**: see `questions.md`. Q1 to Q8 each come with a recommended answer that this plan assumes. None of them blocks the plan.

## Phased rollout

1. **Store: data format and helpers** (S). Add `tagsOf`, `normalizeTag`, `normalizeTags`, `filterByTag`, `tagCounts` and `splitTagArgs` to `src/store.js`, and change `add(text, tags = [])`. Extend `test/store.test.js`, including the legacy-load tests. No dependencies. Q1, Q2, Q4 and Q7 must be answered before this step.
2. **CLI: `add --tag` and error handling** (S). Depends on 1. Imports `splitTagArgs` from `./store.js`. Q5 must be answered before this step.
3. **CLI: `list --tag` (including the no-command-word case), the `tags` command, and the tag display in list lines** (S). Depends on 1. It can run in parallel with step 2, but both edit `src/cli.js`, so merge one after the other. Q3, Q6 and Q8 must be answered before this step.
4. **CLI tests, `test/cli.test.js`** (S). Depends on 2 and 3. The cases can be written ahead of time.
5. **README** (XS). Can be written in parallel with steps 2 to 4 once the design is fixed. Finish it after step 3 so it matches the final output.
