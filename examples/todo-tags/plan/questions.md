# Owner questions

Business decisions for the human. Agents never answer these.

### Q1 [open] Should tags be case-insensitive, meaning stored lowercased so `Home` and `home` are the same tag?
- Recommended: Yes. Lowercase on input, for both stored tags and `list --tag` queries.
- Before: step 1
- Blocks plan: no
- Answer: 

### Q2 [open] Which characters are allowed in a tag?
- Recommended: Any non-empty text after trimming, except whitespace and commas. Commas are reserved for a possible future `--tag a,b` form.
- Before: step 1
- Blocks plan: no
- Answer: 

### Q3 [open] When `list` gets more than one `--tag`, should a todo need all of the tags (AND) or any of them (OR)?
- Recommended: AND. `list --tag home --tag errands` shows only todos that have both tags.
- Before: step 3
- Blocks plan: no
- Answer: 

### Q4 [open] Should completed todos count in `tags` and show up in `list --tag`?
- Recommended: Yes, both. This matches `list`, which shows done todos today.
- Before: step 1
- Blocks plan: no
- Answer: 

### Q5 [open] Should `add --tag home` with no todo text be an error?
- Recommended: Yes. Exit with code 1 and print a message. Whitespace-only text with tags counts as no text. A bare `add` with no arguments keeps today's behavior (it stores an empty todo).
- Before: step 2
- Blocks plan: no
- Answer: 

### Q6 [open] Should `list` show each todo's tags, and in what format?
- Recommended: Yes. Append ` #tag1 #tag2` after the text for tagged todos. Untagged lines stay exactly as they are today.
- Before: step 3
- Blocks plan: no
- Answer: 

### Q7 [open] In what order should `tags` list the tags?
- Recommended: By count, highest first, then by tag name ascending in plain code-point order, so the order is the same on every machine.
- Before: step 1
- Blocks plan: no
- Answer: 

### Q8 [open] What line format should `tags` print, and what should it print when no tags exist?
- Recommended: One `<tag> <count>` line per tag (for example `home 2`). When no tags exist, print nothing and exit 0, the same as `list` on an empty store.
- Before: step 3
- Blocks plan: no
- Answer: 
