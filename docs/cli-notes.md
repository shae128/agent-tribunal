# Headless CLI notes (checked 2026-12-12, macOS)

Versions: Claude Code 2.1.332, codex-cli 0.177.3, Antigravity CLI (`agy`) 1.5.24, Node 26.

Each was run on a tiny prompt in a scratch git repo ("read a.txt, reply with it uppercased"), then asked to
write a file to test whether the read-only mode actually blocks writes.

## Claude Code (`claude`)

| Need | How | Checked |
|---|---|---|
| Headless | `claude -p` | yes |
| Long prompt | stdin (`printf … \| claude -p`) | yes |
| Output | `--output-format json` → one object, answer in `.result`, failure in `.is_error` | yes |
| Read-only | `--permission-mode plan` plus `--tools "Read,Grep,Glob"` (no Bash, no Edit/Write) | yes |
| Structured output | `--json-schema` | not used |
| Timeout | none built in: the caller kills the process | — |
| No session files | `--no-session-persistence` | yes |
| Model | `--model` | — |

Cost note: a trivial call cost about $0.60 because the user's CLAUDE.md, plugins and MCP servers are loaded
into every call. `--bare` avoids that but only works with an API key, so it is opt-in (`extraArgs`).

## Codex (`codex exec`)

| Need | How | Checked |
|---|---|---|
| Headless | `codex exec` | yes |
| Long prompt | stdin with `-` as the prompt | yes |
| Output | `-o <file>` writes the last message to a file (clean); stdout also has it, stderr has the log | yes |
| Read-only | `--sandbox read-only`: a shell write (`echo > d.txt`) was denied | yes |
| Outside a repo | `--skip-git-repo-check` | yes |
| No session files | `--ephemeral` | yes |
| Structured output | `--output-schema <file>` | not used |
| Timeout | none built in: the caller kills the process | — |
| Model | `-m` | — |

## Antigravity CLI (`agy`)

| Need | How | Checked |
|---|---|---|
| Headless | `agy -p="<prompt>"` (the flag takes a value; `-p` followed by another flag is an error) | yes |
| Long prompt | **no stdin**: `-p -` is taken literally and an empty `-p=` is an error. Pass a short prompt that points to a prompt file, plus `--add-dir` for that file's folder | yes |
| Output | `--output-format json` → `{status: "SUCCESS"\|"ERROR", response, error, usage, conversation_id}` | yes |
| Timeout | `--print-timeout 600s` | yes |
| `--mode plan` | **unsuitable**: it writes its own `implementation_plan.md` into `~/.gemini/…/brain/` and asks for approval instead of answering | yes |
| Default mode | **writes freely** in print mode (both `write_file` and shell) when the folder is trusted | yes |
| `--sandbox` | does **not** stop writes inside the workspace | yes |
| Deny rules | `--settings '{"permissions":{"deny":["write_file(*)","write_file(/)","command(*)"]}}'` blocks file writes and all shell commands. Deny wins over allow, so a read-only allowlist (`command(git log)`) cannot be combined with `command(*)` | yes |
| Without shell | it can read files but cannot list folders or grep: too weak for a code reviewer | yes |

Conclusion for `agy` in read-only roles: deny `write_file` (keeps the honest path clean), keep the shell for
reading, and run it in a **disposable snapshot worktree** so a stray shell write cannot touch the user's
checkout. The core checks the snapshot for changes afterwards and reports them.

## Write mode (the developer in `tribunal implement`)

| CLI | Flags | What it can do headless |
|---|---|---|
| claude | `--permission-mode acceptEdits` | edits files; shell commands need a permission it cannot ask for, so it does not run tests (tribunal runs them) |
| codex | `--sandbox workspace-write` | edits and runs commands inside the working directory; no network by default |
| agy | `--mode accept-edits` | edits and runs shell commands freely |

Tool allow-lists (`--allowedTools` and the like) stay refused in `extraArgs`, so a repo cannot widen them.

## Project rule files (checked 2026-12-13)

A scratch repo held `AGENTS.md`, `CLAUDE.md` and `GEMINI.md`, each with a different codeword; each CLI was asked,
headless and without tools, which codewords it had been given.

| CLI | Loads by itself |
|---|---|
| claude | `CLAUDE.md` (plus the user's `~/.claude/CLAUDE.md`). Not loaded when the repo sits in the system temp folder |
| codex | `AGENTS.md` |
| agy | `AGENTS.md` and `GEMINI.md` |

So every tribunal prompt names all of them and tells the agent to read the ones its CLI did not load.

## Seen in the end-to-end dry run

- `agy` as reviewer, first attempt of both rounds: `status: SUCCESS` with an empty `response` and
  `denied_actions: [read_file]` (stderr: a tool needed a permission headless mode cannot prompt for). The retry
  worked both times. It could not be reproduced in isolation, and agy's log does not name the denied path. Since
  then the read-only settings also `allow` `read_file(*)` and `read_file(/)`, and the adapter treats an empty
  answer (with or without denials) as a failed call, so the retry note names the cause.
- agy updated itself from 1.5.24 to 1.5.30 during the session; nothing in the adapter had to change.

## Second end-to-end run, after the fix (agy 1.5.30, codex 0.177.3, claude 2.1.332)

- Headless run, planner `claude`, reviewer `agy`, arbiter `codex` with `--confirm-go`: approved after 2 reviews
  in 9m17s. Both agy reviews answered on the first attempt (`status: SUCCESS`, `denied_actions: null`), nothing
  changed in the snapshot worktrees. Claude cost about $0.67 for its two planner calls; codex confirmed in 13 s.
- `self` planner run (the calling agent writes the plan), reviewer `codex`, arbiter `agy`: agy ruled on a
  dispute (1m44s) and at the round cap (1m41s), both on the first attempt. Codex reviews took about 30 s each.
- Four agy calls in a row with no empty answers. The earlier failure did not come back, but since it was never
  reproduced in isolation, the empty-answer check and the retry stay.

