---
status: in-progress
date: 2026-10-30
tags: [tracker, workflow, orchestrator, forge-driver]
source_doc: docs/todo/forge-driver-v2-plan.md
---

# v2 Tracker — script-driven orchestrator (take 2)

Single file to open while executing. Each box is one **AC** (acceptance criterion); every
AC maps 1:1 to a named `fake-host` scenario in `tests/scripts/acceptance/`. A phase merges
to `master` only when **all** its ACs are green.

## Status snapshot

| item | state |
|---|---|
| Take 1 (C3) | committed on branch; 81 tests pass; **F1–F18 unfixed**, abandoned as WIP/buggy |
| v2 design (D1–D15) | done — `docs/todo/forge-driver-v2-design.md` |
| v2 plan (P0–P5) | done — `docs/todo/forge-driver-v2-plan.md` + `docs/todo/phases/` |
| `scripts/forge/` modules | **13 present** — contract, util, paths, state, handoff, interpret, render, gates, validators, machine, run, ledger, log. Still owed from the plan's layout: `config.mjs` + `policy-*.mjs` (P4) |
| stage validators | **done** (P2) — `scripts/forge/validators.mjs`, five stages, read-only, one correction round then the stage's gate |
| rework budgets | **done** (P3) — `scripts/forge/ledger.mjs`, per cause, cap 3, one `rework_cap` gate; take-1's `escalations` deleted |
| decision trail + `status` | **done** (P3) — `events.jsonl` via the single `log.emit()` door; `status --run DIR` reads without advancing |
| `scripts/forge.json` | **not started** |
| `tests/scripts/fake-host.mjs` harness | **done** — plus `record-golden.mjs` and 5 golden transcripts |
| `tests/scripts/acceptance/phase-{0..5}.test.mjs` | **landed** — phases 0–3 implemented (8 + 14 + 18 + 11 scenarios), 4–5 skipped stubs carrying their scenario lists |
| `hooks/tool_guard.py` | **not started** |
| branch vs `master` | **rebased onto `dfe0b41`** (master tip, incl. explore-space skill) — step 0 done |

**Current position: P3 complete — rework is budgeted by cause, every decision is on the trail, and a
run can be asked where it got to.**
47 / 69 ACs met (P0-1..7, P1-1..14, P2-1..15, P3-1..11; AC-P0-8 stays partial — the `forge.json` row
awaits P4). Acceptance scenarios: 51 implemented across phases 0–3 (8 + 14 + 18 + 11), 21 landed
skipped for P4–P5 per R-P0-6.
Suite: 134 pass / 21 skipped / 0 fail (155 total). Legacy 78/78, contract 8/8, goldens re-baselined
once for P3 (`events.jsonl` joins the completed run's log list).

---

## Step 0 — master integration (done 2026-10-30)

Chosen strategy: **rebase branch onto `master`** (D1's own move), resolution rule **master wins
`agents/` + `skills/`, branch keeps control flow**. Done before any v2 implementation so
`explore-space` and the rest of master's 18 commits are the ground the driver drives.

| outcome | detail |
|---|---|
| rebase | `2716372` replayed onto `dfe0b41` with conflict fixes; `7d729a2` **dropped** — its only change was `agents/planner.md`, superseded by master's planner v2–v4 (which generalizes it: "before writing `## Scope`, trace the readers and callers of every symbol") |
| `agents/` | byte-identical to master except `dispatcher.md` deleted → **AC-P0-1 already satisfied** |
| `skills/` | full tree restored: `explore-space`, `design-doc`, `interview-me`, `curate-learnings` (branch had **none**) |
| `commands/forge.md` | branch's thin executor kept (control flow) |
| `README.md` | master base + driver bits re-applied: Node requirement, `scripts/` install trees, `{driver-script}`, dispatcher rows removed, driver-owned routing |
| `bootstrap.md` | master base + `{driver-script}` section (host Bash permission), `scripts/` added to the search-replace step, dispatcher wording replaced |
| `.gitignore` | master's version (superset) |
| v2 docs | committed separately first (`docs`-only commit) so the integration diff stays clean |

**Verified:** 81/81 tests pass · no conflict markers anywhere · `git merge-base --is-ancestor master HEAD`
yes · `git diff master -- agents/` = dispatcher deletion only.

**Escape hatch:** `backup/pre-master-merge` (old tip `7d729a2`) — delete once P0 is comfortable.

### Findings from step 0 (feed into P0, do not silently absorb)

| finding | evidence | lands in |
|---|---|---|
| ~~Template names a deleted skill~~ — **fixed 2026-10-30**: planner prompt now `skill: interview-me` | `scripts/prompts/planner-idea-first.md:1` | done (was F13 live) |
| ~~Template uses an undefined placeholder~~ — **fixed 2026-10-30**: `{changelog-dir}` → `{docs-dir}/changes`, the same bootstrap-resolved mechanism as `{workflow-dir}`; the test that asserted the literal token now asserts the new path and forbids the old one | `scripts/prompts/docs-writer.md:1`, `tests/scripts/test_forge-driver.mjs:681` | done (was F13 live) |
| ~~docs-writer prompt covers only master's Part A~~ — **fixed 2026-10-30 (P2)**: prompt now names Parts A–D, `{living-docs-dir}`, design-doc closure and the `docs-updates.md` audit log, and passes `planner.md` (carries `source_doc`), which it omitted | `scripts/prompts/docs-writer.md` | done |
| `.gitignore` now ignores `assets/pipeline.py` and `docs/lessons/`, which **AC-P5-6 requires tracked** | `git status --ignored` shows `!! assets/pipeline.py`, `!! docs/lessons/` | P5 (or a small P4 rule change) |
| v2 planning docs are tracked while sibling `docs/todo/*` files are ignored by master's `/docs/todo/` rule — inconsistent state | `docs/todo/20261022-*`, `paralell-coder.md`, `archive/` show `!!` | P5 hygiene decision |
| `commands/forge-autopilot.md` is **untracked**, but AC-P0-7 says "mark it deprecated in its first five lines" — untracked cannot be marked | `git status` | P0: commit then stamp, or amend the AC |
| `scripts/nightly/` remains untracked (AC-P4-10 requires editing `nightly-forge.sh`) | `git status` | P4: must be tracked before editing |

### Step 0b — template drift fixes (done 2026-10-30)

The two F13-class drifts were fixed directly rather than left for P0, since both are one-token
changes with a passing test as proof. Full prompt re-derivation against master's prose stays in P0.

| file | change |
|---|---|
| `scripts/prompts/planner-idea-first.md` | `skill: grill-me` → `skill: interview-me` |
| `scripts/prompts/docs-writer.md` | `{changelog-dir}` → `{docs-dir}/changes` |
| `bootstrap.md` | `{docs-dir}` "Used in" now names `scripts/prompts/` (true from now on) |
| `tests/scripts/test_forge-driver.mjs` | was asserting `{changelog-dir}` survives "intentionally"; now asserts `{docs-dir}/changes` and forbids `{changelog-dir}` |

**Why `{docs-dir}/changes` and not a driver variable:** the driver already passes bootstrap
placeholders through untouched (`WORKFLOW_DIR = '{workflow-dir}'`, `forge-driver.mjs:6`), and
bootstrap step 3 search-replaces every `{...}` token across `agents/`, `commands/` **and**
`scripts/`. A driver var would duplicate that resolution in two places — the drift D2 exists to end.

**Verified:** 81/81 tests pass · `grep grill-me\|changelog-dir` over `agents/ commands/ scripts/ skills/`
is clean except master's own rename rationale in `skills/curate-learnings/references/LEDGER-FORMAT.md`.

## Execution model (from plan)

- **P0–P2:** implemented by hand; the test harness is the arbiter.
- **P3–P5:** each phase is itself a `/forge` run on the prior phase's output (doubles as
  the D15 smoke-run evidence).
- Risk-first ordering: the faults that killed take 1 (F1, F2, F3, F17) retire before any
  nicety. The stage machine is repaired before it runs unattended.

---

## P0 — rebase + contract + module skeleton (manual)

Goal: rebase onto `master`, land `contract.mjs` as single source of truth, verbatim module
split, harness skeleton + golden parity. Decisions: D1, D2, D11, D15(partial).
Closes: F18, template drift, H1. Depends: —.

- [x] AC-P0-1 — `git diff master -- agents/` empty apart from `agents/dispatcher.md` deletion
      *(substantively met by step 0's rebase; scenario `p0_agents_match_master` still to be written)*
- [x] AC-P0-2 — ideal run + 4 variations match pre-split golden transcripts byte-for-byte
      *(harness `tests/scripts/fake-host.mjs` + `record-golden.mjs`; goldens recorded BEFORE the
      refactor at `fc89c13`, re-recorded after each commit, byte-identical. Scenario id
      `p0_parity_golden_run` still to be written as an acceptance test)*
- [x] AC-P0-3 — no gate id / stage / option / enum literal in driver source outside `contract.mjs`
      *(enforced by `tests/scripts/contract.test.mjs`, which scans every `.mjs` under `scripts/`;
      comments stripped first, entry-point `start`/`next` verbs exempt as CLI surface)*
- [x] AC-P0-4 — each `agents/*.md` documents every handoff field + section `contract.mjs` declares
      *(and it paid for itself immediately: the check found `HANDOFF[docs-writer]` inheriting
      `escalate` / `escalate_to` / `escalate_reason` from `COMMON_HANDOFF_FIELDS`, which
      `agents/docs-writer.md` does not declare and `processAfterDocsWriter` never reads — the same
      class of invented field that produced the earlier false "docs-writer handoff non-compliant"
      warnings. Removed; docs-writer now lists its fields explicitly.)*
- [x] AC-P0-5 — each of 12 templates renders with zero leftover `{token}`; names only contract artifacts
      *(mechanical half only — tokens, artifact names, handoff instruction present. All 12 passed as
      written; no re-derivation was needed. The prose-quality half of R-P0-4 ("a second reviewer
      against `master:commands/forge.md` line by line", hazard H9) is a human review this suite
      cannot perform, and is recorded as outstanding rather than silently waved through.)*
- [x] AC-P0-6 — discovery fixed: `test_forge-driver.mjs` → `forge-driver.test.mjs`
      **Deviation:** `node --test tests/scripts/` (the literal AC and R-P0-7 wording) **cannot**
      pass on Node 22.23.2 — a directory argument is handed to the module loader
      (`Error: Cannot find module …/tests/scripts`), reproduced in a scratch project with and
      without `package.json`. Working forms: `node --test` (recursive, naming-pattern discovery)
      and `node --test "tests/scripts/*.test.mjs"`. `p0_suite_discovery` therefore asserts the
      naming convention plus a single-file run of the legacy suite instead of a directory run.
- [x] AC-P0-7 — `commands/forge-autopilot.md` opens with a deprecation header naming P4;
      `agents/dispatcher.md` absent. **Note:** `forge-autopilot.md` is untracked in this checkout
      (like `scripts/nightly/`), so the header exists on disk but is not in any commit here.
- [~] AC-P0-8 — `bootstrap.md` gained an Install layout table (`scripts/forge-driver.mjs`,
      `scripts/forge/`, `scripts/prompts/`, `scripts/forge.json`) and a copy step, verified by
      `p0_bootstrap_modules_documented`. **Partly by omission:** the `forge.json` row is marked
      **does not exist yet — added by P4**, because an install table row or `cp` line for a
      missing file makes every bootstrap following it fail. Full satisfaction needs D8.

**Phase gate:** all 8 green → merge.

### P0 progress log

| Date | Step | Result |
| --- | --- | --- |
| 2026-10-30 | Harness + goldens recorded pre-split (`fc89c13`) | 5 transcripts, deterministic across two runs |
| 2026-10-30 | `contract.mjs` + driver routed through it (`a534bce`) | 81/81, goldens identical |
| 2026-10-30 | Module split, entry → 60 lines (`f5bab07`) | 81/81, goldens identical |
| 2026-10-30 | `contract.test.mjs` purity + consistency suite | 8/8 |

Two regressions caught by the pinned behavior during the split and fixed rather than papered over:
the entry invented `--run-dir`/`resume` where the CLI is `--run` (resume via `start`), and `doResume`
gained a local gate re-emitter that skipped `askUser`'s unknown-gate validation. `parseArgv` was
rewritten against the "move verbatim" rule and restored from `git show`.

Run record: `docs/workflow/run-20261030-142846/work-log.md` ·
Changelog: `docs/changelog/20261030-forge-driver-v2-p0-contract-split.md`

## P1 — never die (manual)

Goal: bare-JSON handoffs, recovery ladder, fingerprints, stdin answers, free-text
interpretation, filesystem mode detection. Decisions: D3, D4, D6, D13.
Closes: **F17**, F1, F2, F3, F8, F9, F10, H2, H7. Depends: P0.

- [x] AC-P1-1 — bare JSON + `---` parses; fenced block still parses; chosen form reported
- [x] AC-P1-2 — `agent` field mismatch = defect: same agent re-invoked, routing does not move
- [x] AC-P1-3 — `test_result: PASSED/passed` → `pass`; missing `certainty` opens gate; `maybe` = defect
- [x] AC-P1-4 — expected handoff absent → `invoke_agent` same stage + correction note, `retries`++, exit 0
- [x] AC-P1-5 — after `Revise`, `next` with unchanged `planner.md` re-invokes planner; no stale plan
- [x] AC-P1-6 — two `next` with nothing new → second returns `wait`, state unchanged
- [x] AC-P1-7 — `next` while awaiting answer, no stdin → re-emits byte-identical question + note
- [x] AC-P1-8 — `looks good, go ahead` → `Approve` at `plan_approval`; action carries interpretation
- [x] AC-P1-9 — `2` selects 2nd option; `proceed anyway` @ `coder_unsure`; `abort` @ `review_approval`
- [x] AC-P1-10 — multi-line answer with `"`, `` ` ``, `$(`, newline arrives verbatim; no command executes
- [x] AC-P1-11 — 3 invalid handoffs for one stage → `agent_output_invalid` + Retry/Proceed/Abort
- [x] AC-P1-12 — existing dir resumes; `.md` → doc-first; missing path → `mode_ambiguous`, no dir; text → idea-first
- [x] AC-P1-13 — truncated state JSON → `error` naming path + run dir; normal writes leave no `.tmp`
- [x] AC-P1-14 — across 10 protocol slips no call returns `error`/exit 1; actions ∈ invoke_agent/ask_user/wait/done

### Verification (2026-10-30)

| Check | Result |
| --- | --- |
| `tests/scripts/acceptance/phase-1.test.mjs` | 14/14, zero skipped |
| Full suite `node --test` | 107 pass / 0 fail / 47 skipped (P2–P5 stubs) |
| Legacy `forge-driver.test.mjs` | 78/78 (was 81; 3 slip tests merged into one, 2 replaced in place) |
| Golden parity | `ideal.jsonl` byte-identical to the P0 baseline; other 4 differ only in the `done` summary's file list, from fixture payloads |

Two deliberate readings of the AC text:

- **AC-P1-14** lists `invoke_agent`, `ask_user`, `wait`. A run that legitimately finished answers
  `done`, which is not a fatal outcome, so the scenario allows it. The rule under test — no
  `error`, no exit 1 — holds unchanged.
- **`next --run <dir>` on a directory with no state file** stays `error`. The driver cannot know
  which run was meant; D3 reserves `error` for exactly this. `mode_ambiguous` is answered by
  re-running `start` with the choice on stdin, and the emitted `note` says so.

Run record: `docs/workflow/run-20261030-164718/work-log.md` ·
Changelog: `docs/changelog/20261030-forge-driver-v2-p1-never-die.md`

**Phase gate:** all 14 green → merge. ✅ met 2026-10-30.

## P2 — correctness (manual)

Goal: per-stage validators, certainty override, plan validation, docs-writer A–D +
`docs_sync`, artifacts at gates, resume. Decisions: D5, D7.
Closes: F4, F5, F6, F14, H4. Depends: P1.

- [x] AC-P2-1 — `plan.md` missing `## Reachability` → problems + `certainty_override: sure->unsure`
- [x] AC-P2-2 — Reachability verdict `no` = defect naming the row; blocks `sure`
- [x] AC-P2-3 — `[BLOCKING]` open question flagged in digest; `Approve` works; trail records it
- [x] AC-P2-4 — `planner.md` with no `- researcher:` bullet = defect in digest
- [x] AC-P2-5 — after validation failure, `Revise` prompt has `## Validator findings` + user correction
- [x] AC-P2-6 — qa `certainty: sure` + empty findings → re-invoke once, then gate with defect list
- [x] AC-P2-7 — `review_approval` carries `present_first` → `review-findings.md` + digest w/ verdict
- [x] AC-P2-8 — `test_result: fail` + source cause → `coder-fix-testbug` with non-empty reason
- [x] AC-P2-9 — docs `certainty: dont-know` → `docs_sync` (Apply/Skip/Abort); not `done`
- [x] AC-P2-10 — `Apply` re-invokes docs-writer with pending list; clean 2nd handoff → `done`
- [x] AC-P2-11 — `Skip` → `done`; summary lists skipped docs (own section, see deviations)
- [x] AC-P2-12 — `done` summary: files, test result, changelog, living docs applied+pending, design doc, log list
- [x] AC-P2-13 — resume completed run → summary, no agent re-invoke
- [x] AC-P2-14 — resume dir whose newest artifact is `docs-writer.md` → reconstruct `docs_sync`
- [x] AC-P2-15 — each gate's resumed question + digest byte-identical to live (incl. validator override)

### Verification (2026-10-30)

| Check | Result |
| --- | --- |
| `tests/scripts/acceptance/phase-2.test.mjs` | 18/18 (15 ACs + free-text-at-docs, gate-field carriage, template placeholders), zero skipped |
| Full suite `node --test tests/scripts/*.test.mjs tests/scripts/acceptance/*.test.mjs` | 126 pass / 0 fail / 32 skipped (P3–P5 stubs) |
| Legacy `forge-driver.test.mjs` | 78/78 |
| Contract consistency `contract.test.mjs` | 8/8 (scan order now docs-writer first) |
| Goldens | re-baselined: `ask_user` gained `gate`/`run_dir`/`digest`/`present_first`, `done` gained `details`, log list gained `plan.md` + `docs-updates.md`, 2 new docs scenarios recorded |

Deviations from the phase document, each recorded with its reason in
`docs/changelog/20261030-forge-driver-v2-p2-correctness.md`:

- **`docs/workflow-template.md` not created** — the file does not exist on this branch; P5 restores
  it. The artifact list lives in `SUMMARY_LOG_FILES` and the `done` summary meanwhile.
- **No `{pending_docs}` placeholder** — the Apply path appends a `## Pending documents` block the
  same way findings are appended, so no template carries a brace some path leaves unfilled.
- **Skipped docs get their own summary section** rather than being listed under `pending`: the user
  decided, so it is not a debt. `living_docs.pending` shows none, `living_docs.skipped` lists them.
- **Superseded legacy tests migrated, not deleted** — they now assert P2 behavior in place, including
  the cap-gate resume test that previously documented the gap as "not a bug".
- **Findings order** — `## Validator findings` is appended after the template body, because in
  `planner-revise` the user's correction is a template variable; the AC requires both, not an order.

Run record: `docs/workflow/run-20261030-203952/work-log.md` ·
Changelog: `docs/changelog/20261030-forge-driver-v2-p2-correctness.md`

**Phase gate:** all 15 green → merge. ✅ met 2026-10-30.

## P3 — legibility + bounded (manual, harness-gated)

Goal: per-cause ledger, `events.jsonl`, state v2, `status` verb. Decision: D8.
Closes: F7, F11. Depends: P2. Implemented by hand like P0–P2 — the phase rewrites the emit path, so
the pipeline cannot be the vehicle for changing it; dogfooding moves to P4.

- [x] AC-P3-1 — 2 clarify + 2 review-fix + 2 test-fix → no cap; ledger `{coder_clarify:2, coder_review_fix:2, coder_test_fix:2}`
- [x] AC-P3-2 — 3rd `plan_approval` `Revise` → `rework_cap` cause `planner_revise`, count 3, cap 3
- [x] AC-P3-3 — `Retry` zeroes only that cause; different cause keeps budget; `Proceed anyway` recorded
- [x] AC-P3-4 — ideal run `events.jsonl` = one line per action, in order, R-P3-5 keys, ends with `done`
- [x] AC-P3-5 — gate answer line: raw text + interpretation + resolved route
- [x] AC-P3-6 — rejected handoff + validator override each appear with defect lists
- [x] AC-P3-7 — `status` mid-run: stage, awaiting, live gate + artifact path, ledger, next cmd; exit 0, state unchanged
- [x] AC-P3-8 — `status` on completed run → `done` + summary pointer, no re-invoke
- [x] AC-P3-9 — state without `version: 2` refused (path, found, required, resume escape); file unchanged
- [x] AC-P3-10 — resume at cap gate = identical question/cause/count/options as live
- [x] AC-P3-11 — resume appends to `events.jsonl`; prior lines unchanged, count only grows

### Verification (2026-10-31)

| Check | Result |
| --- | --- |
| `tests/scripts/acceptance/phase-3.test.mjs` | 11/11, zero skipped |
| Full suite `node --test tests/scripts/*.test.mjs tests/scripts/acceptance/*.test.mjs` | 155 tests — 134 pass / 0 fail / 21 skipped (P4–P5 stubs) |
| Legacy `forge-driver.test.mjs` | 78/78 (cap tests rewritten against the unified gate) |
| Contract consistency `contract.test.mjs` | 8/8 (retired cap gates asserted absent; every cause carries stage/sentence/artifact/advance) |
| Goldens | re-baselined once — the only change is `events.jsonl` in each completed run's log list |
| Trail integrity | one line per printed action in **all 7** scenarios, no stdout outside `emit()` |

Two causes (`coder_review_fix`, `coder_test_fix`) were wired to the coder instead of the escalating
stage — fixed, and the fix is only visible because AC-P3-2 drives all six causes.

Deviations, each with its reason in `docs/changelog/20261031-forge-driver-v2-p3-legibility.md`:

- **`REWORK_CAUSES` grew from a key list to a table** (`stage`, `plain`, `artifact`, `heading`,
  `advance_says`) — one gate cannot ask a cause-specific question from bare keys.
- **`escalations` deleted, not migrated** — pre-P3 state is refused; the escape is rebuild-from-artifacts.
- **`status` words `awaiting` as `user`/`agent`/`none`** instead of the state enum.
- **Trail stores template names, not rendered text**; `policy` is reserved for P4 and never written.
- **Superseded legacy cap tests migrated, not deleted**, plus a new assertion that the cap sentence is
  identical whether the loop was reached by gate answer or by agent escalation.
- **`docs/workflow-template.md` created here** (P2 deferred it, P5 listed it) — it is where
  `events.jsonl` gets documented, and a new run-directory file with no written description is the gap
  that document exists to close.
- **Not run via `/forge`** — see the run record: the phase changes the emit path itself, so the
  dogfood belongs to P4.

Run record: `docs/workflow/run-20261031-000149/work-log.md` ·
Changelog: `docs/changelog/20261031-forge-driver-v2-p3-legibility.md`

**Phase gate:** all 11 green → merge. ✅ met 2026-10-31 (manual, harness-gated).

## P4 — unattended + config (vehicle: `/forge` run)

Goal: `--policy auto`, nightly retarget, `tool_guard.py`, `forge.json`, `doctor`.
Decisions: D9, D10. Closes: F12, F13, F15, F16, H5, H8. Depends: P3.

- [ ] AC-P4-1 — no `--policy` = identical to P3; payload shows `policy: human` + auto preview
- [ ] AC-P4-2 — `--policy auto`, all `sure`, clean validators → `done`, zero `ask_user`, zero re-invokes
- [ ] AC-P4-3 — findings at `review_approval` → exactly one `Fix` send-back; again → `abort`
- [ ] AC-P4-4 — `[BLOCKING]` plan aborts before coder invoke, names item; `[VERIFY]` alone does not abort
- [ ] AC-P4-5 — `coder_unsure`/`coder_user_fix`/`agent_output_invalid`/`rework_cap` abort under auto; unknown id aborts (no default)
- [ ] AC-P4-6 — `docs_sync` resolved by policy; resolution recorded in `events.jsonl`; matches R-P4-2
- [ ] AC-P4-7 — config resolved from driver location regardless of cwd; `{placeholder}` fails at startup; `FORGE_WORKFLOW_DIR` overrides; nothing created before validation
- [ ] AC-P4-8 — `doctor` on healthy install exits 0, lists each check
- [ ] AC-P4-9 — `doctor` on broken install exits 1, names every failure; `start` refuses, no run dir
- [ ] AC-P4-10 — no file references `forge-legacy-autopilot`/`gate.sh`/`forge-autopilot`; nightly drives `--policy auto`; `report.py` renders a harness run
- [ ] AC-P4-11 — `hooks/tool_guard.py` tracked, is the path `nightly-settings.json` points at, blocks dangerous cmds, allows safe ones
- [ ] AC-P4-12 — identical inputs: `human` and `auto` action sequences identical except at gate resolution

**Phase gate:** all 12 green (run via `/forge`) → merge.

## P5 — second host + hygiene (vehicle: `/forge` run)

Goal: pi template, README/diagram/skills, `examples/`, `.gitignore`. Decisions: D12, D14.
Closes: F13 remainder. Depends: P4.

- [ ] AC-P5-1 — two executor templates declare same verbs/actions/answer mechanics; a one-host-only action fails
- [ ] AC-P5-2 — real pi run reaches `done` (or deliberate gate stop); transcript + run dir committed; actions match `contract.mjs`
- [ ] AC-P5-3 — every verb/flag/placeholder in README, `forge.md`, `bootstrap.md` resolves vs `contract.mjs` / tree
- [ ] AC-P5-4 — no tracked file outside `docs/changelog/` references `dispatcher`/`grill-me`/`forge-autopilot`/`gate.sh`/`{changelog-dir}`
- [ ] AC-P5-5 — committed `assets/*.svg` byte-identical to fresh `assets/pipeline.py` render from `contract.mjs`; no dispatcher node
- [ ] AC-P5-6 — after ideal harness run, `git status --porcelain docs/` empty; `docs/lessons/`, guide, `assets/` tracked
- [ ] AC-P5-7 — exactly one tracked example run: `plan.md`, stage handoffs, `events.jsonl`, state `version:2`, no consumer paths
- [ ] AC-P5-8 — every skill referenced exists at `skills/<name>/SKILL.md` (exact case); `bootstrap.md` installs it
- [ ] AC-P5-9 — `forge.md` host checklist = one item per `doctor` check; `doctor --json` names each

**Phase gate:** all 9 green (run via `/forge`) → merge. Ship it.

---

## Fault closure matrix

Which phase retires which take-1 fault (F1–F18 from the design doc).

| fault | summary | closed by |
|---|---|---|
| F17 | driver can't parse bare-JSON handoffs its own agents write | **P1** |
| F1 | every protocol slip fatal (`error` + exit 1) | P1 |
| F2 | free-text gate answers rejected | P1 |
| F3 | stale handoffs accepted, rework skipped | P1 |
| F8 | mode detection is string-shape only | P1 |
| F9 | handoff parser ignores `agent` + enums | P1 |
| F10 | user text via `--user-response` breaks/executes | P1 |
| F4 | gates carry no artifact to approve | P2 |
| F5 | resume broken (docs-writer missing from scan) | P2 |
| F6 | docs-writer handoff ignored → straight to `done` | P2 |
| F14 | no plan-contract validation step | P2 |
| F7 | escalation counters conflated; cap 2 not 3 | P3 |
| F11 | no observability / append-only record | P3 |
| F12 | two pipelines, neither wired | P4 |
| F13 | install drift (placeholders, skills, README) | P4 + P5 |
| F15 | `start` creates run dir before validating | P4 |
| F16 | nightly safety net (`tool_guard.py`) unshipped | P4 |
| F18 | branch 3 months behind master (templates stale) | P0 |

## Open [VERIFY] questions (from plan)

- [ ] Node floor for the shipped driver (`fs.cpSync`, `--test` discovery, `structuredClone`
      differ across 18/20/22). Confirm in P0; record in `bootstrap.md`.
- [ ] pi's exact subagent dispatch payload (tool name, `agentScope` placement, who writes the
      log) for the P5 pi template. Record in `docs/pi-agentic-pipeline-guide.md`.
- [ ] Does `scripts/nightly/report.py` read any summary field P2 renames? Align with `contract.mjs` in P4.
- [ ] How many send-backs should `auto` allow per gate (one, as `gate.sh` does)? Confirm from
      first week of nightly usage via `events.jsonl` counts.
- [ ] Is `docs/workflow/run-20260723-135841/` usable as the `examples/` artifact, or must it be
      re-recorded in P5 (it predates `events.jsonl`)?

## Related

- `docs/todo/forge-driver-v2-design.md` — binding decisions D1–D15
- `docs/todo/forge-driver-v2-plan.md` — ordered plan, hazards, SC-* stage contracts
- `docs/todo/phases/` — per-phase ordered steps
- `docs/todo/forge-driver-v2-test-plan.md` — **how this is tested**
