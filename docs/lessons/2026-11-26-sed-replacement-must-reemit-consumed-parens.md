# A sed replacement must re-emit what its pattern consumed

2026-11-26 — moving docs into `docs/unreleased/`

## What happened

Rewriting relative markdown links with `sed -E 's@\]\(docs/(install-[a-z]+\.md)\)@](\1@g'`. The
pattern consumed the closing `)` but the replacement wrote `](target` without it. 14 links in one file
lost their closing paren, so the rendered text swallowed the rest of the sentence. A follow-up sed
"fix" then matched only whole `](…)` links and could not see the broken ones.

## Rule

- Whatever the pattern consumes, the replacement re-emits: `s@](old/path)@](new/path)@` — parens are
  characters, not syntax.
- After any bulk link or syntax rewrite, **re-check by parsing, not by eyeballing**: extract every
  `](target)` and test each target exists. A missing `)` shows up as a nonexistent path, not as a
  diff line you would notice.
- Prefer a small script over chained seds when the rewrite is path-dependent (depth changed): two
  chained rules here produced `../x.md.)` and a path missing `.md`.
