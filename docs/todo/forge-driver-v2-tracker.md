---
status: in-progress   # P0–P5 green (161 tests); manual walkthrough: Part 1 and M-9 (pi, live, human gates) done 2026-11-12 — merge needs M-10 (Claude Code host), M-11 sign-off, and one real nightly story
date: 2026-10-31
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
| `scripts/forge/` modules | **17 present** — config, contract, doctor, gates, handoff, interpret, ledger, log, machine, paths, policy-auto, policy-human, render, run, state, util, validators |
| gate policies | **done** (P4) — `policy-human.mjs` abstains, `policy-auto.mjs` is the table; both answer through the machine's own `GATE_HANDLERS` |
| config + `doctor` | **done** (P4) — `scripts/forge.json`, CLI → env → file → defaults, `{placeholder}` fatal; `doctor` verb with nine checks and exit 0/1 |
| nightly + report | **done** (P4) — `nightly-forge.sh` executes the driver's actions, `gate.sh` deleted, `handoff_json.mjs` adapter, `report.py` reads the trail |
| stage validators | **done** (P2) — `scripts/forge/validators.mjs`, five stages, read-only, one correction round then the stage's gate |
| rework budgets | **done** (P3) — `scripts/forge/ledger.mjs`, per cause, cap 3, one `rework_cap` gate; take-1's `escalations` deleted |
| decision trail + `status` | **done** (P3) — `events.jsonl` via the single `log.emit()` door; `status --run DIR` reads without advancing |
| `scripts/forge.json` | **done** (P4) — six paths + `maxRework`, sourced per key |
| `tests/scripts/fake-host.mjs` harness | **done** — plus `record-golden.mjs` and 7 golden transcripts; passes `--policy` and `FORGE_*` through the real CLI |
| `tests/scripts/acceptance/phase-{0..5}.test.mjs` | **landed** — all six phases implemented, **78 scenarios** (8 + 15 + 19 + 11 + 16 + 9), none skipped |
| host contracts | **done** (P5) — `scripts/prompts/executors/{claude,pi}.md`; `commands/forge.md` is a thin loader; `CALLABLE_VERBS` single-sources the CLI |
| second-host proof | **done** (P5) — one unattended pi run to `done`, committed redacted at `examples/workflow/run-20261031-125958/` |
| repository hygiene | **done** (P5) — `.gitignore` narrowed to four entries; `assets/pipeline.py`, the pi guide, `examples/` tracked; diagrams regenerate byte-identical |
| `hooks/tool_guard.py` | **done** (P4) — tracked, referenced by `nightly-settings.json`, copied by `bootstrap.md`, checked by `doctor` |
| branch vs `master` | **rebased onto `dfe0b41`** (master tip, incl. explore-space skill) — step 0 done |

**Current position: P5 complete — every phase is green and the neutrality claim has a run behind it.
OPEN-1 (nightly) and OPEN-2 (answer interpretation) are **fixed** — see "Pre-merge findings" for the
closure and the guard tests, and so is **D3** — see F-1 below for `ownerOfFindings()` and its guard.
**What is left before merge is Part 2 of the manual walkthrough.** Part 1 was walked by hand on
2026-11-12: M-1…M-7 pass, M-8's scripted half passes, the record and its quoted evidence are in
`docs/todo/forge-driver-v2-manual-test.md` — three findings came out of it, F-8 to F-10 below. Left:
one real nightly story (M-8) and one live run per host with human gates (M-9 pi, M-10 Claude Code).
**M-9 is done** (2026-11-12): a doc-first run on pi reached `done` with a person answering
`plan_approval` (Revise then Approve), `review_approval` and `docs_sync` (Apply, then Skip after the
docs-writer refused to edit its source doc), plus a kill-and-resume. Record:
`docs/todo/forge-driver-v2-m9-pi-live-run.md`. It produced one documentation fix (pi `tools:` names are
host vocabulary — the guide now says so) and re-confirmed F-8. Left: M-10, M-11, M-8's real night.
Pre-merge manual walkthrough: `docs/todo/forge-driver-v2-manual-test.md` (M-1…M-11).
69 / 69 ACs met (P0-1..8, P1-1..14, P2-1..15, P3-1..11, P4-1..12, P5-1..9 — AC-P0-8 closed when
`forge.json` arrived in P4). **Scenario counts, stated once:** the test plan *planned* 69 (8 + 14 +
15 + 11 + 12 + 9); **78 are landed** (8 + 15 + 19 + 11 + 16 + 9) because P1 gained 1, P2 gained 4 and
P4 gained 4 beyond the planned ids — five of them on 2026-10-31, `p1_negation_never_approves`,
`p2_test_only_findings_route_to_test_writer`, `p4_nightly_argv_contract`,
`p4_nightly_loop_reaches_done`, `p4_nightly_loop_never_answers_a_gate`. Quote the landed number, not
the planned one.
Suite: 161 pass / 0 skipped / 0 fail. Legacy 75/75, contract 8/8, goldens re-baselined for P4 and again
for P5 (idea-first template wording).

P5's live run found three defects the harness could not see, all fixed on this branch: a planner handoff
example that violated the driver's own required-field contract, a clean review's test-writer notes being
counted as open findings (**D2**), and a policy abstention being logged as an invented gate answer
(**D1**). Rule taken from each is in `docs/lessons/`.

---

## Pre-merge findings (review of 2026-10-31) — resolved same day

Found while validating the branch against this plan. Both were outside what the acceptance suite
could see — 156/156 green and 69/69 ACs caught neither. Options, measured blast radius and the
rejected alternatives: `docs/todo/forge-driver-v2-fix-options.md`. Manual walkthrough:
`docs/todo/forge-driver-v2-manual-test.md`.

| id | defect | evidence | why the suite missed it | fix |
|---|---|---|---|---|
| **OPEN-1** | `scripts/nightly/nightly-forge.sh` called `"$driver" next` with no `--run <dir>`, so the CLI answered `error` + exit 1 and `run_pipeline` returned 1 — **every story died after its first agent** | `node scripts/forge-driver.mjs next` → `{"action":"error","error":"next requires --run <dir>"}` | AC-P4-10 accepted the wrapper with `assert.match(nightly, /forge-driver\.mjs/)` plus absence greps. Text matching cannot tell a legal call from an illegal one | **FIXED (N-A + N-B1)** — `run_dir` captured from `start` and passed at both call sites; new scenario `p4_nightly_argv_contract` checks every `"$driver" <verb>` line in the wrapper against the verb's required flags from `contract.mjs`. Verified by mutation: deleting `--run` from the wrapper fails that scenario. Rejected: N-C (port the loop to Node — right end, wrong window), N-D (driver guesses the run — loses the no-ambiguity invariant). The loop still has no end-to-end run test: that is N-B2, follow-up. Lesson: `docs/lessons/2026-10-31-static-greps-cannot-accept-a-shell-loop.md` |
| **OPEN-2** | `interpret.mjs` read rejections as approvals. Substring keyword list including `yes/ok/fine/proceed`, and ordinals ran **before** keywords, against D6 | `not ok` → `Approve`; `do not proceed` → `Approve`; `the build is broken` → `Approve` (`ok` inside `br-ok-en`); `one more time` → option 1 by position | free-text tests asserted that an unrecognised answer reaches the rework branch; none asserted that a *negative* answer is not read as approval | **FIXED (variant B)** — keywords now precede ordinals; needles match whole words; a refusal cue (`not/no/never/cannot/hold/wait/cancel/reject`…) vetoes an `Approve`/`Proceed anyway` read; a word ordinal counts only alone or before punctuation. Rejections fall to the gate's rework branch with the text verbatim, so the worst reading costs a rework round. Guard: `p1_negation_never_approves` (fails if the guard is removed). Praise (`ok`, `looks good`, `lgtm`) still approves. Rejected: C (strict, D6 letter — would burn a planner round on `yes` and rewrite `p1_free_text_gate` + R-P1-4), D (confirmation round — right long-term, needs new state and both executor templates; hold for its own phase) |

Smaller items, **all closed 2026-10-31**:

| item | closure |
|---|---|
| nightly host coupling (`CLAUDE_BIN`, `--output-format json`, `--permission-mode dontAsk`) outside the `*.md`/`*.mjs` neutrality grep | Claim narrowed, code unchanged: D12 gained a scope note and README a "one honest limit" paragraph — driver and executor templates are host-neutral, the nightly harness is Claude-only. Closing it properly is the `FORGE_HOST_CMD` port (see fix-options N-C) |
| `phase-4-unattended-config.md` `[VERIFY]` showed `claude -p "/forge …"` | Rewritten as `[RESOLVED]`: the nightly loops on the driver directly and hands the host `task_prompt` only |
| `forge-driver-v2-design.md:151` promised a YAML front-matter fallback | Design corrected to the parser's real order (bare → fenced in head → fenced anywhere), with the reason there is no YAML path |
| scenario count said 73, test plan said 69 | Both restated above: 69 planned, 78 landed, and why they differ |
| `docs/todo.md`, `docs/todo/paralell-coder.md`, `docs/todo/archive/`, `docs/todo/20261022-review-highlight-stage-design.md` untracked | `git add`ed — the `.gitignore` comment already said an ignored document is one that can vanish |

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
| ~~`commands/forge-autopilot.md` is **untracked**, but AC-P0-7 says "mark it deprecated in its first five lines" — untracked cannot be marked~~ — **resolved in P4**: stamped with the deprecation header, then removed from the live surface for AC-P4-10; backup at `~/repo/.forge-backups/forge-autopilot.md.20261031` | `git status` | done |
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
- [x] AC-P0-7 — `agents/dispatcher.md` absent. `commands/forge-autopilot.md` carried the P4 deprecation
      header and was **deleted in P4** as a retired surface (AC-P4-10); it was untracked, so the removal
      is not in any commit — the copy is at `~/repo/.forge-backups/forge-autopilot.md.20261031`.
- [x] AC-P0-8 — `bootstrap.md` documents the Install layout (`scripts/forge-driver.mjs`,
      `scripts/forge/`, `scripts/prompts/`, `scripts/forge.json`, `hooks/`) and the copy step, verified by
      `p0_bootstrap_modules_documented`. Held at `[~]` through P0–P3 because a `cp` line for a file that
      did not exist would fail every bootstrap; closed when P4 shipped `forge.json`.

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
Decisions: D9, D10. Closes: F12, F13, F15, F16, H5, H8. Depends: P3. Implemented by hand like P0–P3:
the phase rewrites the gate-routing core, so the run under test could not be routed by the table it
installs. See the run record for the reasoning and for what to dogfood first.

- [x] AC-P4-1 — no `--policy` = P3 routing; payload carries `policy: human` + an `auto` preview naming the choice and reason; `--policy` belongs to `start`, later verbs read state
- [x] AC-P4-2 — `--policy auto`, all `sure`, clean validators → `done`; zero `ask_user`, zero re-invokes, every gate decision on the trail
- [x] AC-P4-3 — findings at `review_approval` → exactly one `Fix` send-back naming the findings; again → `abort` quoting them; `state.auto_sends` = `{review_approval: 1}`
- [x] AC-P4-4 — `[BLOCKING]` plan aborts quoting the item, before any coder invoke; a `[VERIFY]`-only plan reaches `done`
- [x] AC-P4-5 — `coder_unsure` aborts live under auto; `agent_output_invalid`, `rework_cap` and an invented id abort with "no policy rule"; unknown gate names its id + artifact.
      **Deviation:** AC names `coder_user_fix`, which in v2 is a ledger cause, not a gate id — `rework_cap` is the gate that fires when a budget runs out
- [x] AC-P4-6 — `docs_sync` resolved by policy to `Skip`, named documents recorded in the trail and `state.docs_skipped`, run still reaches `done` (matches the settled R-P4-2 answer)
- [x] AC-P4-7 — config resolves from CLI → env → `scripts/forge.json` → defaults with the winning source named; a `{placeholder}` value fails at startup naming key and source; `FORGE_WORKFLOW_DIR` relocates runs; nothing is created before validation
- [x] AC-P4-8 — `doctor` on this checkout: `status: ok`, all nine checks listed, exit 0
- [x] AC-P4-9 — `doctor` with a broken install: exit 1 naming `config`/`agents`/`templates`/`workflow_dir`; `start` refuses, creates no run directory, and a module import crash is asserted separately (a driver cannot import the module it is missing)
- [x] AC-P4-10 — `gate.sh` deleted; no live surface references the retired autopilot names; `nightly-forge.sh` starts `--policy auto` and executes the driver's actions; `report.py` renders a harness run directory
- [x] AC-P4-11 — `hooks/tool_guard.py` tracked, is the path `nightly-settings.json` points at, blocks force push / hard reset / `git clean -f` / `rm -rf /` / writes outside the root, allows status, commit and `--force-with-lease`
- [x] AC-P4-12 — same story through `human` (host types what the preview said) and through `auto`: identical routing skeletons, and every preview matched the decision the policy actually recorded

### Verification (2026-10-31)

| Check | Result |
| --- | --- |
| `tests/scripts/acceptance/phase-4.test.mjs` | 12/12, zero skipped |
| Full suite `node --test tests/scripts/*.test.mjs tests/scripts/acceptance/*.test.mjs` | 155 tests — 146 pass / 0 fail / 9 skipped (P5 stubs) |
| Legacy `forge-driver.test.mjs` | 75/75 |
| Contract consistency `contract.test.mjs` | 8/8 |
| Phase 0 / 1 / 2 / 3 acceptance | 8 / 14 / 18 / 11, all pass |
| Goldens | re-baselined once for `policy` + `auto` on gate actions; `ideal.jsonl` unchanged on the run after |
| `node scripts/forge-driver.mjs doctor` | `status: ok`, `failures: []`, exit 0 |
| Guard self-tests | blocks `rm -rf /`, `sudo ls`, `git push --force`, `git reset --hard`, `git clean -fd`, URL→shell, write outside root; allows `git status`, `git commit`, `--force-with-lease` |

Deviations, each with its reason in `docs/changelog/20261031-forge-driver-v2-p4-unattended-config.md`:

- **`coder_user_fix` is a cause, not a gate** (above).
- **`--policy` is a `start` flag only** — a resumed run cannot be moved from `human` to `auto` by
  whoever types next.
- **An ambiguous `start` under `auto` aborts** — the mode gate fires before a run directory exists.
- **`start` refuses an unhealthy install** using doctor's own list, beyond the AC's `doctor` exit code.
- **Nightly cost and session id are no longer recorded per story**: a driver-driven story is several
  agent sessions, and summing them in the runner would be new bookkeeping rather than a port.
- **The guard fails open on a malformed host payload**; the deny list still applies to well-formed input.
- **`doctor` is the one verb allowed to exit non-zero without an `error` action**, because a shell needs
  to branch on install health (R-P4-8).
- **Not run via `/forge`** — see the run record; the first real dogfood should be an ordinary feature
  through the merged driver, unattended on a scratch branch.

Run record: `docs/workflow/run-20261031-030045/work-log.md` ·
Changelog: `docs/changelog/20261031-forge-driver-v2-p4-unattended-config.md`

**Phase gate:** all 12 green → merge. ✅ met 2026-10-31 (manual, harness-gated — not a `/forge` run).

## P5 — second host + hygiene (manual, plus one real host run)

Goal: prove host neutrality on pi, make the documents describe the machine that shipped, track what
the ship needs, keep one redacted example. Decisions: D12, D14. Closes: F13 remainder. Depends: P4.
Implemented by hand like P0–P4 (it edits agent specs and validators), but its evidence includes a
pipeline actually executing on a second host — see `examples/workflow/run-20261031-125958/`.

- [x] AC-P5-1 — `scripts/prompts/executors/claude.md` + `pi.md` declare the same `CALLABLE_VERBS`, the same action values and the same answer mechanics; the parity test fails on a one-host-only action
- [x] AC-P5-2 — real pi run reached **`done`** (`--policy auto`, design-doc input): 7 driver calls, 3 auto gate decisions on the trail, every action value in `contract.mjs`; transcript + run directory committed, redacted
- [x] AC-P5-3 — verbs, flags and placeholders in README / `forge.md` / `bootstrap.md` resolve against `contract.mjs` and the tree; prose that used braces as braces was rewritten, not exempted
- [x] AC-P5-4 — no live surface names `dispatcher` / `grill-me` / `forge-autopilot` / `gate.sh` / the retired changelog placeholder. **Deviation:** exemptions widened to append-only history, four tests that name the dead on purpose, and one skill reference that narrates a rename — see below
- [x] AC-P5-5 — `assets/pipeline.py` tracked; both SVGs regenerate byte-identical, no dispatcher node, labels asserted against `STAGES`. **Deviation:** the generator holds its own node table; the test is the link to the contract
- [x] AC-P5-6 — a harness run **inside this repo** (`runScenario(..., {cwd})`) leaves `git status --porcelain docs/` empty; `docs/lessons/` (with its index complete), the pi guide and `assets/` are tracked
- [x] AC-P5-7 — exactly one tracked example, with `plan.md`, five stage handoffs, `events.jsonl`, `review-findings.md`, state `version: 2`, `completed: true`; leak scan for `/home/`, `/tmp/`, `/Users/`, `C:\`, and consumer/model names finds nothing
- [x] AC-P5-8 — all four shipped skills exist at `skills/<name>/SKILL.md` with exact case, are tracked, and are named in `bootstrap.md`'s install layout (which previously copied the driver but never the agents or skills)
- [x] AC-P5-9 — `commands/forge.md` checklist has one row per `DOCTOR_CHECKS` entry. **Deviation:** `doctor --json` does not exist — JSON is the only output — so the test reads `doctor`'s checks

### Verification (2026-10-31)

| Check | Result |
| --- | --- |
| `tests/scripts/acceptance/phase-5.test.mjs` | 9/9, zero skipped |
| Full suite `node --test tests/scripts/*.test.mjs tests/scripts/acceptance/*.test.mjs` | 156 tests — 156 pass / 0 fail / 0 skipped |
| Legacy `forge-driver.test.mjs` | 75/75 |
| Contract consistency `contract.test.mjs` | 8/8 |
| Phase 0 / 1 / 2 / 3 / 4 acceptance | 8 / 14 / 18 / 11 / 13, all pass |
| Goldens | re-recorded once for the `interview-me` wording in the idea-first template; `ideal.jsonl` diff read line by line |
| `python3 assets/pipeline.py` | both SVGs byte-identical to the committed pair |
| `node scripts/forge-driver.mjs doctor` | `status: ok`, `failures: []`, exit 0 |
| **live pi run** | `examples/workflow/run-20261031-125958` — planner, validator send-back, coder, qa-reviewer, test-writer, docs-writer, `done`; toy suite 4 → 12 tests passing |

Two machine defects and one spec defect came out of the live run rather than out of the harness, and
are fixed here: **D1** a policy abstention was reported as an invented gate answer; **D2** a clean
review's test-writer notes were counted as open findings, bouncing test work to the coder.
`agents/planner.md`'s handoff example omitted two required fields, so a planner following its own spec
had its handoff rejected.

**Fixed 2026-10-31 — D3:** findings naming only test files used to route to the coder, which is barred
from `tests/`; three such rounds and the run died at a cap gate on a handoff that was technically fine.
`ownerOfFindings()` (`machine.mjs`) now reads the paths out of the finding lines: all test paths →
`testwriter_review_fix` sends the work to the test-writer; a source path, mixed paths, or no path →
coder as before. Applied at the reviewer's escalation and at the review gate's `Fix` option, where the
human's own words win if they name a file. Guarded by `p2_test_only_findings_route_to_test_writer` and
by the new cause's slot in `p3_ledger_cap_per_cause`; mutation-verified (classifier pinned to `coder` →
one red test). The coder's bar is unchanged — the stage that wrote the code still does not decide how
it is proved. See `docs/changelog/20261031-forge-driver-v2-pre-merge-fixes.md`.

<details><summary>Original finding, as recorded on 2026-10-31</summary>

P5 changed what a finding *is*, not who receives one. Needs routing on the file class named, plus a
ruling on whether a plan may authorise a coder to write a test. Recorded in the changelog.

Run record: `docs/workflow/run-20261031-131619/work-log.md` ·
Changelog: `docs/changelog/20261031-forge-driver-v2-p5-hosts-hygiene.md`

The ruling came out as: no. The coder's bar on `tests/` stays absolute, and the driver stops sending it
work it cannot do.

</details>

**Phase gate:** all 9 green → merge. ✅ met 2026-10-31 (manual + one real pi run — not a `/forge` run).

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

- [x] Node floor — **20**, enforced by `doctor` (`NODE_FLOOR_MAJOR`) and recorded in `bootstrap.md`.
      It fails loudly at the check instead of failing mid-run in an older runtime.
- [x] pi's exact subagent dispatch payload — **settled in P5 by running it**: the example extension's
      `subagent` tool, `agentScope: "both"` because pipeline agents are project-level, `cwd` when the
      session directory differs, task prompt verbatim, and the **agent** writes its own handoff — the
      host only relays. Documented in `scripts/prompts/executors/pi.md` and
      `docs/pi-agentic-pipeline-guide.md`. Nested children need concrete `provider/model` ids.
- [x] `report.py` summary fields — settled in P4: it reads handoffs through
      `scripts/nightly/handoff_json.mjs` (the driver's own parser) and gate decisions from
      `events.jsonl`, so it no longer depends on any prose section a phase can rename.
- [x] Auto send-back allowance — **one per gate** (`AUTO_SEND_CAP`), counted in `state.auto_sends` so it
      survives a crash, unlike the shell log it replaces. Still to confirm from the first week of
      nightly usage: count `policy: auto` rework lines in `events.jsonl` and check the cap is not the
      reason stories abort.
- [x] `docs/workflow/run-20260723-135841/` — **re-recorded.** It predates `events.jsonl`, state
      versioning and the policy fields, so it could not show what the machine does now. It stays
      where it is as history; the committed example is
      `examples/workflow/run-20261031-125958/`, recorded on pi under `--policy auto`.

## Follow-ups, in priority order (opened 2026-10-31; F-8..F-10 from the 2026-11-12 walkthrough)

Nothing here blocks a merge, and none of it should be quietly started as part of one.

| # | item | why it is open | entry point |
|---|---|---|---|
| F-1 | ~~**D3** — findings naming only test files still route to the coder~~ **done 2026-10-31** | routing looked at the escalation, not at what the findings named | `ownerOfFindings()` in `machine.mjs`; guarded by `p2_test_only_findings_route_to_test_writer` |
| F-2 | ~~**Nightly loop end-to-end** (N-B2)~~ **done 2026-10-31** | `p4_nightly_argv_contract` checked the calls were legal; nothing ran the loop | `p4_nightly_loop_reaches_done` + `p4_nightly_loop_never_answers_a_gate` run the real wrapper in a throwaway repo against a driver stub; dropping `--run` turns both red. A Node port waits for F-6 |
| F-3 | ~~**Diagram drift**~~ **done 2026-10-31** | `pipeline.py` hand-authored its stage table and never imported the contract | `p5_diagram_matches_contract` now compares the drawn labels to `Object.values(STAGES)`; renaming a stage in `pipeline.py` turns it red |
| F-4 | ~~**`.pi/` untracked and not ignored**~~ **done 2026-10-31** | an untracked, unignored directory looks like a source and vanishes like one | `.gitignore` now ignores `.pi` beside `.claude`, with the reason: host directories are install targets, `agents/` is the source |
| F-5 | **Confirmation round for non-exact reads** (option D) — a paraphrase can still choose an irreversible option | today's guard makes a wrong read cost a rework round; it does not make it impossible | `interpret.mjs` returns a confidence flag; gate re-asks once. Needs state + both executor templates: its own phase |
| F-6 | **`FORGE_HOST_CMD`** (N-C) — the nightly names `CLAUDE_BIN` and Claude's flags | host-neutrality holds for driver and templates, not the batch harness | port the host call behind one env contract; do it as its own change, not inside a merge window |
| F-7 | **`AUTO_SEND_CAP` from data** — see the post-merge notes in plan, design and `phase-4-unattended-config.md` | one per gate is inherited from `gate.sh`, not measured | seven mornings of `events.jsonl` |
| F-8 | **W-1 — an abort leaves no trace in the state** | after `Abort` the state keeps `completed: false` and the open gate, so `status` says `running` and a bare `next` re-opens the gate: an aborted run looks live to anything that does not read `events.jsonl` | a terminal marker in state (`RUN_STATUS`) written by the abort path, plus `status`/`next` honouring it; needs a decision on whether `next` may resurrect an aborted run at all |
| F-9 | **W-2 + W-3 — the v1-state escape does not run** | `escape` names `start "<run dir>"`; the CLI answers `start requires --args "<value>"`. The working form is `start --args "<run dir>" --root <project>`, verified to resume from artifacts. The same refusal exits 1 while `forge-driver-v2-manual-test.md` M-5 expects 0 | fix the string in `state.mjs` (or wherever the version refusal is built) to the form the parser accepts, and settle the exit code in one place, not two |
| F-10 | **W-5 — auto abstention records `"answer":"Abort"`** | D1 made the *reason* honest but the trail line still carries a legal option label, so an audit of `events.jsonl` alone can read a policy stop as a chosen answer | when the policy sets `abort: true`, emit `answer: null` (or a dedicated `policy_abort` key) instead of `OPTION.ABORT` |

Doc sweep the same day: every `[VERIFY]` in the plan, the design and the phase docs now carries an
answer with a `file:line`, or a `[POST-MERGE]` tag naming the data it needs. The tracker list above
this section was already accurate; the stale copies were in the plan and phase documents.

## Related

- `docs/todo/forge-driver-v2-design.md` — binding decisions D1–D15
- `docs/todo/forge-driver-v2-plan.md` — ordered plan, hazards, SC-* stage contracts
- `docs/todo/phases/` — per-phase ordered steps
- `docs/todo/forge-driver-v2-test-plan.md` — **how this is tested**
