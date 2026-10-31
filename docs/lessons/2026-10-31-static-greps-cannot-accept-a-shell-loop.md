---
date: 2026-10-31
tags: [testing, acceptance, nightly, shell, driver]
---

# Static greps cannot accept a shell loop

`scripts/nightly/nightly-forge.sh` drives the pipeline with a loop: `start`, read the one JSON
action, perform it, call `next`. AC-P4-10 (`p4_nightly_thin_runner`) accepts that file with
`assert.match(nightly, /forge-driver\.mjs/)` plus absence greps. Every check passes while the
loop is broken: the `next` calls at `:344` and `:358` carry no `--run <dir>`, and the CLI answers
`{"action":"error","error":"next requires --run <dir>"}` with exit 1. Each story would die after
its first agent.

## Rule

- A wrapper that *calls* the driver is accepted by running it against a stub driver, not by
  matching its text. Feed the real action shapes, assert the loop reaches `done`.
- The cheap half, landed: a scenario that parses the wrapper for every `"$driver" <verb>` and asserts
  the verb's required flags (`p4_nightly_argv_contract`). Static, but it checks legality against the
  CLI's contract instead of presence of a filename. Prove a gate like this by mutation — remove
  `--run` and confirm the scenario fails, or it may be green for the wrong reason.
- Absence and shape greps prove what the file does not contain. They say nothing about whether
  the calls it does make are legal for the CLI being called.
- Same trap in the design's own acceptance grep: a host-flag search limited to `*.md` and
  `*.mjs` leaves `*.sh` unscanned, so "no host CLI flags anywhere" was true only for the
  extensions it looked at.

## Also from this review: verify the specifics before filing a finding

Three details in the first write-up were wrong, all caught by re-reading the source before
implementation: "three `next` calls" (there were two); "design's YAML front-matter fallback is
unimplemented" (the plan never asked for YAML — the design sentence was the stale artifact, and the
fenced fallback does exist); "73 scenarios" versus the test plan's 69 (both numbers were counts of
different things, planned ids versus landed test names).

- Quote a line number, a count, or a promise from a document only after reading the line again in
  the file you are filing it against. A finding with a wrong detail is argued with on the detail, and
  the real defect underneath loses attention.

## What finally covered it

`p4_nightly_loop_reaches_done` runs the real `nightly-forge.sh` in a throwaway git repo: the script
derives its repo root from its own location, so copying it into a fixture repo is enough. Two stubs do
the rest — a driver that logs every argv and replays a scripted action list, and a host that commits.
Both tests went red when `--run` was deleted, which is the check that says the test is about the bug.

- A shell wrapper is testable without a live host when its only outside contacts are a binary name and
  a path: `CLAUDE_BIN`, `NODE_BIN`, `WORKTREE_BASE` and `LOCK_FILE` as env overrides turn the harness
  into a fixture.
