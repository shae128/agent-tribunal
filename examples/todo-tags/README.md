# Example: adding tags to a todo CLI

A real, unedited `tribunal` run. **Claude Code** planned, **Antigravity** reviewed and **Codex** confirmed the
final "go". It took about 9 minutes.

- `toy-app/`: the code the agents read (a tiny todo CLI, before the change).
- `plan/`: everything the run wrote. In a real repo this folder is `docs/plans/tags/`, so the
  `file:line` references in the reviews point there.

## Read it in this order

| # | File | What you will see |
|:-:|---|---|
| 1 | [brief.md](plan/brief.md) | The one-line request the run started from |
| 2 | [review-1.md](plan/review-1.md) | Antigravity's review of plan revision 1: **revise**, 2 major and 6 minor findings, each with evidence |
| 3 | [decisions.md](plan/decisions.md) | Claude's verdict on every finding (here it accepted all of them), with what it changed |
| 4 | [review-2.md](plan/review-2.md) | The second review: both majors confirmed fixed, verdict **go** |
| 5 | [plan.md](plan/plan.md) | The approved plan, revision 2 |
| 6 | [questions.md](plan/questions.md) | 8 business decisions left for the owner, each with a recommended answer |

## A finding worth looking at

Review 1 caught that a plain object used to count tags breaks on tags named `constructor` or `__proto__`. The
planner had not considered that, the plan now requires a `Map`, and a test covers it. That is the point of an
independent reviewer: a second agent, reading the same code in its own session, finds what the first missed.

## The command

```bash
tribunal init tags --brief-text "Add tags to todos (add 'buy milk' --tag home --tag errands), a 'list --tag X' filter, and a 'tags' command that lists tags with counts. Existing todo files written by the current version must keep loading unchanged. Keep zero dependencies."
tribunal run tags --planner claude --reviewer agy --arbiter codex --confirm-go --max-rounds 3
```
