# Review Highlight — attention ranking for the forge pipeline

**Status: design agreed, not implemented.** Written as a change record so the decision set survives the session that produced it. Implementation spec: [`docs/todo/review-highlight-stage-design.md`](../todo/review-highlight-stage-design.md).

## Context

`docs/todo/AI-vibecode-restric-guide.md` §8 defines a rule with no mechanism behind it: *blast radius, not diff size, defines the human-read list* — anything touching a tenancy filter, anything touching the guards themselves, anything destructive or schema-changing. The gate ladder lists it as the `Human read` rung (`:132`), running "before merge", blocking only by judgment. Investigation found nothing in the repo producing that list:

- `.githooks/pre-push` runs pytest, ruff, mypy, import-linter and the lint ratchet. No hook or script flags a diff as *belonging on* the always-read list.
- `MODULE.md`'s `Used by` sections enumerate call sites — impact, not priority. A three-line `user_id` filter change and a 300-line refactor carry the same weight.
- The nightly morning report ranks by story order. `docs/nightly/README.md` §"Reviewing the morning after" surfaces an executive summary, a deterministic table, and "Decisions needing your attention" — what autopilot *guessed*, never what is dangerous to skim.
- `qa-reviewer` ranks code *quality*, and its output is a parsed contract: the autopilot gate reads `overall:` from `## summary`, the test-writer reads `needs-deeper-look` per file (`.pi/agents/qa-reviewer.md:100,150-152`). Neither is a review-priority signal.

The gap is worst exactly where attention is scarcest: the 02:00 unattended runs, read in one pass over coffee.

Three constraints shaped the shape. The detector must be deterministic, because guide §4 says keep counts outside anything that can miscount confidently. The orchestrator must stay a router, because `.pi/prompts/forge.md` opens with an identity block forbidding it from doing anything but invoking agents. And the artifact must be falsifiable, because a guard that silently stops firing is the bug this project already documented — an untracked hook flag that quietly no-op'd for twelve commits.

## What changes

### `.claude/hooks/review-sensitivity.json` *(new, untracked)*

Human-editable policy, seeded from §8's three families. Untracked by decision (D4, D5) — it sits beside `tool-guard-patterns.json` so the two lists describing "what is irreplaceable here" stay one edit apart, at the cost recorded in *Accepted deviations*.

```json
{
  "version": 1,
  "noise": ["SYMBOLS.json", ".build_docs_cache.json", ".build_index_cache.json", "**/MODULE.md", "docs/code/**"],
  "entries": [
    {
      "id": "isolation-filter",
      "tier": "must-read",
      "paths": ["orchestrator/storage/filters.py", "orchestrator/storage/query.py"],
      "hunks": ["\\buser_id\\b", "\\bWHERE\\b"],
      "reason": "per-user isolation is non-negotiable",
      "check": "every query branch still filters user_id"
    }
  ]
}
```

`paths` match changed files, `hunks` match added and removed lines — including inside files nobody listed, which is the only non-model way to catch a boundary moving. `check` is the question printed next to the hit; it turns "this path is sensitive" into something a human can act on.

Seed paths: `orchestrator/storage/{filters,query,vault,audit}.py`, `orchestrator/ingestion/redact.py`, `orchestrator/core/{config,policy,distillation}.py`, `orchestrator/config/**`, `.githooks/**`, `.claude/hooks/**`, `scripts/nightly/**`, `docker-compose.yml`. Seed global hunk regexes: `user_id`, `WHERE`, `atomic_write\(`, `DROP|DELETE FROM|TRUNCATE`, `--no-verify`, `redact|PII|rehydrate`, `collections/`.

`noise` forces generated artifacts silent regardless of match — but still counted. The evidence is in `docs/nightly/reports/2026-08-08/012-timeline-timestamps.diff.md`, whose first hunk is `.build_index_cache.json`; a stray `collection` string inside a rebuilt JSON blob would otherwise produce a bogus must-read on night one and cost the list its credibility.

### `.claude/scripts/review-highlight.mjs` *(new, untracked)*

Node 22, no dependencies. The whole deterministic half.

```
node .claude/scripts/review-highlight.mjs --run-dir docs/workflow/run-{ts} [--base master]
node .claude/scripts/review-highlight.mjs --diff-file data/logs-nightly/<date>/<id>.diff --json-out …
```

Three input modes. `committed` walks `master...HEAD` when the branch is ahead; `worktree` falls back to `git diff HEAD` plus untracked files, because interactive `/forge` has no commit step (autopilot commits per stage, `forge-legacy-autopilot.md:144,221,252`) so the tree is usually dirty. `diff-file` parses a captured unified diff with no git at all — that is how report-time reconciliation (below) reads a text artifact rather than a repository state. Mode is auto-detected for the first two and reported in the output either way.

Writes `review-detect.json` **and** `review-highlight.md`, prints a human stats block to stdout. Exit `0` no hits, `3` one or more hits, `1` genuine failure. Advisory stage: a failure is recorded, the pipeline continues. Caps mirroring `report.py:44` (`MAX_DIFF_LINES = 4000`): 20 excerpt lines per hit, 150 hits.

Missing or unreadable policy is **fail-open** — 0 hits, a visible warning, `"policy": {"status": "missing"}` in the JSON — and the report-time line below is what contains that choice.

```json
{
  "version": 1,
  "mode": "committed | worktree | diff-file",
  "base": "master",
  "diffstat": "14 files changed, +320/-45",
  "policy": { "status": "ok | missing", "path": ".claude/hooks/review-sensitivity.json", "entries": 18 },
  "hits": [
    { "file": "orchestrator/storage/filters.py", "lines": [88, 92], "tier": "must-read",
      "trigger": { "id": "isolation-filter", "kind": "path | hunk", "pattern": "user_id" },
      "reason": "…", "check": "…", "excerpt_start": 80, "excerpt_end": 96 }
  ],
  "non_hits": ["docs/…", "tests/…"],
  "counts": { "must_read": 2, "worth_a_look": 1, "files": 14 }
}
```

### `.pi/agents/highlight-detector.md` + `.claude/agents/highlight-detector.md` *(new)*

About fifteen lines. `model: llama-swap/fast`, `tools: bash` scoped to that one script. Runs it, returns the exit code and the stats block, writes nothing itself.

This agent exists so detection costs almost nothing and so the orchestrator never touches a command. `researcher` would have been free — it already has `bash` on `llama-swap/fast` — but its contract bans running anything that writes (`.pi/agents/researcher.md:44`), and that ban is load-bearing for planner and coder. Loosening a shared guard to save one call is the trade this design refuses.

### `.pi/agents/review-highlight.md` + `.claude/agents/review-highlight.md` *(new)*

`model: llama-swap/planner-flash`, `tools: read, write` — **no Bash**, since detection moved out. Input: `review-detect.json` plus the full current content of hit files only, never the non-hit files. Full files, not hunks-with-context, because a boundary move shows as a guard becoming unreachable three lines above the hunk.

Writes `review-highlight.md` over the detector's stub:

```markdown
# review-highlight @ {ISO-timestamp}
status: generated
complexity: high
diffstat: 14 files changed, +320/-45
counts: must-read 2, worth-a-look 1

## must-read
- [ ] `orchestrator/storage/filters.py:88-96` — isolation-filter (path) + `user_id` (hunk)
  promoted: no
  > the early return above line 88 now skips the tenancy clause for calendar rows
  ```python
  ≤20 lines
  ```

## worth-a-look
…

## not highlighted
11 files — docs, tests, prompt edits: `docs/…`, `tests/…`

## waivers
unchecked: 2
```

Tiers are `must-read | worth-a-look | silent`, **advisory only** — never `overall:`, never dispatcher routing, never pre-push. Blocking would contradict the rung's own label and train `RAZ_SKIP_GATE=1` at 23:00, the habit the guide warns against. The agent may **promote** a tier and never demote one: the script's tier is a floor, because demotion is exactly the confident miscount the guide refuses to delegate. Advisory-only also means the agent's verdict cannot flip any existing pipeline outcome.

`status` is one of `not-generated` (written by the detector, still standing after a skip or a non-run), `generated`, `error`. Links inside are plain repo-relative `path:line`; links into the nightly diff page are added by `report.py`, because the artifact is written mid-run when no page exists and interactive runs never get one.

### `.pi/agents/planner.md` + `.claude/agents/planner.md` *(modified)*

Add `complexity: low | medium | high` and a one-line reason to both the handoff JSON and `## handoff-payload`. The planner is the only author holding the context; the dispatcher ignores unknown keys, so nothing downstream breaks. Stats alone invert §8 — a 5-line tenancy change reads as "small, skip".

### `.pi/agents/dispatcher.md` + `.claude/agents/dispatcher.md` *(modified)*

Add `review-highlight` to the `next` enum (`dispatcher.md:41`). No routing-logic change: the available-agent list is passed in by the calling prompt.

### `.pi/prompts/forge.md` *(modified)*

New **Stage 4b — Highlight**, between test-writer and docs-writer. Code and tests are final; the coder retry loops are still open, so a bad finding can still be routed back rather than only reported.

1. Read `complexity` from `planner.md` and change size from `coder.md` (`files_touched`). Reads only.
2. Invoke `highlight-detector`. It reports exit code and stats; the script already wrote both artifact files.
3. Dispatcher decides. **Force rule:** ≥1 must-read or `complexity: high` → run the stage and say so, no ask. Otherwise ask `generate review highlight? [y/N]` with diffstat, complexity, and the hit list attached.
4. `y` → invoke `review-highlight` to annotate. `n` → nothing happens; the detector's `not-generated` stub stands, at zero token cost.
5. Final Summary gains `highlight: … (2 must-read, unannotated|annotated)`, and the docs gate prints the unchecked-must-read count once.

The force rule exists because under-resourced mornings are precisely when a listed must-read gets skipped for looking boring.

### `.claude/commands/forge-legacy-autopilot.md` *(modified)*

Same detect pre-pass; the branch is `exit 3 || complexity high` → annotate, else stop at the stub. No human, no ask, no new gate. **No `gate.sh` case is needed** — the decision is a one-line branch, and a gate would add a state file to it. That file's rule at `:309` ("never wait for input, at any point, for any reason") stays intact.

`.claude/commands/forge-legacy.md` is deliberately untouched: keeping three near-identical 250–310-line prompts in step is the drift the project's rule 1 warns about.

### `scripts/nightly/report.py` *(modified)*

Three jobs in the generator that already reads the run dir.

1. **Section the diff page.** `diff_page()` (`:154-178`) emits one heading and one ` ```diff ` fence for the whole branch, which gives nothing to link to. Change to `## <path>` per file with a fence per file — same content, addressable sections — plus a back-link to the story's highlight artifact.
2. **Re-run the detector** on `data/logs-nightly/<date>/<id>.diff` (`nightly-forge.sh:358`, captured after the run, outliving the worktree) via `--diff-file`, then report `+N hits after the stage ran` / `-N hits no longer present`. This is the reconciliation that matters: docs-writer commits land *after* the stage, so the mid-run artifact and the final diff are genuinely different sets. **Fail-soft** — if Node is absent or the script errors, print one line and continue; a report must never depend on the guard it is auditing.
3. **"Read these first" section** above "Decisions needing your attention": every story's must-read hits, linking to the highlight artifact and its new diff-page section anchor. Plus a `[Review highlight]` line in each story's fact list beside `[Full diff]`.

Red lines: detect JSON absent while the artifact exists; `policy.status: missing`; `status: error`; report-time disagreement; and a totals line `N unacknowledged must-read items across M stories` — the guide's "surface every waiver", implemented as text rather than a state store.

### `docs/nightly/README.md` *(modified)*

Document the new report section and the highlight artifact in §"Reviewing the morning after".

### `docs/todo/AI-vibecode-restric-guide.md` *(modified)*

One pointer at §8 and at the ladder row: this rung now has an implementation.

---

## Cost per story

Detection is one `fast` call over a fifteen-line spec. The `planner-flash` annotate pass runs only on the force rule or an explicit yes. A hit-free story that gets skipped costs no `planner-flash` time at all.

## Accepted deviations

1. **No unit tests for the detector**, against the repo's code→tests→scripts rule. Held down instead by structural checks: `report.py` flags a missing artifact, a missing policy, or a hit-set disagreement, and the report-time re-run is an independent second opinion on the same input. Residual risk stated plainly — a detector bug **silently under-highlights**, indistinguishable from "nothing sensitive changed", which is the same shape as the twelve-commit untracked-hook bug.
2. **Policy, detector and both agent specs are untracked.** `git ls-files` today covers only `.githooks/`; `.claude/` is ignored at `.gitignore:4` and `.pi/` is uncommitted. So the review policy cannot be reviewed, bisected or diffed, and a fresh clone has no policy at all — which is precisely why fail-open-with-a-warning was chosen over fail-closed, and why the warning line in the report is load-bearing, not cosmetic. Nightly worktrees are unaffected: they symlink `.claude` (`nightly-forge.sh:224`).
   Trap for whoever revisits this: a directory-level ignore (`.claude/`) **cannot be re-included** by `!.claude/hooks/x.json` — verified in a scratch repo. Working form is `.claude/*` + `!.claude/hooks/` + `!.claude/hooks/review-sensitivity.json`, and the `.gitignore` negation outranks the bare `.claude` line `nightly-forge.sh:236-237` appends to worktree exclude files. See [lessons/2026-10-22](../lessons/2026-10-22-cannot-reinclude-under-an-excluded-dir.md).
3. **Node becomes a report-time dependency** of a pure-Python-3 script. Not a new runtime on the host; a new failure point, hence the fail-soft rule.

## Not changed, and why

`scripts/nightly/nightly-forge.sh` — `:347` already does `cp -a` of the whole run dir, so both new artifacts reach the main tree untouched. `scripts/nightly/gate.sh` — no new gate (D22). `orchestrator/**` — pipeline policy is not app config, so design D18 keeps it out of `orchestrator/config/`; and with no `orchestrator/` edit, `SYMBOLS.json`, `MODULE.md` and `docs/code/` regeneration is not triggered. `orchestrator/nightly_ui/**` — the UI serves JSONL events, not report markdown; HTML was rejected outright.

## Verification plan, in place of tests

1. Run the detector by hand against `docs/nightly/reports/2026-08-08/*.diff` equivalents with `--diff-file` and confirm the known-noise JSON produces zero hits while counting files.
2. Point it at a synthetic diff that moves a `user_id` filter inside an unlisted file; confirm a global-hunk `worth-a-look` hit fires.
3. Rename the policy file; confirm exit `0`, `policy.status: missing`, and a red line in a generated report.
4. Run one interactive `/forge` story end to end at each branch: forced (must-read), asked-and-accepted, asked-and-skipped. Confirm all three leave a `review-highlight.md`, with the right `status`, and that the skipped one cost no `planner-flash` time.

## Follow-ups

1. Cap global-hunk-regex hits (a stray `WHERE` in an unrelated file should not outrank a path-tier hit) — recommendation: max 5, sorted last within tier.
2. Cap annotate input at ~8 hit files on nightly, stating "6 more hit files not annotated" in the artifact rather than truncating silently.
3. Cheaper detection exists: appending "run the detector as your final step" to `test-writer`, which already has Bash, costs zero new invocations. Rejected — it files an attention-triage job inside the test stage, and Stage 4↔3 escalation loops would re-run detection every lap. Revisit if the `fast` call ever shows up in cost data.
4. If the policy file ever needs more than two entries tracked, move it to a tracked directory rather than adding more `.gitignore` negations.
