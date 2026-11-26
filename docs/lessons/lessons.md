# Lessons

- 2026-02-05 — [cap parallel agent runs; prefer inline personas](2026-02-05-cap-parallel-runs-prefer-inline-personas.md) — the local model runs 2 agent processes at most, so check the cap before porting a fan-out methodology.

- 2026-08-07 — [keyframe-only styling vanishes when motion is reduced](2026-08-07-keyframe-only-styling-vanishes-when-motion-is-reduced.md) — animated properties need their idle value in a base rule too, or `prefers-reduced-motion` strips them to defaults.

- 2026-08-06 — [gitignored docs swallow shipped examples](2026-08-06-gitignored-docs-swallow-shipped-examples.md) — `/docs` is ignored here; distributable examples belong in `examples/`, confirm with `git status`.
- 2026-08-06 — [append assumes a trailing newline](2026-08-06-append-assumes-a-trailing-newline.md) — `>>` onto a file with no final newline fuses two rules into one; rewrite instead, then verify the rule.
- 2026-08-06 — [key intake rules to signals, not modes](2026-08-06-key-intake-rules-to-signals-not-modes.md) — a contract for a structured input must fire on signals in the document, or the path silently stops accepting unstructured input.
- 2026-10-30 — [force the merge side, don't trust the conflict list](2026-10-30-force-merge-side-dont-trust-conflict-list.md) — files that auto-merge silently blend both sides; `git checkout <side> -- <path>` then prove with `git diff --cached <side> -- <path>`.
- 2026-10-30 — [`git add -A <dir>` sweeps the user's untracked files](2026-10-30-git-add-all-sweeps-untracked-user-files.md) — the `??` lines disappearing reads as clean, not captured; stage explicit paths and check `git diff --cached --name-status`.
- 2026-10-30 — [a failed edit call tells you nothing about what landed](2026-10-30-failed-multi-edit-applies-none.md) — a bad `oldText` rejects all entries, a transport error can land the write; re-read first.
- 2026-10-30 — [a test host must route from the action it just got](2026-10-30-test-host-routes-from-the-last-action.md) — answering a cached action shifts every later step and reads like a routing bug; thread the current action forward and assert on it.

- 2026-10-31 — [a multi-round fixture must vary the artifact](2026-10-31-multi-round-fixtures-must-vary-the-artifact.md) — the driver rejects a handoff identical to the one it consumed, so a copied fixture fails as "stale input" one step from the real bug.
- 2026-10-31 — [new strings go in `contract.mjs`, not the module needing them](2026-10-31-new-strings-go-in-contract-not-the-module.md) — the purity check flags any literal duplicating a contract value, field keys and verbs included.
- 2026-10-31 — [a failing new test is usually the scenario](2026-10-31-a-failing-new-test-is-usually-the-scenario.md) — a fixture written from memory and a helper parked at the wrong stage both failed as the very bug the test was catching.
- 2026-10-31 — [an absence grep needs `-e` and a status check](2026-10-31-absence-greps-need-e-and-a-status-check.md) — extra patterns become filenames and a broken search looks like a clean tree; escape dots, use `-e`, prove the grep can fail.
- 2026-10-31 — [a spawned child inherits the parent's `$PWD`](2026-10-31-a-spawned-child-inherits-the-parent-pwd.md) — resolve project paths from `process.cwd()`, install paths from `import.meta.url`; never from `PWD`.
- 2026-10-31 — [a health check cannot import what it checks](2026-10-31-a-health-check-cannot-import-what-it-checks.md) — a missing module kills the process before `doctor` runs, so assert that failure on exit code and stderr.
- 2026-10-31 — [read what the agent declared, not what looks like a problem](2026-10-31-read-what-the-agent-declared-not-what-looks-like-a-problem.md) — a `file:line` heuristic turned a clean review's test notes into open findings; gate on declared fields, heuristics only as fallback.
- 2026-10-31 — [an abstention must not be reported as a wrong answer](2026-10-31-an-abstention-must-not-be-reported-as-a-wrong-answer.md) — refusal needs its own flag in the return value, or the log blames the policy for inventing an option it never chose.
- 2026-10-31 — [a spec example must satisfy its own contract](2026-10-31-a-spec-example-must-satisfy-its-own-contract.md) — the planner's own handoff example omitted required fields, so a live run rejected it; fixtures copy the module, not the prose.
- 2026-10-31 — [static greps cannot accept a shell loop](2026-10-31-static-greps-cannot-accept-a-shell-loop.md) — nightly `next` calls omitted `--run`, every grep still passed; check argv legality or run the wrapper, and verify counts/line numbers before filing a finding.
- 2026-11-12 — [a recovery command must be run verbatim, not written](2026-11-12-a-recovery-command-must-be-run-verbatim.md) — the v1-state `escape` named a form the CLI rejects; execute what you emit.
- 2026-11-26 — [a length target is a per-section budget](2026-11-26-length-target-is-a-per-section-budget.md) — cutting a README to a line goal means relocating whole sections first; prose tightening alone bought 15%.
- 2026-11-26 — [a sed replacement must re-emit what it consumed](2026-11-26-sed-replacement-must-reemit-consumed-parens.md) — `](\1@g` dropped closing parens, 14 links broke silently; re-check by parsing targets, not by reading the diff.
