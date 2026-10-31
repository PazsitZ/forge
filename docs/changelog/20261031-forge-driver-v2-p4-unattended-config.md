# Forge v2 Phase 4 — One machine, two answer sources

## Context

Phases 0–3 made the driver survive and explain itself. It still assumed somebody was there. Every
gate stopped, and on a Tuesday at 02:00 there is nobody to answer — which is exactly the gap take 1
filled badly, with an LLM reading a rules section and a shell script grepping plan text for tags.
Both were abandoned for good reasons (F1, F2: the model complied by feel and the script owned routing)
and both were load-bearing for the nightly.

D9's resolution is that the policy must be code: a table over gate facts, no model in the decision,
and a refusal instead of a guess wherever the table has no row. The phase also settles two debts the
earlier phases inherited — paths, which were invented per-call or left as bootstrap placeholders that
silently became directories, and install health, which had no check beyond "run something and see".

Four things land together for that reason: the policy pair, configuration, `doctor`, and the guard
hook. The nightly then stops being a second orchestrator and becomes an executor of the driver's
actions, which is the thing the whole rewrite was for.

Decisions: D9 (policies in code), D5 (config resolved by the driver), plus the settled 2026-10-19
answer that unattended `docs_sync` is `Skip`.

---

## What changes

### `scripts/forge/policy-human.mjs` / `policy-auto.mjs` *(new)*

Both expose `resolve(descriptor) → {choice, reason, send_back?}`. The human policy returns
`choice: null`, which is the machine's instruction to leave the gate waiting — P3's behaviour,
unchanged, and the reason the default costs nothing. Putting the refusal in a module rather than in
`if (policy === 'auto')` inside the routing is what keeps R-P4-1 honest: a third policy is a file.

The auto policy is a table keyed by gate id. A clean plan is approved; `[BLOCKING]` aborts. A review
with findings sends the work back once, and a second round of findings aborts quoting them. A failed
test result goes back; a test-writer's `unsure` proceeds, since the tests exist and pass. `docs_sync`
skips and names the documents it left. `coder_unsure`, `agent_output_invalid` and `rework_cap` have no
row, and a gate with no row aborts naming its id and its artifact — so a gate added by a later phase
cannot be answered by an unattended run until someone writes and tests the row.

The send-back allowance is one per gate per run (`AUTO_SEND_CAP`), counted in `state.auto_sends`
rather than in a log file the caller has to remember. take 1's `gate.sh` had the same allowance; here
it survives a crash, which it did not there.

### `scripts/forge/machine.mjs` *(modified)*

`gateDescriptor(gate, state)` builds the facts a policy is allowed to see — validator problems, the
machine-readable verdict from `verdicts[stage]`, blocking count, pending docs, test result, send-back
usage. Never artifact prose: a plan that *says* it is safe must not talk a policy into approving it.
`policyAnswer` is now the single door a gate goes through, from both the live route and a resumed one,
and the answer re-enters through the same `GATE_HANDLERS` a typed human answer uses. One routing
machine, two answer sources — that is AC-P4-12, and it holds because there is no second path.

A policy that throws is a bug in the policy, so it does not take the run down: the exception lands on
the trail and the human gets the gate. Under the human policy the payload carries `policy` plus `auto`,
the choice the table would have made and why — a preview, printed by the host, never a replacement for
the gate.

### `scripts/forge/config.mjs` + `scripts/forge.json` *(new)*

Resolution order CLI → environment → `scripts/forge.json` → defaults, with the winning source reported
per key. `agentsDir` / `commandsDir` / `promptsDir` / `skillsDir` resolve against the driver's checkout,
because they are the install; `docsDir` / `workflowDir` resolve against the project being run, because
they are yours. That split is what lets one install drive any number of projects, and it is why config
had to exist before `doctor` could have anything to check.

A value still containing `{` or `}` is fatal at startup and names the key — the leftover-placeholder bug
that this whole rewrite started with, now caught before a directory gets made. `maxRework` must be a
positive integer, and `start` pins it into `state.max_rework`, so editing the file halfway through a run
cannot move the ceiling under a loop that is already running.

### `scripts/forge/doctor.mjs` + the `doctor` verb *(new)*

Nine checks — config, node floor, modules, templates, agents, skills, run-directory writability, artifact
path, and the guard hook — reported as one JSON action, and `doctor` reports only: it will not `mkdir`
its way to green. Exit code is 0 or 1, the single deliberate exception to P3's "exit 0 unless error",
because a nightly preflight needs to branch on it.

`installProblems` is the same list `start` uses, so the install health `doctor` describes is the health
`start` demands; a refusal creates nothing and points at `doctor` for detail. The templates check knows
the difference between a placeholder the driver fills and one the install was supposed to fill, and the
modules list is generated from the directory rather than remembered — the first run of `doctor` caught
two modules that had been written down wrong.

### `hooks/tool_guard.py` *(new)*

A `PreToolUse` hook, tracked in this repository, with `nightly-settings.json` pointing at the installed
path and `bootstrap.md` copying `hooks/`. It blocks force pushes (allowing `--force-with-lease`), hard
resets, `git clean -f`, recursive deletes of root/home/system paths, `sudo`, writes outside the project
root, piping a URL into a shell, package publishing and closing PRs; it allows ordinary test, commit and
worktree commands, and it fails open on a malformed payload so a host protocol change cannot stop every
nightly at once. Every block carries a reason written for the model to act on, not a regex.

`doctor`'s hook check exists because a guard the install never copied is the same as no guard, which is
the phase hazard in one line.

### `scripts/nightly/nightly-forge.sh` *(rewritten)*

It no longer routes. It preflights — tracked pipeline files, then `doctor` — starts the run with
`--policy auto`, then loops: run the agent the action names, hand control back, repeat, bounded by
`MAX_TURNS`. An `ask_user` means the policy table had no row, so the story fails with exit 2 and
`events.jsonl` names the gate; `done` is 0; timeout is 124/137. The story verdict comes from the driver's
exit code rather than from a model's prose about what it did.

That answers the phase's open question about invoking the thin executor: directly, in bash. Invoking it
as `/forge --policy auto` would put a model back in the routing seat to save four lines of shell.
`gate.sh` is deleted, and the per-story cost and session id from Claude's JSON envelope went with it —
a driver-driven story is several sessions, and summing them in the runner would be new bookkeeping, not
a port.

### `scripts/nightly/handoff_json.mjs` *(new)* + `report.py` *(modified)*

The adapter prints parsed handoffs as JSON using the driver's own `parseHandoff` /
`validateHandoff`, so there is one handoff grammar in the repository. `report.py` calls it instead of
running its own regex — the old one matched only the fenced shape and silently read take 1's bare JSON as
an empty file — and reads gate decisions from `events.jsonl` instead of `.autopilot-gates.log` and the
plan's `## Autopilot decisions` section. Reports gain a Policy column, an owner line under each gate, and
an attention section for validator overrides, handoff defects and skipped documents. A damaged handoff
arrives as a defect row rather than as a stage that never ran.

### `scripts/forge/contract.mjs` *(modified)*

Added: `POLICY`, `POLICIES`, `AUTO_SEND_CAP`, `AUTO_SEND_BACK`, `AUTO_DEFAULTS`, `AUTO_FIELDS`,
`DOCTOR_CHECKS`, `DOCTOR_STATUS`, `NODE_FLOOR_MAJOR`, `TEMPLATE_PLACEHOLDERS`, `ACTIONS.DOCTOR`,
`VERB.DOCTOR`. `DRIVER_MODULES` now lists the seventeen modules that actually exist.

### Docs

`README.md` gains *Unattended runs* and *Configuration*; `bootstrap.md` gains the new modules, the
`forge.json` and `hooks/` copy rows, a configuration section, and installs verified by `doctor` instead of
by `--help` output. `commands/forge.md` gains the rule that the host never passes `--policy`, prints the
policy and its preview with every gate, and on an install refusal runs `doctor` and reports it rather
than retrying. `docs/workflow-template.md`'s `policy` field stops being reserved: under `auto` the
decision rides on the same `answer` / `interpretation` fields a human decision uses.

### Tests

`tests/scripts/acceptance/phase-4.test.mjs` — 12 landed scenarios, AC-P4-1..12. `p4_single_machine_property`
is the one to read: a host that answers each gate with exactly what the preview said the policy would
choose must produce the same routing as the policy itself, gate positions included.
`p4_auto_no_guessing` runs `coder_unsure` through the CLI and unit-checks the gates a scripted run cannot
reach, plus an invented gate id. `p4_config_resolution` asserts both that the override works and that a
placeholder leaves an empty directory. `p4_nightly_thin_runner` greps the live surfaces for the retired
names and then renders a harness run directory through `report.py`.

Policy and config arrive through the real CLI — `start --policy`, `FORGE_*` in the child's environment —
never by editing state, because the claim being tested is that a run honours what it started with.
Goldens were re-baselined: gate actions now carry `policy` and `auto`, which is R-P4-6 and was expected
by the phase step.

---

## Deviations

- **`coder_user_fix` is not a gate id.** AC-P4-5 names it; in v2 it is a ledger cause, and the gate that
  fires when a budget runs out is `rework_cap`. AC-P4-5 is covered by the two live gates that do exist
  (`coder_unsure`, and the abort for a gate with no row) plus unit aborts for `rework_cap`,
  `coder_user_fix` as an unknown id, and a deliberately invented id.
- **`--policy` belongs to `start` only.** Later verbs read it back from state; a resumed run cannot be
  moved from `human` to `auto` by whoever typed the next command.
- **An ambiguous `start` under `auto` aborts.** The mode ambiguity gate fires before a run directory
  exists, so there is nothing to park the decision in, and inventing a mode is the failure R-P4-4 exists
  to prevent.
- **`start` refuses an unhealthy install.** The phase asked `doctor` to exit non-zero; a nightly that
  queues 20 stories against a half-copied install discovers it 20 times, so the same check list gates
  `start` as well.
- **Nightly cost and session id are no longer recorded per story.** See above; the report column stays
  empty rather than reporting one session's cost as the story's.
- **The tool guard fails open on a malformed payload.** Fail-closed would mean a host that changes its
  hook protocol stops every nightly, including the stories that would never have been blocked.
- **`doctor` is the one verb allowed to exit non-zero without an `error` action**, because R-P4-8 asks for
  a status code a shell can branch on. Everything else keeps P3's rule.
- **Not run via `/forge`.** This phase rewrites the gate-routing core: the code that decides what a gate
  means would have been deciding the gates of the run that changed it, under a policy table that did not
  exist at the start of that run. AC-P4-12 is the substitute proof — the same machine under both answer
  sources, compared action by action. The first real dogfood should now be an ordinary feature through
  the merged driver, unattended on a scratch branch as the phase hazard recommends.

---

## Verification (2026-10-31)

| check | result |
|---|---|
| `node --test tests/scripts/acceptance/phase-4.test.mjs` | 12 / 12 pass, 0 skipped |
| `node --test tests/scripts/*.test.mjs tests/scripts/acceptance/*.test.mjs` | 155 tests — 146 pass, 0 fail, 9 skipped (P5 stubs) |
| `tests/scripts/forge-driver.test.mjs` (legacy) | 75 / 75 |
| `tests/scripts/contract.test.mjs` | 8 / 8 |
| phase 0 / 1 / 2 / 3 acceptance | 8 / 14 / 18 / 11, all pass |
| goldens | re-baselined once for `policy` + `auto` on gate actions; unchanged on the run after |
| `node scripts/forge-driver.mjs doctor` on this checkout | `{"status":"ok", …}`, exit 0 |
| `doctor` with agents/prompts/workflow broken by environment | exit 1, three named failures, `start` refuses and creates nothing |
| guard self-tests | blocks `rm -rf /`, `sudo`, plain `--force` push, `git reset --hard`, `git clean -fd`, URL→shell, writes outside root; allows `git status`, `git commit`, `--force-with-lease` |
| report path | `report.py` renders a harness run directory: stages from the adapter, gates from `events.jsonl`, `Policy: auto` |
