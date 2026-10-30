# Forge v2 Phase 0 — Pipeline Contract and Driver Module Split

## Context

`/forge`'s control flow lives in `scripts/forge-driver.mjs`. Since the script-driven rewrite (C3,
2026-07-23) that file grew into a single 636-line module that owned everything at once: state
read/write, handoff parsing, gate definitions, stage routing, prompt rendering and CLI dispatch.
Two costs showed up as a result.

The first is vocabulary drift. Gate ids, stage names, option labels, certainty grades and handoff
field names were each written out as string literals in several places — the gate table, the
per-stage processors, the resume path, the summary composer. `agents/*.md` is the authority for
those spellings, and when it changed, only some of the copies followed. The same class of bug had
already been fixed once in `scripts/prompts/` (a `grill-me` reference left behind when the skill was
renamed `interview-me`, and a `{changelog-dir}` token that bootstrap never substitutes because the
real placeholder is `{docs-dir}`). Prose fixes in the agent docs silently desynchronised from the
driver.

The second cost was untestability. Because routing lived inside a file that also ran a CLI on
import, the only way to exercise the pipeline was to spawn the driver and assert on individual
replies. A change could move one reply and still break a later step in a loop nobody tested.

Phase 0 of the v2 design (`docs/todo/forge-driver-v2-design.md`, decision D2) addresses both:
extract a single contract module that owns the vocabulary, split the driver into modules along the
existing seams, and pin behavior with golden transcripts before the split so that "the split changed
nothing" is a checked claim rather than an assertion. Phase 0 changes structure and vocabulary
placement only — no behavior, no new capabilities. Those belong to phases 1–5.

---

## What changes

### `scripts/forge/contract.mjs` *(new)*
Single source of truth for pipeline vocabulary, derived from the JSON front-matter blocks and
narrative headings in `agents/*.md`. Exports `STAGES` / `STAGE_ORDER` / `RESUME_SCAN_ORDER`,
`ACTIONS`, `AWAITING`, `AFTER_PLANNER`, `CERTAINTY`, `STATUS`, `TEST_RESULT`, `REWORK_CAUSES`,
`RUN_FILES`, `HANDOFF_FILE`, `ARTIFACTS`, `SUMMARY_LOG_FILES`, `HANDOFF` (per-stage required and
optional fields plus their enums), `SECTIONS`, `NARRATIVE_FIELDS`, `TEMPLATES`, `OPTION`, `GATES`
(header, options, generic question, follow-up prompt, artifact and producing stage for each gate),
`GATE_ID`, `GATE_IDS`, `GATE_HANDOFF_STAGE`, `MODE`, `SUMMARY_STAGES_LINE`, `ESCALATION_STAGES`.

Two rules keep it honest. Every consumer references the contract instead of restating a value, and
the tables are keyed by computed reference (`[STAGES.QA_REVIEWER]:`, `[GATE_ID.plan_approval]:`) so a
new spelling appears in exactly one place. Gate `artifact` and `stage` fields let the machine resolve
"which file answers this gate" by lookup rather than a hardcoded switch.

### `scripts/forge/{config,util,state,handoff,templates,gates,machine,run}.mjs` *(new)*
The driver split along its existing seams, bodies moved rather than rewritten.

- `config.mjs` — on-disk locations: `{workflow-dir}` (still a bootstrap placeholder, resolved at
  install time), the state filename, and `scripts/prompts/`.
- `util.mjs` — `DriverError`, `nowTs` / `nowIso`, `stripTrailingSlash`, `errorAction`.
- `state.mjs` — `statePath` / `loadState` / `saveState` / `seedState`. The `.forge-state.json` shape
  is unchanged; golden transcripts and the legacy suite both read it.
- `handoff.mjs` — `readHandoffJson` (the fenced JSON block the machine routes on), `extractSection`,
  `extractField`, `deriveConcern` / `deriveConcernFromHandoff` (the narrative it quotes to the user).
- `templates.mjs` — `loadTemplate`, `renderTemplate`. Substitutes only the tokens it is handed, so
  bootstrap placeholders survive to the install step instead of being resolved twice.
- `gates.mjs` — `matchOption` (longest-label-first prefix match) and `resumeGateQuestion`.
- `machine.mjs` — `invokeAgent`, `askUser`, `GATE_HANDLERS` (the routing each gate option produces),
  the `processAfter*` per-stage handlers, `routeAfterStage`, `composeSummary`,
  `reRenderPendingInvoke`.
- `run.mjs` — the verbs: `doStart`, `doResume`, `doNext`.

Dependency direction is one-way: `run` → `machine` → `gates`/`handoff`/`templates` → `contract`.
Gate handlers live in `machine.mjs` rather than `gates.mjs` because they call `invokeAgent` and
`askUser`; putting them beside the gate data would have made `gates` and `machine` import each other.

### `scripts/forge-driver.mjs` *(modified)*
Reduced from 636 lines to a CLI entry point: `parseArgv`, verb dispatch, one JSON line on stdout,
exit code. It decides nothing. The public interface is unchanged — `start --args "<task>"` and
`next --run <dir> [--user-response "<text>"]`, with resume reached by passing a run directory to
`start`.

### `tests/scripts/fake-host.mjs`, `tests/scripts/record-golden.mjs`, `tests/scripts/golden/*.jsonl` *(new)*
A driver-only host simulator and the golden transcripts it pins. `fake-host.mjs` spawns the real
driver as a subprocess and answers `ask_user` actions from a script, writing one normalized JSON
line per step (drop `run_dir`, `ts`, and `task_prompt`, which embed timestamps and temp paths).
`record-golden.mjs` writes the five transcripts: `ideal`, `revise`, `coder-unsure`, `review-fix`,
`test-bounce`. These are deliberately recorded **before** the split, so they pin pre-split behavior
rather than bless whatever the refactor happened to do. The harness also asserts handoff compliance
against `HANDOFF`, which is where it proves useful later: it fails loudly on a handoff the machine
routes on but nobody declared.

### `tests/scripts/contract.test.mjs` *(new)*
Enforces the contract from both directions.

- *Purity* — scans every `.mjs` under `scripts/` except `contract.mjs` and fails on any string
  literal equal to a contract value. Without this the contract is a copy of the literals rather than
  their source, and drift returns unnoticed. Comments are stripped before scanning so prose that
  mentions a value is not flagged, and the entry point's `start` / `next` verbs are exempt as CLI
  surface (they come from `commands/forge.md`, not the pipeline vocabulary).
- *Consistency* — every gate id has data, an `OPTION`-valid option set and a handler; `GATES` and
  `GATE_IDS` agree; `GATE_HANDOFF_STAGE` links point at real stages whose handoff filenames have not
  drifted; `RESUME_SCAN_ORDER` is most-recent-first with planner as the fallback; `HANDOFF` required
  and optional sets do not overlap and every enum field is also required; every `TEMPLATES` entry
  exists on disk; `SUMMARY_LOG_FILES` names only artifacts some stage produces.

---

## Verification

- `node --test tests/scripts/contract.test.mjs` — 8/8 pass.
- `node tests/scripts/test_forge-driver.mjs` — 81/81 legacy tests pass, unchanged across every
  commit of this phase.
- `node tests/scripts/record-golden.mjs` after each step produced transcripts byte-identical to the
  pre-split baseline, for all five scenarios. This is the load-bearing check: the split is a
  structural move with no observable change.

Two regressions were introduced during the split and caught by the pinned behavior rather than
patched around. The rewritten entry point invented a `--run-dir` flag and a `resume` verb where the
real CLI takes `--run` and reaches resume through `start`; and `doResume` re-emitted an open gate
through a new local helper that skipped `askUser`'s unknown-gate validation. `parseArgv` was
rewritten when it should have been moved verbatim, and was restored from `git show`. The episode is
the argument for pinning behavior before refactoring: both would have shipped as silent interface
breaks.

## Deliberately unchanged

Behavior, gate wording, escalation caps (3), state file shape, and the CLI interface are all
untouched. Phase 0 buys structure only.

## `tests/scripts/acceptance/phase-{0..5}.test.mjs` *(new)*
`phase-0.test.mjs` implements the eight AC scenarios under their documented ids
(`p0_agents_match_master` … `p0_bootstrap_modules_documented`). Phases 1–5 land as stubs carrying
their own scenario lists and skip reasons, so the naming convention and the shape of the remaining
work are visible in the tree (R-P0-6).

The AC-P0-4 check (`p0_contract_agents`) earned its place on first run: it found that
`HANDOFF[docs-writer]` inherited `escalate`, `escalate_to` and `escalate_reason` from the shared
field list, which `agents/docs-writer.md` does not declare and `processAfterDocsWriter` never reads
— docs-writer is the terminal stage of the human flow and never hands back. The fields are removed
and its table now spells its fields out. This is the same invented-field class that produced the
earlier bogus "docs-writer handoff non-compliant" warnings.

## Still open in phase 0

- **AC-P0-8 partial.** `bootstrap.md` gained an *Install layout* section: a table of
  `scripts/forge-driver.mjs`, `scripts/forge/`, `scripts/prompts/` and `scripts/forge.json`, a
  `cp -R` copy step, and an import-error smoke check. The `forge.json` row is marked **does not
  exist yet — added by P4**, because listing a missing file in an install table makes every
  bootstrap that follows it fail. It becomes a real row when D8 lands the file.
- **R-P0-4 prose review.** All 12 templates pass the mechanical contract check unchanged — no token
  outside the shared var list, every referenced `.md` in `ARTIFACTS`, handoff instruction present —
  so no re-derivation was needed. What a test cannot do is hazard H9's job: "a paraphrased
  instruction that still names the right sections passes the test and fails the agent". Batch (a)
  still needs the second human reviewer against `master:commands/forge.md`.
- **`node --test tests/scripts/` cannot pass on Node 22.23.2.** A directory argument goes to the
  module loader (`Error: Cannot find module …/tests/scripts`), reproduced in a scratch project with
  and without `package.json`; `node --test` (recursive) and `node --test "tests/scripts/*.test.mjs"`
  both work and discover everything. `p0_suite_discovery` asserts the naming convention plus a
  single-file legacy run instead. A second discovery gotcha bites any test that spawns the runner:
  `NODE_TEST_CONTEXT` is inherited by the child, which reads its mere presence as "I am nested" and
  suppresses the TAP summary — it must be deleted from the child env, not blanked.
- **Untracked files.** `commands/forge-autopilot.md` now opens with a deprecation header naming P4
  as its replacement, and `agents/dispatcher.md` is gone — but `forge-autopilot.md` (like
  `scripts/nightly/`) is untracked in this checkout, so that header is disk-only and the P0 gate
  cannot enforce it for a fresh clone.
