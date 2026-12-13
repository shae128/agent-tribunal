# Owner questions

Business decisions for the human. Agents never answer these.

### Q1 [open] Where should the implementation worktree live by default?
- Recommended: a sibling folder next to the repo, `<repo-parent>/<repo-name>.tribunal/<repo-name>-<topic>`, overridable with `implement.worktreeDir` in user config.
- Before: step 1
- Blocks plan: no
- Answer:

### Q2 [open] Which agent should be the default developer when none is named?
- Recommended: the agent that was the planner for this topic (`self` stays `self`).
- Before: step 1
- Blocks plan: no
- Answer:

### Q3 [open] If the project's tests already fail before implementation starts, should tribunal refuse to start?
- Recommended: yes, refuse by default; allow --allow-failing-baseline, with tests then reported but not gating.
- Before: step 2
- Blocks plan: no
- Answer:

### Q4 [open] Should tribunal push the branch or open a pull request when implementation ends?
- Recommended: no in this version; it prints the merge and push commands and the user runs them. An opt-in --push / --pr can come later.
- Before: step 4
- Blocks plan: no
- Answer:

### Q5 [open] May a repository's .tribunal.json set the setup and test commands that tribunal runs?
- Recommended: yes, since the repo's own test script already runs repo code; tribunal prints each command and its source before the first run. The worktree location stays user-config only.
- Before: step 1
- Blocks plan: no
- Answer:
