---
status: design
date: 2026-10-19
phase: P0
tags: [plan, forge-driver, phase]
source_doc: docs/todo/forge-driver-v2-design.md
plan: docs/todo/forge-driver-v2-plan.md
branch: forge-v2/p0-rebase (from master)
vehicle: manual implementation, harness-gated
---

# P0 — Rebase onto master, contract module, verbatim split, harness

## Goal

Put the driver on top of current `master` with the agents as source of truth, express the
pipeline contract as code, split the 636-line file into modules **without changing a single
observable behavior**, and stand up the fake-host harness that every later phase is judged
by. P0 fixes nothing — it makes the fixes safe to make.

## Scope

- files to create: `scripts/forge/contract.mjs`, `scripts/forge/state.mjs`,
  `scripts/forge/handoff.mjs`, `scripts/forge/gates.mjs`, `scripts/forge/machine.mjs`,
  `scripts/forge/config.mjs` (constants only at this phase), `tests/scripts/fake-host.mjs`,
  `tests/scripts/acceptance/phase-0.test.mjs`, `tests/scripts/golden/*.jsonl`
- files to modify: `scripts/forge-driver.mjs` (entry only), `scripts/prompts/*.md` (all 12),
  `bootstrap.md` (module dir row, config row, copy step),
  `tests/scripts/test_forge-driver.mjs` → `tests/scripts/forge-driver.test.mjs`,
  `commands/forge-autopilot.md` (deprecation header only)
- files to delete: `agents/dispatcher.md`, `commands/grill-me/`
- files to read for context: `master:commands/forge.md`, `master:agents/*.md`,
  `master:skills/interview-me/SKILL.md`, `docs/todo/forge-driver-v2-design.md` D1/D2/D11

## Requirements

- **R-P0-1** — The tree's `agents/*.md` are byte-identical to `master` except
  `agents/dispatcher.md`, which is deleted because routing lives in code. No agent content
  is carried over from the take-1 branch.
- **R-P0-2** — `scripts/forge/contract.mjs` exports `STAGES`, `STAGE_ORDER`, `GATES`
  (id → options, header, artifact), `HANDOFF` (required fields + enums per stage),
  `ARTIFACTS` (which stage writes which file), `SECTIONS` (section names prompts and
  validators share), `RUN_FILES`, `REWORK_CAUSES`, `ACTIONS`. Gate ids, option labels, stage
  order and enum literals exist nowhere else.
- **R-P0-3** — The module split is a **move, not a rewrite**: function bodies are relocated
  verbatim (`loadState`/`saveState`/`seedState` → `state.mjs`; `readHandoffJson`/
  `extractSection`/`extractField`/`deriveConcern*` → `handoff.mjs`; `GATES` question builders +
  `matchOption` + `resumeGateQuestion` → `gates.mjs`; `processAfter*`/`routeAfterStage`/
  `composeSummary`/`invokeAgent`/`askUser` → `machine.mjs`). Import edges are the only edit.
- **R-P0-4** — The 12 prompt templates carry master's stage content: idea-first interviews
  with `skill: interview-me`, doc-first carries master's design-doc intake (`status:
  needs-decision`, `[BLOCKING]`, binding decisions, section mapping), planner records
  `- researcher: "<question>" → "<finding>"` bullets, qa-reviewer writes
  `review-findings.md` with `## Verdict`, test-writer reports `test_result`, docs-writer
  keeps master's Part A/B/C/D and writes `docs-updates.md`. Copy master's wording; do not
  summarise it.
- **R-P0-5** — `tests/scripts/fake-host.mjs` drives the real CLI: builds a temp run tree,
  starts a run, answers gates, writes handoffs from fixtures, and can be told to misbehave
  (skip a write, answer early, answer with free text). It is the tool every AC scenario uses.
- **R-P0-6** — AC scenarios live in `tests/scripts/acceptance/phase-<n>.test.mjs`, named
  `p<n>_<slug>` to match their `AC-P<n>-<m>` id, and land `skip: 'AC-P<n>-<m> pending'`.
  A phase begins by unskipping its scenarios and ends with none skipped.
- **R-P0-7** — The suite is discoverable: files match Node 22 directory mode, so
  `node --test tests/scripts/` runs everything.
- **R-P0-8** — Nightly is honestly broken: `commands/forge-autopilot.md` opens with a
  deprecation header naming P4 as its replacement, so nobody discovers the missing dispatcher
  by accident (Hazard H5).

## Acceptance criteria

| id | criterion | harness scenario | stage criteria |
|---|---|---|---|
| AC-P0-1 | `git diff master -- agents/` is empty apart from the `agents/dispatcher.md` deletion | `p0_agents_match_master` | — |
| AC-P0-2 | After the split, the action sequence for one ideal run and four variation runs (revise, coder-unsure, review-fix, test-bounce) matches golden transcripts recorded from the pre-split driver, byte for byte | `p0_parity_golden_run` | SC-handoff-1..4 (as fixtures) |
| AC-P0-3 | No gate id, stage name, option label or enum literal appears in driver source outside `contract.mjs` | `p0_contract_single_source` | — |
| AC-P0-4 | Each `agents/*.md` documents every handoff field and section name `contract.mjs` declares for its stage | `p0_contract_agents` | SC-handoff-1..4, SC-planner-1 |
| AC-P0-5 | Each of the 12 templates renders with zero leftover `{token}` against a fixture var set and names only artifacts and sections in the contract | `p0_contract_templates` | SC-planner-1, SC-qa-1, SC-test-1, SC-docs-1 |
| AC-P0-6 | `node --test tests/scripts/` exits 0 and reports the legacy 81 tests plus the new acceptance suite | `p0_suite_discovery` | — |
| AC-P0-7 | `commands/forge-autopilot.md` is marked deprecated in its first five lines and `agents/dispatcher.md` does not exist | `p0_autopilot_marked_dead` | — |
| AC-P0-8 | `bootstrap.md` documents the module directory, the config file, and the copy step that installs them | `p0_bootstrap_modules_documented` | — |

## Implementation steps

1. `git checkout -b forge-v2/p0-rebase master`, then import take 1's surface only:
   `git checkout script-drive-orchestrator -- scripts/forge-driver.mjs scripts/prompts
   commands/forge.md tests/scripts/test_forge-driver.mjs`. Commit as "import WIP driver onto
   master". Agents are untouched at this point, which is the point.
2. Write `tests/scripts/fake-host.mjs`: `spawn(verb, {runDir, stdin, cwd})`, fixture
   writers `writeHandoff(stage, payload, {format})` (bare and fenced forms), and the fault
   knobs later phases need. Capture the golden transcripts now, against the **pre-split**
   driver, into `tests/scripts/golden/`: ideal run plus the four variations (AC-P0-2).
3. Add `scripts/forge/contract.mjs` (R-P0-2) with the values read out of
   `scripts/forge-driver.mjs:108-308` and `:461`. Replace the literals in `GATES:187`,
   `GATE_HANDOFF_STAGE:108`, `seedState:451`'s `escalations` key list and `doResume`'s
   `scanOrder:524` with imports. Behavior must not change: `p0_parity_golden_run` is the gate.
4. Split into modules per R-P0-3, one module per commit, `p0_parity_golden_run` re-run after
   each. `forge-driver.mjs` keeps `parseArgv`, `main`, and dispatch only.
5. Rename `tests/scripts/test_forge-driver.mjs` → `tests/scripts/forge-driver.test.mjs`;
   confirm `node --test tests/scripts/` discovers it (AC-P0-6). Do not edit any test body in
   this commit — a test that fails after a pure move means the move changed behavior.
6. `[parallel]` Re-derive the 12 templates in three batches by stage affinity:
   (a) `planner-idea-first`, `planner-doc-first`, `planner-revise`, `planner-escalation`;
   (b) `coder-implement`, `coder-clarify`, `coder-fix-review`, `coder-fix-user`,
   `coder-fix-testbug`; (c) `qa-reviewer`, `test-writer`, `docs-writer`.
   **Contract between the slices:** each template must name only artifacts in
   `contract.mjs ARTIFACTS` and sections in `SECTIONS`, must end with the instruction to
   write its handoff per SC-handoff-1, and must not introduce a new `{token}` — the shared
   var list is `contract.mjs`'s `RUN_FILES` plus the existing runtime tokens in
   `bootstrap.md`. Batch (a) cannot be checked until `contract.mjs` lands (step 3), and no
   batch may edit `contract.mjs`.
7. Delete `agents/dispatcher.md` and `commands/grill-me/`; add the deprecation header to
   `commands/forge-autopilot.md` (R-P0-8).
8. Add `tests/scripts/acceptance/phase-0.test.mjs` implementing AC-P0-1..8, and the skipped
   stub files for phases 1–5 so the naming convention is visible in the tree (R-P0-6).
9. Add contract tests `p0_contract_single_source`, `p0_contract_agents`,
   `p0_contract_templates` (AC-P0-3/4/5) — these are the drift alarm D2 exists for, and they
   must fail if a later master change renames a section without a contract update.
10. Update `bootstrap.md`: `scripts/forge/` module directory and `scripts/forge.json` rows in
    the install table, plus a copy step; keep `{driver-script}` as the entry path.
11. Re-run the full suite and the golden parity; merge `forge-v2/p0-rebase` to `master`.

## Phase hazards

- **The parity golden is only as good as its coverage.** Four variations plus the ideal run
  touch every `processAfter*` branch except the cap paths; caps change in P3 anyway, so do
  not add cap scenarios here — add them as ACs in P3 instead of pretending to pin them.
- **Template re-derivation invites paraphrase** (H9). The check is mechanical
  (AC-P0-5) for tokens and section names, and review-only for prose quality; a paraphrased
  instruction that still names the right sections passes the test and fails the agent, so
  batch (a) gets a second reviewer against `master:commands/forge.md` line by line.
- **Deleting the dispatcher strands the autopilot** (H5). The header in step 7 is the
  mitigation until P4; do not "fix" the autopilot in between.

## Out of scope

- Any behavior change, including the ones later phases want (no validators, no config file
  resolution, no stdin, no recovery ladder).
- `doctor`, `--policy`, pi template, README and diagram work.
- Touching `docs/workflow/`, `.gitignore`, `docs/lessons/`.
- Editing the 81 legacy tests beyond the file rename.

## Open questions

- **[RESOLVED]** Node floor: **20**, written into `bootstrap.md` and enforced as
  `contract.mjs` `NODE_FLOOR_MAJOR` (checked by `doctor`). Measured: everything passes on 20.19.2
  and 22.23.2. The discovery difference is real but is about the **command**, not the code —
  `node --test "tests/scripts/**/*.test.mjs"` relies on Node 22 expanding the glob; on 20 the quoted
  pattern is taken literally and nothing runs. `bootstrap.md` carries both forms.
- **[RESOLVED]** `skills/curate-learnings` reads and writes `docs/lessons/` (SKILL.md:15) and expects
  nothing to be gitignored there. P5's `.gitignore` ignores only `/docs/workflow/` and `/docs/nightly/`,
  so the lessons stay versioned — the intended state.
