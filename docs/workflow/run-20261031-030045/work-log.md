# Run 20261031-030045 — Forge v2 Phase 4 (manual)

**Not a `/forge` run.** The phase document named P4 as the first phase to dogfood, and it was not run
that way. The reason is specific rather than habitual: P4 rewrites the code that decides what a gate
means. Driving that change through `/forge` would have the pre-P4 routing table deciding the gates of
the run that replaces it, and would answer nothing about the property actually under test — that one
machine serves a human and an unattended run. `AC-P4-12` is the substitute: the same driver run twice,
once with a policy answering and once with a host typing exactly what the preview said the policy would
choose, compared action by action. The first real dogfood should now be an ordinary feature through the
merged driver, unattended on a scratch branch.

- Branch: `forge-v2/p3-legibility` (P3 HEAD `d883f2f`), P4 work on top
- Phase detail: `docs/todo/phases/phase-4-unattended-config.md`
- Design: `docs/todo/forge-driver-v2-design.md` — D9 (policy in code), D5 (config in the driver)
- Changelog: `docs/changelog/20261031-forge-driver-v2-p4-unattended-config.md`
- Tracker: `docs/todo/forge-driver-v2-tracker.md` — P4 section, 12/12 checked

## What was built

`scripts/forge/policy-human.mjs`, `scripts/forge/policy-auto.mjs` (new) — one interface,
`resolve(descriptor) → {choice, reason, send_back?}`. The human policy abstains (`choice: null`), which is
P3's behaviour unchanged. The auto policy is a table: approve a clean plan, abort on `[BLOCKING]`, send a
review back once and abort on the second round quoting the findings, send failed tests back, proceed past
a test-writer's `unsure`, skip `docs_sync` naming what was left. No row, no answer — an unknown gate
aborts with its id and artifact. Send-back allowance is one per gate, in `state.auto_sends`.

`scripts/forge/machine.mjs` — `gateDescriptor` builds facts (validator problems, verdicts, blocking count,
pending docs, test result, send-back usage) and never artifact prose; `verdictSnapshot` stores the
machine-readable part of each validator result in `state.verdicts`; `policyAnswer` is the one door for a
live gate and a resumed one, and the answer re-enters through the same `GATE_HANDLERS` a typed answer
uses. A policy exception is recorded and the human gets the gate. Under `human` the payload carries
`policy` and an `auto` preview that never replaces the question.

`scripts/forge/config.mjs` + `scripts/forge.json` (new) — CLI → environment → file → defaults, source
reported per key. Install-side keys (`agentsDir`, `commandsDir`, `promptsDir`, `skillsDir`) resolve against
the driver checkout; project-side keys (`docsDir`, `workflowDir`) against the project being run. A value
still holding `{` or `}` is fatal at startup and names the key. `maxRework` is validated and pinned into
`state.max_rework` at start so a mid-run edit cannot move a ceiling under a running loop.

`scripts/forge/doctor.mjs` + the `doctor` verb (new) — nine checks (config, node floor, modules, templates,
agents, skills, run-directory writability, artifact path, hook), reported and never repaired, exit 0/1.
`installProblems` is the same list `start` demands, so a refusal creates nothing and points at `doctor`.
Its first run found `DRIVER_MODULES` naming modules that do not exist.

`hooks/tool_guard.py` (new) — `PreToolUse` guard, tracked here, referenced by `nightly-settings.json` and
copied by `bootstrap.md`. Blocks force push (allowing `--force-with-lease`), hard reset, `git clean -f`,
recursive deletes of root/home/system paths, `sudo`, writes outside the project root, URL→shell, publishing.
Reasons are written for the model to act on. Fails open on a malformed payload.

`scripts/nightly/nightly-forge.sh` — rewritten as an executor: preflight tracked files then `doctor`,
`start --policy auto`, loop over the driver's actions bounded by `MAX_TURNS`, verdict from the exit code
(0 complete, 2 a gate reached an unattended run, 124/137 timeout, else failed). `scripts/nightly/gate.sh`
deleted; the retired autopilot command removed from a live surface (it had gone untracked at step 0 —
backup at `~/repo/.forge-backups/forge-autopilot.md.20261031`).

`scripts/nightly/handoff_json.mjs` (new) + `report.py` — the adapter exposes the driver's
`parseHandoff`/`validateHandoff` as JSON, so one handoff grammar exists; `report.py` reads handoffs
through it and gate decisions from `events.jsonl`, and gains a Policy column plus an attention section for
overrides, handoff defects and skipped docs. Its old regex read only the fenced shape, and the old
`.autopilot-gates.log` and `## Autopilot decisions` paths are gone.

Docs — `README.md` (*Unattended runs*, *Configuration*); `bootstrap.md` (new modules, `forge.json` and
`hooks/` copy rows, configuration section, installs verified by `doctor`); `commands/forge.md` (never pass
`--policy`, print the policy and its preview, on an install refusal run `doctor` and report it);
`docs/workflow-template.md` (the `policy` trail field is no longer reserved — under `auto` the decision
rides the same `answer`/`interpretation` fields a human decision uses).

## Verification

| check | result |
|---|---|
| `node --test tests/scripts/acceptance/phase-4.test.mjs` | 12 / 12 pass, 0 skipped |
| full explicit suite (`tests/scripts/*.test.mjs` + `acceptance/*.test.mjs`) | 155 tests, 146 pass, 0 fail, 9 skipped (P5) |
| legacy `tests/scripts/forge-driver.test.mjs` | 75 / 75 |
| `tests/scripts/contract.test.mjs` | 8 / 8 |
| phase 0 / 1 / 2 / 3 acceptance | 8 / 14 / 18 / 11 pass |
| `node tests/scripts/record-golden.mjs` | re-baselined for `policy` + `auto` on gate actions; stable on the next run |
| `node scripts/forge-driver.mjs doctor` | `status: ok`, `failures: []`, exit 0 |
| `doctor` with a broken install | exit 1, three named failures; `start` refuses and creates no run directory |
| guard self-tests | blocks `rm -rf /`, `sudo ls`, `git push --force`, `git reset --hard`, `git clean -fd`, `curl … \| sh`, write to `/etc/passwd`; allows `git status`, `git commit`, `--force-with-lease` |
| `report.py` on a harness run directory | stages from the adapter, gates from the trail, `Policy: auto` |

## Notes for P5 and for the first real unattended night

**The policy sees facts, not prose, and that is a contract with the validators.** `gateDescriptor` reads
`verdicts[stage]`, which is what validators choose to expose. A new validator that returns a verdict a
policy row does not understand will read "clean" and approve. When P5 touches validators, the auto table
needs the same review it would need for a new gate.

**`docs_sync` under `auto` leaves documents pending, and the report says so.** Skipping is the settled
behaviour, not a silent pass: the skipped names reach `state.docs_skipped`, the done summary, and the
morning report's attention section. Whoever reads the report is the review that unattended mode cannot do.

**A nightly gate is a bug, and exit 2 is how it shows.** The runner refuses to answer, so an
overnight failure with reason "a gate reached the run under `--policy auto`" means the table has no row —
read the gate id out of `events.jsonl` and write the row, rather than debugging the model.

**Not dogfooded.** Nothing in this phase has been exercised by a real agent session. The first unattended
night should run one story on a scratch branch with the report read by hand the next morning, which is the
phase document's own hazard note.
