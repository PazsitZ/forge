# Lessons

- 2026-08-07 — [keyframe-only styling vanishes when motion is reduced](2026-08-07-keyframe-only-styling-vanishes-when-motion-is-reduced.md) — animated properties need their idle value in a base rule too, or `prefers-reduced-motion` strips them to defaults.

- 2026-08-06 — [gitignored docs swallow shipped examples](2026-08-06-gitignored-docs-swallow-shipped-examples.md) — `/docs` is ignored here; distributable examples belong in `examples/`, confirm with `git status`.
- 2026-08-06 — [append assumes a trailing newline](2026-08-06-append-assumes-a-trailing-newline.md) — `>>` onto a file with no final newline fuses two rules into one; rewrite instead, then verify the rule.
- 2026-08-06 — [key intake rules to signals, not modes](2026-08-06-key-intake-rules-to-signals-not-modes.md) — a contract for a structured input must fire on signals in the document, or the path silently stops accepting unstructured input.
- 2026-10-30 — [force the merge side, don't trust the conflict list](2026-10-30-force-merge-side-dont-trust-conflict-list.md) — files that auto-merge silently blend both sides; `git checkout <side> -- <path>` then prove with `git diff --cached <side> -- <path>`.
- 2026-10-30 — [`git add -A <dir>` sweeps the user's untracked files](2026-10-30-git-add-all-sweeps-untracked-user-files.md) — the `??` lines disappearing reads as clean, not captured; stage explicit paths and check `git diff --cached --name-status`.
- 2026-10-30 — [a failed multi-edit call applies none of its edits](2026-10-30-failed-multi-edit-applies-none.md) — the error names one index, the rejection covers all; re-read the file before reasoning about behavior.
- 2026-10-30 — [a test host must route from the action it just got](2026-10-30-test-host-routes-from-the-last-action.md) — answering a cached action shifts every later step and reads like a routing bug; thread the current action forward and assert on it.

- 2026-10-31 — [a multi-round fixture must vary the artifact](2026-10-31-multi-round-fixtures-must-vary-the-artifact.md) — the driver rejects a handoff identical to the one it consumed, so a copied fixture fails as "stale input" one step from the real bug.
- 2026-10-31 — [new strings go in `contract.mjs`, not the module needing them](2026-10-31-new-strings-go-in-contract-not-the-module.md) — the purity check flags any literal duplicating a contract value, field keys and verbs included.
- 2026-10-31 — [an absence grep needs `-e` and a status check](2026-10-31-absence-greps-need-e-and-a-status-check.md) — extra patterns become filenames and a broken search looks like a clean tree; escape dots, use `-e`, prove the grep can fail.
- 2026-10-31 — [a spawned child inherits the parent's `$PWD`](2026-10-31-a-spawned-child-inherits-the-parent-pwd.md) — resolve project paths from `process.cwd()`, install paths from `import.meta.url`; never from `PWD`.
- 2026-10-31 — [a health check cannot import what it checks](2026-10-31-a-health-check-cannot-import-what-it-checks.md) — a missing module kills the process before `doctor` runs, so assert that failure on exit code and stderr.
