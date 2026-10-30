# Run 20261030-154515 — Forge v2 Phase 1 (manual)

**Not a `/forge` run.** Phase 1 of the v2 plan is hand-implemented, like P0: the phase changes the
driver that later phases exercise through the pipeline. This directory records the work in pipeline
style for traceability; the per-stage handoff files a real run would contain are absent because no
stage agent was invoked.

- Branch: `forge-v2/p1-never-die` (from P0 HEAD `67f4b7e`)
- Phase detail: `docs/todo/phases/phase-1-never-die.md`
- Design: `docs/todo/forge-driver-v2-design.md` — D3 (recovery ladder), D4 (content fingerprints),
  D6 (stdin answers), D13 (interpretation visible to the user)
- Changelog: `docs/changelog/20261030-forge-driver-v2-p1-never-die.md`
- Tracker: `docs/todo/forge-driver-v2-tracker.md` — P1 section, 14/14 checked

## Commits

| Commit | What |
| --- | --- |
| `2292095` | `parseHandoff` + `validateHandoff` — F17 closed, bare form is canonical |
| `7dd42d5` | atomic `saveState`, corrupt-state message, bare-form fixtures (AC-P1-13) |
| this commit | recovery ladder, fingerprints, `interpret.mjs`, stdin channel, filesystem mode detection, `commands/forge.md`, AC-P1-4…14 |

## What was built

`scripts/forge/handoff.mjs` — three-form parser that never throws, contract-driven validator,
`fingerprint()` (size + content hash) for staleness.

`scripts/forge/interpret.mjs` — answer resolution: exact → prefix → ordinal → keyword → free text,
with the judgment reported in `interpretation`.

`scripts/forge/machine.mjs` — the ladder: absent / stale / unparsable / invalid handoff re-invoke the
same stage with a `## Correction required` block; three attempts open `agent_output_invalid`; a host
slip re-emits the pending action; a repeated slip returns `wait`.

`scripts/forge/run.mjs` — mode from the filesystem, run directory created after the decision,
`mode_ambiguous` for a path that does not exist.

`scripts/forge/state.mjs` — tmp+rename publish, `invocations`/`retries`/`repeat_count`/`pending_action`.

`scripts/forge-driver.mjs` — stdin first, `--user-response` as fallback; a valueless flag is no answer.

`commands/forge.md` — host contract for `wait`, `note`, `interpretation`, stdin piping.

## Method: pin, then break on purpose

Goldens from P0 stayed the arbiter. `ideal.jsonl` is byte-identical to the P0 baseline: the happy path
did not change, which is the phase's own test for "the recovery work stayed off the main road". The
other four differ only in the `done` summary's file list, traced to fixture payloads, not routing.

Legacy tests that pinned the old fatal behavior were deleted or rewritten in the same commit as the AC
replacing them, with the AC id in the comment. Ten went; the shared-escalations-budget fixture was
rewritten rather than deleted, because the driver caught it writing the same bytes twice.

## Deviations from the phase document

1. **AC-P1-14 allows `done`.** A run that legitimately finished answers `done`; that is not a fatal
   outcome. The rule under test — no `error`, no exit 1 — is unchanged.
2. **`next --run <dir>` with no state file is still `error`.** The driver cannot infer which run was
   meant. D3 reserves `error` for exactly this case. `mode_ambiguous` is answered by re-running
   `start` with the choice on stdin, and the `note` field says so.
3. **`COMMON_HANDOFF_FIELDS` split into required and conditional.** The escalate trio is `null` in
   master's own healthy-handoff template; requiring it would reject every good payload.

## Result

Suite: 107 pass / 0 fail / 47 skipped (P2–P5 stubs). Golden parity verified after every commit.
Phase gate met: P1 is ready to merge.
