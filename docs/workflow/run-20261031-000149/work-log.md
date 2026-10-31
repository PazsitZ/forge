# Run 20261031-000149 — Forge v2 Phase 3 (manual)

**Not a `/forge` run.** Like P0, P1 and P2, phase 3 is hand-implemented: it changes the driver the
pipeline would drive, so driving the change through the pipeline would test the old driver. This
directory records the work in pipeline style for traceability. The per-stage handoff files a real run
holds are absent — no stage agent was invoked.

The phase document expected this phase to be the first dogfooded one (D15). It was not, for the same
reason it wasn't done for P2, and the reason is stronger here: P3 changes the emit path itself. A run
of `/forge` whose driver can log its own decisions is evidence only once the driver that logs exists;
the dogfood should be the first phase *after* this one (P4), which is what its tracker entry should
be read as needing.

- Branch: `forge-v2/p3-legibility` (from P2 HEAD `9d889b9`)
- Phase detail: `docs/todo/phases/phase-3-legibility.md`
- Design: `docs/todo/forge-driver-v2-design.md` — D8 (per-cause rework budgets)
- Changelog: `docs/changelog/20261031-forge-driver-v2-p3-legibility.md`
- Tracker: `docs/todo/forge-driver-v2-tracker.md` — P3 section, 11/11 checked

## What was built

`scripts/forge/ledger.mjs` (new) — rework budget per cause, `REWORK_CAP = 3`, over the six
`REWORK_CAUSES` ids; unknown cause throws, `resetRework` refunds one cause, `ledgerSnapshot` feeds
`status` and the cap-gate digest.

`scripts/forge/log.mjs` (new) — the single stdout door plus the append-only trail. `verb()` names a
call, `trace()` lets callees add what they know, `emit()` prints and appends `events.jsonl`,
`readEvents()` skips malformed lines instead of failing. A trail that cannot be written never aborts a
run.

`scripts/forge/contract.mjs` — `REWORK_CAUSES` became records carrying `stage`, `plain`, `artifact`,
`heading`, `advance_says`; one `rework_cap` gate replaces five; added `STATE_VERSION = 2`,
`RUN_FILES.EVENTS`, `VERB`, `TRAIL_EVENT`, `EVENT_KEYS`, `TRAIL_FOUND`, `RUN_STATUS`,
`AWAITING_LABEL`, `CLI_COMMAND`. Retired the five cap gates, `ESCALATION_STAGES`, `escalations`.

`scripts/forge/state.mjs` — version on every read, `loadStateOrRefusal` naming file, found version,
required version and the artifact-rebuild escape; never rewrites a file it refused.

`scripts/forge/machine.mjs` — one `rework()` spends every loop; `REWORK_RETRY` / `REWORK_ADVANCE`
carry the parked send-back and the consequence of proceeding; `routeAfterStage` traces routing;
rejections and validator findings trace their defect lists; `doneAction` keeps the summary so a
finished run can be reported.

`scripts/forge/gates.mjs` — `rework_cap` built from `state.rework_gate`: cause sentence, count/cap,
what `Retry` re-runs, what `Proceed anyway` hands over, digest of every spent budget plus the reason
that triggered it, `present_first` from the cause.

`scripts/forge/run.mjs` + `scripts/forge-driver.mjs` — verbs wrapped for tracing, internal calls via
untraced `*Impl`; `resumed` marker line; `status` verb (read-only, `trail: false`, exit 0 unless
refused); exit 1 reserved for `error`.

Docs — `commands/forge.md` (`status`, `cause`/`count`/`cap`, exit-code rule, never write in a run
directory); `README.md` (per-cause budgets, cap options, "Watching a run", real module layout);
`docs/workflow-template.md` (new: run-directory contents with producer and consumer, `events.jsonl`
schema and one example line per action kind).

## Verification

| check | result |
|---|---|
| `node --test tests/scripts/acceptance/phase-3.test.mjs` | 11 / 11 pass, 0 skipped |
| full explicit suite (`tests/scripts/*.test.mjs` + `acceptance/*.test.mjs`) | 155 tests, 134 pass, 0 fail, 21 skipped (P4/P5) |
| legacy `tests/scripts/forge-driver.test.mjs` | 78 / 78 |
| `tests/scripts/contract.test.mjs` | 8 / 8 |
| `node tests/scripts/record-golden.mjs` | re-baselined once — diff is `events.jsonl` in each completed run's log list |
| trail integrity | one line per printed action, all 7 golden scenarios; `status` adds none |
| read-only guarantees | `status` leaves `.forge-state.json` and `events.jsonl` byte-identical (asserted in three scenarios) |

## Deviations worth reading before P4

Six are listed in the changelog; three matter for planning.

**Two causes were wired to the wrong stage** and only driving all six causes exposed it. Anything in
P4's policy table that names a cause should be exercised, not assumed.

**`escalations` is gone**, so pre-P3 state files are refused rather than migrated. Any live run
older than this commit needs the documented escape: move the state file away and `start` on the run
directory.

**The trail records template names and defect lines, never file contents.** P4's auto-policy and
`report.py` will want to read `events.jsonl` — the schema in `docs/workflow-template.md` is the
contract, and `EVENT_KEYS` in `contract.mjs` is the code-side list.
