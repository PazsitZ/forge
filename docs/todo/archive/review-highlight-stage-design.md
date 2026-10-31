# review-highlight — an attention-ranking stage for the forge pipeline

**Date:** 2026-10-22 · **Status:** design agreed, not implemented
**Implements:** `docs/todo/AI-vibecode-restric-guide.md` §8 ("blast radius defines the human-read list") and the `Human read` rung of its gate ladder (`:132`), which today is documentation with no mechanism behind it.

---

## 1. Problem

The gate ladder's last human rung has no artifact. Machine gates cover everything except "which 40 lines of this 320-line diff must a person read". `qa-reviewer` ranks *code quality* for the test-writer and the autopilot gate; nothing ranks *human attention* by what breaks if it is wrong. The nightly morning report ranks by nothing but story order — a 5-line isolation-filter change and a 300-line doc refresh arrive as equal-weight diffs.

## 2. Shape agreed

Four pieces, one of which is a real model call:

| Piece | Job | Where |
|---|---|---|
| **Policy file** | Human-editable list of sensitive paths, hunk patterns, tiers, review questions | `.claude/hooks/review-sensitivity.json` (untracked, by decision) |
| **Detector** | Deterministic: pick the diff, match paths + hunk patterns, extract hunks, emit JSON + stats **and the stub file** | `.claude/scripts/review-highlight.mjs` (Node 22, untracked) |
| **Detect agent** | Run the detector once, report exit code + stats block. ~15-line spec, writes nothing | `.pi/agents/highlight-detector.md` + `.claude/agents/highlight-detector.md`, `llama-swap/fast` |
| **Review agent** | Annotate the hit set with prose "read this because", promote tiers, rewrite the artifact | `.pi/agents/review-highlight.md` + `.claude/agents/review-highlight.md`, `llama-swap/planner-flash` |

Stage position: **between Stage 4 (test-writer) and Stage 5 (docs-writer)** — code and tests are final, the coder retry loops are still open, so a nasty finding can still be routed back instead of only being reported.

Division of labour is strict: **the script finds, the model annotates.** The hit list is reproducible, auditable, and stays outside the model — guide §4 (no counts the model could miscount confidently).

## 3. Decisions

| # | Decision | Rejected alternative, and why |
|---|---|---|
| D1 | New forge stage, **optional** in interactive mode, asked at the time | Standalone command (relies on human discipline); nightly-only (leaves interactive diffs — §8's highest-risk source — unranked) |
| D2 | Detector is deterministic, model annotates | Model reads whole diff (non-reproducible, token cost, and the model becomes the counter it cannot be trusted with) |
| D3 | New agent files, not a `qa-reviewer` section | Extending qa-reviewer: near-zero marginal cost, but `review-findings.md` is a parsed contract for the gate (`overall:`) and the test-writer (`needs-deeper-look`); a third audience on a machine contract is how it stops being one |
| D4 | Policy file sits next to `tool-guard-patterns.json`, as a **new** file | `orchestrator/config/` (D18-clean and tracked, but the file is pipeline policy, not app contract) |
| D5 | Policy + script + agent stay **untracked** | Tracked `scripts/review/`; or restructure `.gitignore`. See §8 — accepted cost, and the reason for the integrity checks in §7 |
| D6 | Entry = path globs **+** hunk line-regexes **+** tier + reason + `check:` question | Paths only: a file not in the list is never highlighted whatever changed inside it; hunk patterns are the only non-model way to see a boundary move |
| D7 | Planner emits one field: `complexity: low \| medium \| high` + one-line reason | Deriving it from plan.md shape measures document length, not risk; stats-only inverts §8 |
| D8 | Nightly policy: **the detector decides** — run on ≥1 must-read hit or `complexity: high`, else stub | Always run (pays an LLM pass for doc-only stories); never run (leaves the morning report, where attention is scarcest, unranked) |
| D9 | Detector pre-runs **in interactive mode too**, before the ask | Asking on size + complexity alone: a 30-line diff touching two isolation filters reads "small, low" and gets skipped. **This supersedes the earlier "ask on size alone" answer.** |
| D10 | Detection runs in a **dedicated ~15-line detect agent on `llama-swap/fast`** — not a "detect mode" of the review agent, and never in the orchestrator | A `mode: detect \| annotate` flag on `review-highlight` loads a ~150-line spec on `planner-flash` twice. The orchestrator running the script would break its identity rule for free money; reusing `researcher` is cheaper still but its contract bans writes (`.pi/agents/researcher.md:44`) and that guard is load-bearing for planner and coder. Rejecting it is cheaper than repairing the exemption later |
| D10b | The **detector writes the stub file itself**; a skip costs zero tokens | Model writes the skip stub: pays an annotate-pass round-trip to copy statistics the script already had. `status: not-generated` is a valid terminal state, and the review agent only ever *upgrades* that file to `generated` |
| D11 | Ask is **suppressed and the stage forced** when ≥1 must-read or `complexity: high` | Always asking: under-resourced mornings are exactly when a listed must-read gets skipped because the diff looked boring |
| D12 | Both diff modes, auto-detected: `master...HEAD` when the branch is ahead, else `git diff HEAD` + untracked files | Committed-range only — interactive `/forge` has no commit step (autopilot commits per stage), so the interactive tree is often dirty |
| D13 | Markdown only, ranked hunks **inline**, `file:line` links, checkboxes | Links only (the context switching is where attention dies); HTML (nightly_ui serves JSONL, not reports — a new route for no gain) |
| D14 | `llama-swap/planner-flash`, input = detector JSON + **full content of hit files only** | `fast` (this is the one judgment call in the feature); hunk+context only (cannot see a guard moved into an unreachable branch above the hunk) |
| D15 | Tiers `must-read \| worth-a-look \| silent`, **advisory only** — never `overall:`, never dispatcher routing, never pre-push | Blocking: contradicts "judgment" and trains `RAZ_SKIP_GATE=1`, the habit the guide says not to build |
| D16 | The model may **raise** a tier, never lower one. Script tier is a floor | Free re-ranking hands the model the one output the feature exists to make un-gameable. Disagreement gets fixed in the config, not the model |
| D17 | Missing/unreadable policy → **fail open**, 0 hits + a visible warning, `policy.status: "missing"` in the JSON | Fail-closed exit 2; built-in defaults (policy in two places, and the one you edit is not the one that decides) |
| D18 | Waivers are `- [ ]` lines in the artifact, counted by `report.py` **for nightly only** | SQLite ack table for a single-human tool; writing acks into `docs/changes/` (a second job for a file docs-writer owns) |
| D19 | Non-hit files get one collapsed line + count | Hits only: an artifact claiming "nothing must-read" must be falsifiable — it should not read the same whether the detector saw 30 files or none |
| D20 | No unit tests for the detector; risk held down by structural checks in `report.py` (§7) | One pytest smoke test in the `tests/hooks/` shape — declined; see §8 |
| D21 | Edit **two** prompt variants: `.pi/prompts/forge.md`, `.claude/commands/forge-legacy-autopilot.md` | All three: keeping three near-identical 250–310-line prompts in step is the drift rule 1 warns about. `forge-legacy.md` stays as-is |
| D22 | No `gate.sh` case needed | Autopilot's decision is `exit code 3 || complexity high`, computable in the prompt — a gate would add a state file for a one-line branch |
| D23 | `review-highlight.md` keeps inline excerpts; `diff_page()` is **restructured into per-file `## <path>` sections** so hits can deep-link | A filtered side page removes the excerpt/full-diff duplication but costs two clicks per hit; annotating the diff page in place breaks the fence and gives interactive runs a second artifact shape, since they have no diff page at all |
| D24 | `report.py` **re-runs the detector** at report time over the captured `data/logs-nightly/<date>/<id>.diff` and reports divergence | A grep-only "did the hit line survive" check catches hits that vanished but never hits that appeared after the stage ran (docs-writer commits land later); accepting the mismatch leaves the artifact and the diff page able to disagree with nobody able to say which is stale |
| D25 | A `noise` array in the policy file forces generated artifacts silent, while still counting them in the coverage line | No filtering: `.build_index_cache.json` is the first file in `2026-08-08/012-timeline-timestamps.diff.md`, and a stray `collection` or `--no-verify` string inside a generated JSON blob would produce a bogus must-read on night one and burn the list's credibility |

## 4. Detector contract

```
node .claude/scripts/review-highlight.mjs --run-dir docs/workflow/run-{ts} [--base master]
```

- Writes `docs/workflow/run-{ts}/review-detect.json`; prints the human stats block to stdout (the text the ask shows).
- Exit codes: `0` no hits · `3` ≥1 hit · `1` genuine failure (git error, unparseable config). Advisory stage: a failure is recorded and the pipeline continues.
- Mode auto-detected (D12). Untracked files count as all-added hunks.
- Third input mode for D24: `--diff-file <path>` parses a captured unified diff with no git at all — that is how `report.py` reconciles against `data/logs-nightly/<date>/<id>.diff`, which is text, not a repository state. `mode` reports `"diff-file"` and the noise/path rules apply unchanged; hunk patterns match added and removed lines only, as in the other modes.
- Caps, mirroring `report.py:44` (`MAX_DIFF_LINES = 4000`): 20 excerpt lines per hit, 150 hits, larger input summarized not embedded.

```json
{
  "version": 1,
  "mode": "committed | worktree",
  "base": "master",
  "diffstat": "14 files changed, +320/-45",
  "policy": { "status": "ok | missing", "path": ".claude/hooks/review-sensitivity.json", "entries": 18 },
  "hits": [
    {
      "file": "orchestrator/storage/filters.py",
      "lines": [88, 92],
      "tier": "must-read",
      "trigger": { "id": "isolation-filter", "kind": "path | hunk", "pattern": "user_id" },
      "reason": "per-user isolation is non-negotiable",
      "check": "does every branch still constrain user_id, including the early return?",
      "excerpt_start": 80, "excerpt_end": 96
    }
  ],
  "non_hits": ["docs/…", "tests/…"],
  "counts": { "must_read": 2, "worth_a_look": 1, "files": 14 }
}
```

`tier` here is provisional — the agent may promote, never demote (D16), and writes the final tier.

## 5. Policy file schema

`.claude/hooks/review-sensitivity.json` — seeded with §8's three families plus the guards themselves:

```json
{
  "version": 1,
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

Seed paths: `orchestrator/storage/{filters,query,vault,audit}.py`, `orchestrator/ingestion/redact.py`, `orchestrator/core/{config,policy,distillation}.py`, `orchestrator/config/**`, `.githooks/**`, `.claude/hooks/**`, `scripts/nightly/**`, `docker-compose.yml`.
Seed hunk regexes (global, so unlisted files can still surface as `worth-a-look`): `user_id`, `WHERE`, `atomic_write\(`, `DROP|DELETE FROM|TRUNCATE`, `--no-verify`, `redact|PII|rehydrate`, `collections/`.

Hunk patterns are what make D6 worth its cost: they catch a boundary moving inside a file nobody thought to list.

Top-level `noise` array (D25) — forced silent regardless of path or hunk match, still counted in `counts.files`:

```json
"noise": ["SYMBOLS.json", ".build_docs_cache.json", ".build_index_cache.json", "**/MODULE.md", "docs/code/**"]
```

## 6. Artifact contract

`docs/workflow/run-{ts}/review-highlight.md`

```markdown
# review-highlight @ {ISO-timestamp}
status: generated | skipped | error
complexity: high                      # from the planner handoff
diffstat: 14 files changed, +320/-45
counts: must-read 2, worth-a-look 1

## must-read
- [ ] `orchestrator/storage/filters.py:88-96` — isolation-filter (path) + `user_id` (hunk)
  promoted: no
  > why: the early return above line 88 now skips the tenancy clause for calendar rows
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

`review-highlight.md` is **created by the detector**, not by the model: it lands next to `review-detect.json` with `status: not-generated`, the stats block, and the hit list already filled in. The review agent rewrites it with `status: generated` and prose. So a skipped run needs no writer — absence can never be confused with "stage not reached", and the skip path costs no tokens at all. Terminal states: `not-generated` (skipped or not yet run) · `generated` · `error` (detector failed; written by whoever holds the failure).

Links in the artifact are plain repo-relative `path:line` — **not** links into the nightly diff page. The artifact is written mid-run, when no report page exists yet, and interactive runs never get one; `report.py` adds the deep link because it owns both sides (D23).

`nightly-forge.sh:347` already does `cp -a` of the whole run dir, so both files reach the main tree with no runner change.

## 7. Pipeline wiring

**Interactive (`.pi/prompts/forge.md`, new Stage 4b):**
1. Orchestrator reads `complexity` from `planner.md` and change size from `coder.md` (`files_touched`) — reads only, no commands (D10).
2. Invoke **`highlight-detector`**: one Bash call to the `.mjs`, returns exit code + the stats block. It writes nothing itself; the script wrote `review-detect.json` and `review-highlight.md`.
3. Dispatcher decides. Force rule (D11): ≥1 must-read **or** `complexity: high` → run the stage, say so, no ask. Otherwise ask: `generate review highlight? [y/N]` with diffstat + complexity + the hit list attached.
4. `y` → invoke `review-highlight` to annotate the existing artifact. `n` → nothing further happens; the detector's `not-generated` stub stands.
5. Final Summary gains `highlight: docs/workflow/run-{ts}/review-highlight.md (2 must-read, unannotated|annotated)` and one line of unchecked-must-read count at the docs gate — printed once, not tracked (D18).

**Autopilot (`forge-legacy-autopilot.md`):** same detect pre-pass, then `exit 3 || complexity high` → annotate; else stop at the stub. No human, no gate.sh case (D22). Never waits for input, per that file's rule at `:309`.

**Cost per run:** detection is one `fast` call over a ~15-line spec; the review agent is invoked only on the force rule or a yes. A skipped, hit-free story costs no `planner-flash` time at all.

## 8. Accepted deviations — recorded deliberately

1. **No tests for the detector** (D20), against the repo's code→tests→scripts rule. Mitigation is §7's structural checks, not behaviour assertions. Known residual: a detector bug **silently under-highlights**, which is indistinguishable from "nothing sensitive changed" — the same shape as the twelve-commit untracked-hook-flag bug the project already documents.
2. **Policy, script and agent spec are untracked** (D5). `git ls-files` today covers only `.githooks/`; `.claude/` is ignored at `.gitignore:4` and `.pi/` is uncommitted. Consequences: the review policy cannot be reviewed, bisected or diffed; a fresh clone or machine has **no policy at all**. Nightly worktrees are fine — they symlink `.claude` (`nightly-forge.sh:224`).
   Note for whoever revisits this: `.gitignore: .claude/` **cannot be re-included** by `!.claude/hooks/x.json` — git does not descend into an excluded directory. Verified in a scratch repo. The working form is `.claude/*` + `!.claude/hooks/` + `!.claude/hooks/review-sensitivity.json`, and the `.gitignore` negation outranks the `.claude` line `.git/info/exclude` gains in worktrees.
3. **Fail-open on a missing policy** (D17) turns the D5 gap into a live risk. It is contained only by the report line below — treat that line as load-bearing, not cosmetic.

## 9. Report-time work in `report.py`

Three jobs, all in the generator that already reads the run dir:

1. **Section the diff page.** `diff_page()` (`report.py:154-178`) currently emits one heading and one ` ```diff ` fence covering the whole branch, which gives nothing to link to. Change it to `## <path>` per file with a fence per file — same content, addressable sections — and add a back-link line to the story's highlight artifact. Anchor form is renderer-generated (`#orchestratorstoragefilterspy`).
2. **Re-run the detector** (D24) on `data/logs-nightly/<date>/<id>.diff` — the final committed state, captured at `nightly-forge.sh:358`, which outlives the worktree. Compare hit sets against the stage's `review-detect.json` and print `+N hits after the stage ran` / `-N hits no longer present`. Fail-soft: if `node` is absent or the script errors, print one line and continue — the report must never depend on the guard it is auditing.
3. **"Read these first" section** above "Decisions needing your attention": every story's must-read hits, each linking to the highlight artifact and to its new diff-page section anchor.

Red line when any of:
- `review-detect.json` absent while `review-highlight.md` exists (agent ran, detector did not);
- `policy.status == "missing"`;
- a story's highlight file exists with `status: error`;
- the report-time re-run disagrees with the stage's artifact;
- totals row: `N unacknowledged must-read items across M stories`.

Plus a `- **[Review highlight](…)**` line in each story's fact list next to `[Full diff]` (unchanged from the earlier decision).

**New operational dependency:** report time needs Node on the nightly host. It already runs the pipeline through agent CLIs, so this is not a new runtime on the box — but it is a new failure point in a script that today is pure Python 3, hence the fail-soft rule above.

## 10. Files touched

| File | Change |
|---|---|
| `orchestrator/config/…` | none — pipeline policy, not app config (D4) |
| `.claude/hooks/review-sensitivity.json` | new (untracked) |
| `.claude/scripts/review-highlight.mjs` | new (untracked) |
| `.pi/agents/highlight-detector.md`, `.claude/agents/highlight-detector.md` | new ~15-line agent, `model: llama-swap/fast`, `tools: bash` scoped to the one script, writes nothing |
| `.pi/agents/review-highlight.md`, `.claude/agents/review-highlight.md` | new agent, `model: llama-swap/planner-flash`, `tools: read, write` — **no Bash**, since detection moved out (D10): smaller guard surface than the design first assumed |
| `.pi/agents/planner.md` + `.claude/agents/planner.md` | add `complexity` to handoff JSON and `## handoff-payload` |
| `.pi/agents/dispatcher.md` + `.claude/agents/dispatcher.md` | add `review-highlight` to the `next` enum (`dispatcher.md:41`) |
| `.pi/prompts/forge.md` | Stage 4b: detect pre-pass, force rule, ask, stub; Final Summary line |
| `.claude/commands/forge-legacy-autopilot.md` | same, script-decided, no ask |
| `scripts/nightly/report.py` | `diff_page()` → per-file sections + back-link; report-time detector re-run; "Read these first" section; story link; integrity lines |
| `docs/nightly/README.md` | document the new report section |
| `docs/todo/AI-vibecode-restric-guide.md` | one pointer at §8 / the ladder row: implemented by this stage |

No `orchestrator/` change → `SYMBOLS.json` / `MODULE.md` / `docs/code/` regeneration is not triggered. `.claude/commands/forge-legacy.md` deliberately untouched (D21).

## 11. Out of scope

HTML rendering, `nightly_ui` routes, pre-push integration, SQLite ack state, mutation-style self-checks on the detector, interactive waiver ledger, per-file noise labelling (D25 counts generated files, it does not name them).

## 12. Open questions before implementation

1. Should `worth-a-look` hits from **global** hunk regexes be capped harder than path-tier hits, to stop a `WHERE` in an unrelated file from reaching the top of the list? (Recommendation: global-regex hits max 5, sorted last within their tier.)
2. Nightly cost guard: cap annotate input at N files (say 8 hit files) even if more hit? (Recommendation: yes, and say "6 more hit files not annotated" in the artifact rather than silently truncating.)
3. Cheaper still than D10 exists: append "run the detector as your final step" to `test-writer`, which already has Bash — zero new invocations. Not chosen: it puts an attention-triage job inside the test stage, and Stage 4↔3 escalation loops would re-run detection on every lap anyway. Revisit if the `fast` call turns out to matter.
