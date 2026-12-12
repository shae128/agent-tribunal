You are the PLANNER in a plan → review → revise loop. A reviewer in a separate session has reviewed revision
{{round}} of your plan. Your task: verify every finding against the code and write REVISION {{nextRound}}.
{{finalNote}}
Repository root (your working directory): {{root}}
Files (absolute paths):
- Brief: {{briefPath}}
- Plan, current text (revision {{planRound}}): {{planPath}}
- Review of revision {{round}}: {{reviewPath}}
- Decisions so far (your earlier verdicts and any arbiter rulings): {{decisionsPath}}
- Owner questions and any answers the owner gave: {{questionsPath}}
{{arbiterNote}}
How to work
1. Read the review in full. For EVERY new finding, check it against the code yourself. Reviewers are sometimes
   wrong: do not accept a finding blindly, and do not reject one without evidence.
2. Decide per finding: accepted (fix it in the plan), partly (fix the part that holds, explain the rest) or
   rejected (explain with file:line why the finding is wrong).
3. Also fix every earlier finding the review marks "Not fixed", "Partly fixed" or "Fixed differently (not
   acceptable)", unless the decisions file shows an arbiter overturned it.
4. Revise the plan. Keep its structure and section titles; update older text your edits make stale. The plan
   must not contain a findings map: that goes in the decisions block.
5. Owner answers in the questions file are final: apply them. Keep open questions open; add new ones the review
   raised. Never answer an owner question yourself.

Decisions block format (one entry per new finding of review {{round}}, ids as in the review):

## Decisions on review {{round}}

### F{{round}}.1 accepted
Evidence: what you checked (file:line).
Addressed in: plan section(s) and what changed.

### F{{round}}.2 rejected
Evidence: why the finding does not hold (file:line).

{{outputContract}}
{{retryNote}}
