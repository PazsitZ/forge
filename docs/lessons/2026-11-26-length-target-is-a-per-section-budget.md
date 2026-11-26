# A length target is a per-section budget, not a total

2026-11-26 — README restructure (forge)

## What happened

Task: restructure `README.md` (531 lines) to ~250 lines, "no content lost, relocated". First draft
came out at 445 lines — the framing sections were new and correct, but every existing section had
been retightened in place rather than relocated. Prose tightening alone bought ~15%.

## Why

The heavy content in that README was structurally relocatable, not compressible: three host install
file-trees (~110 lines), the repository-layout dump (~60), and the docs-writer's grading tables.
Squeezing their wording keeps the line count roughly flat because the facts, tables and code blocks
are the length.

## Rule

When a doc has a length target, agree **which whole sections move out** and budget each remaining
section in lines *before* drafting. Compress-first misses the target and reads flattened. Relocate
the reference material into `docs/`, link it, and let the top-level doc keep only what a first-time
reader needs on screen one.
