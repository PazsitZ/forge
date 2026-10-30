---
name: append-assumes-a-trailing-newline
date: 2026-08-06
type: mistake
---

# `>>` fuses lines when the target has no trailing newline

**Rule:** do not append to a line-oriented config file with `>>` without knowing it ends in a
newline. Read it, or write the whole file, or prepend `\n` — for `.gitignore`, `.env`,
`requirements.txt`, `hosts`, any file where one line is one rule.

**Why:** appending `__pycache__/` to a `.gitignore` whose last line was `/docs` produced
`/docs__pycache__/` — a single rule matching nothing. It did not fail; it silently disabled the
`/docs` ignore, and a previously-ignored tree appeared as untracked. The damage is invisible in the
appended text and only shows up in behaviour somewhere else.

**How to apply:** prefer rewriting the file with its full intended content over appending to it.
When appending is right, check the last byte first. Afterwards, verify the *rule* rather than the
text — `git check-ignore -v <path>` for ignore files — because the file can look correct at a glance
while the merged line means something entirely different.
