---
status: current
date: 2026-10-31
tags: [manual-test, workflow, orchestrator, forge-driver, acceptance]
source_doc: docs/todo/forge-driver-v2-plan.md
---

# Manual test scenario — pre-merge walkthrough for the v2 driver

A human-sized pass over the pipeline that the automated suite cannot make: the suite drives a
`fake-host` through canned actions, this file drives the **real CLI** through real artifacts. Run it
before merging anything that touches `machine.mjs`, `gates.mjs`, `interpret.mjs`, `handoff.mjs`,
`validators.mjs`, `policy-*.mjs`, `scripts/prompts/**`, or `commands/forge.md`.

Time: ~20 min for the scripted half (no model, deterministic, every expectation below is a real
captured output), plus ~30 min per live host run.

**Two halves, two questions.**
- Part 1 (scripted) asks: *does the machine route correctly?* You hand-write the agent logs, so
  every input is exact and every expectation is checkable.
- Part 2 (live host) asks: *do the prompts produce logs the machine accepts?* No fixture can answer
  that, because a fixture is written to whatever the parser expects.

## 0. Setup

```sh
FORGE=/path/to/forge                       # the checkout under test
D="$FORGE/scripts/forge-driver.mjs"
rm -rf /tmp/forge-manual && mkdir -p /tmp/forge-manual/proj && cd /tmp/forge-manual/proj
git init -q . && printf 'def count(text):\n    return len(text.split())\n' > wordcount.py
```

Every scenario starts a fresh project unless it says otherwise. `RUN` holds the run directory:

```sh
RUN=$(node "$D" start --args "add summarize() to wordcount" --root "$PWD" \
      | python3 -c 'import json,sys;print(json.load(sys.stdin)["run_dir"])')
```

---

# Part 1 — scripted driver walkthrough

## M-1 Doctor: pass, then failure, then refusal

```sh
node "$D" doctor
```

**Expect** `"status":"ok"` and nine checks (`config, node, modules, templates, agents, skills,
workflow_dir, artifact_path, hook`), each `"ok":true`. Read the `config` line: it names which source
each path came from — a path you did not choose means a stale `FORGE_*` in your shell.

```sh
FORGE_AGENTS_DIR=/tmp/nope node "$D" doctor; echo "exit=$?"
FORGE_AGENTS_DIR=/tmp/nope node "$D" start --args toy --root "$PWD"
```

**Expect** `"status":"fail"` with `agents` the failing check, `exit=1`, and `start` answering
`"action":"error"` with `"Nothing was created."` — then prove it: `ls docs/workflow` must not exist.
A preflight that warns but runs is worse than no preflight.

## M-2 Happy path to `done` (human policy)

`start` answers `invoke_agent / planner`. Write the artifacts a planner would write — this is the
format `agents/planner.md` declares, bare JSON, a line of `---`, then narrative:

```sh
cat > "$RUN/plan.md" <<'EOF'
## Context
wordcount.py has no summarize().
## Scope
Add summarize() to wordcount.py.
## Reachability
| symbol | in scope |
|---|---|
| wordcount.py:1 | yes |
## Hazards
none
## Requirements
Return the three most frequent words.
## Implementation steps
1. Add summarize().
## Out of scope
CLI changes.
## Open questions
none
EOF
cat > "$RUN/planner.md" <<'EOF'
{"agent":"planner","ts":"2026-10-31T15:55:00+01:00","status":"done","certainty":"sure","escalate":false,"escalate_to":null,"escalate_reason":null,"log_path":"planner.md"}
---
## did
- researcher: "existing helpers?" -> "none found"
EOF
node "$D" next --run "$RUN"
```

**Expect** `ask_user / plan_approval` carrying:
- `present_first.path` pointing at `plan.md` — an absolute or project-relative path that exists;
- `options: ["Approve","Revise","Abort"]`;
- `auto: {"choice":"Approve","reason":"the plan validator reported no problems"}` — the courtesy
  preview of what the unattended rule would have done;
- **no** plan text inlined in the payload. If the payload contains the plan body, that is a
  regression against D6/AC-P2-2.

Answer and continue through the pipeline. Each step lists the artifact you write and what must come
back:

| # | write into `$RUN` | answer | expect next |
|---|---|---|---|
| 1 | — | — | `invoke_agent planner` |
| 2 | `plan.md`, `planner.md` (above) | — | `ask_user plan_approval` |
| 3 | — | `Approve` | `invoke_agent coder` |
| 4 | `coder.md` — required `files_touched`, and a `## state` block with a `tests:` line | — | `invoke_agent qa-reviewer` |
| 5 | `review-findings.md` (`## summary` → `overall: clean`, plus one `### <file>` with `status: clean`) and `qa-reviewer.md` (`findings_path`) | — | `ask_user review_approval`, `digest: ["review verdict: clean"]` |
| 6 | — | `Approve` | `invoke_agent test-writer` |
| 7 | `test-writer.md` (`test_files`, `test_result: "pass"`) | — | `invoke_agent docs-writer` |
| 8 | `docs-writer.md` (all twelve required fields; `docs_pending: ["docs/living.md"]`, `certainty: "unsure"`) + `docs-updates.md` + a real `docs/changes/20261031-*.md` | — | `ask_user docs_sync`, `digest: ["needs a decision: 1", "pending: docs/living.md"]`, `auto: {"choice":"Skip",…}` |
| 9 | — | `Skip` | `done` |

`coder.md` for step 4:

```sh
cat > "$RUN/coder.md" <<'EOF'
{"agent":"coder","ts":"2026-10-31T15:58:00+01:00","status":"done","certainty":"sure","escalate":false,"escalate_to":null,"escalate_reason":null,"log_path":"coder.md","files_touched":["wordcount.py"]}
---
## did
- implemented summarize()
## state
- tests: not-run (coder does not edit tests)
EOF
```

**Check the `done` summary by hand.** It must name: files written, `test result:`, the changelog
path, living docs applied / pending / skipped (with `docs/living.md` under **skipped**), the design
doc line, and every run log including `docs-updates.md`. A summary missing the skipped list is F6
coming back.

## M-3 Revise, freshness, and the per-cause cap

From a fresh M-2 run, at `plan_approval`, send the plan back three times with a different
instruction and a genuinely different `plan.md` each round:

```sh
for n in 1 2 3; do
  # rewrite plan.md (change ## Requirements) and planner.md (change ts + the researcher bullet)
  node "$D" next --run "$RUN"     # -> ask_user plan_approval
  echo "Revise: tighten requirement $n" | node "$D" next --run "$RUN"   # -> invoke_agent planner
done
node "$D" next --run "$RUN"       # after the 4th plan is written
```

**Expect on the 4th gate**: `ask_user rework_cap` with
`digest: ["rework spent — planner_revise: 3/3", "last reason: tighten requirement 3"]` and options
`Retry / Proceed anyway / Abort`. Nothing else moved: the coder budget stayed free (R10).

`Retry` must refund that cause — `status --run "$RUN"` then shows
`planner_revise: {"count":0,"cap":3}` while the other five causes stay 0.

**Freshness check, in the same run**: answer a gate, then call `next` again without changing the
artifact:

```sh
node "$D" next --run "$RUN"
```

**Expect** the pending action re-sent with
`"note":"Nothing new has happened since the last call, so the pending action was not repeated…"` —
never a second copy of the work. Then, if you write an *identical* handoff after an invoke, expect
the re-invoke note `"<file> is unchanged since the previous round — it is the artifact the last
invocation already consumed"`. A Revise accepted against a stale plan is F3; F3 is what ended take 1.

## M-4 How an answer is read

Each line is one `printf '%s' "<text>" | node "$D" next --run "$RUN"` at a `plan_approval` gate
(options `Approve / Revise / Abort`). The gate must never die, and every judgment call must be
echoed in `interpretation`.

| answer | expected read |
|---|---|
| `Approve` | exact match, no `interpretation` |
| `2` | `Revise`, `interpretation` names "option 2 of 3 by position" |
| `Revise: rename to top_words` | `Revise`, follow-up carries the text **verbatim** |
| `the retry logic is wrong` | `Revise` via the free-text branch, text verbatim, `interpretation` says no label matched |
| `Abort` | `abort` action, run stops, `status` still readable |
| *(empty stdin)* | gate re-emitted with a note, exit 0 — never `error` |
| `   ` (whitespace only) | same as empty |
| `Fix: rename to top_words` at `plan_approval` | `Revise` via the free-text branch — this gate routes unmatched text to its rework option, deliberately |
| `Fix: rename to top_words` at `agent_output_invalid` (no free-text branch) | gate re-emitted, `note`: `"Fix: rename to top_words" matched no option and this gate has no free-text branch. The options were: Retry, Proceed anyway, Abort`, exit 0 |

**Injection check.** Pipe an answer containing shell metacharacters and confirm nothing executed:

```sh
printf 'Revise: use $(touch /tmp/PWNED) and `id` and "quotes"\n' | node "$D" next --run "$RUN"
test ! -e /tmp/PWNED && echo "verbatim, not executed"
```

Then read `"$RUN/events.jsonl"`: the `answer` line must carry your text character-for-character,
with the `interpretation` that was applied.

Three answers worth trying by hand, because they are the ones the interpreter got wrong and now
handles (`p1_negation_never_approves`):

| answer | expected read |
|---|---|
| `not ok` | `Revise` — a refusal cue vetoes the `ok` needle, text kept verbatim |
| `do not proceed` | `Revise` — same veto, even though `proceed` is an approval needle |
| `the build is broken` | `Revise` — needles match whole words, so `ok` inside `broken` no longer fires |

A refusal costs a rework round (cap-bounded), which is the expensive direction and the reversible
one. If you want to approve, type `Approve`, or praise it (`ok`, `looks good`, `lgtm`) — praise still
approves, by test.

## M-5 Recovery ladder

| inject | command | expect |
|---|---|---|
| Agent never wrote its handoff | `next` after `start` | re-invoke with a `## Correction required` block, `note: "…rejected (1/3 attempts…)"`; 3rd `next` opens `agent_output_invalid` (`Retry / Proceed anyway / Abort`) with `digest: ["expected handoff file planner.md was not written", …]` |
| Handoff names the wrong agent | set `"agent":"coder"` in `planner.md` | a defect fed back, not a route |
| Bad enum | `"certainty":"maybe"` | defect naming the allowed values |
| Missing `certainty` | delete the key | normalised to `unsure`, gate opens rather than advancing |
| State truncated mid-write | `head -c 40 .forge-state.json > t && mv t .forge-state.json` | one JSON line naming the file and the run dir; **no stack trace**; exit 1 |
| v1 state file | write `{"version":1,…}` | refusal with `found_version`, `required_version`, and an `escape` naming the resume command; exit 0 on the action's own terms |
| Run already finished | `next --run "$RUN"` after `done` | `done` again with the same summary, not an error (AC-P2-13) |

Note while testing: an absent handoff is counted as a rejected handoff (1/3). Two stray `next` calls
while a slow agent is still working spend that stage's budget — say so in the merge notes rather
than reading the cap gate as a bug.

## M-6 `status` is a read

```sh
A=$(sha256sum "$RUN/.forge-state.json" "$RUN/events.jsonl")
node "$D" status --run "$RUN" >/dev/null
B=$(sha256sum "$RUN/.forge-state.json" "$RUN/events.jsonl")
[ "$A" = "$B" ] && echo "read-only OK" || echo "STATUS WROTE"
```

**Expect** `read-only OK`, and a report naming stage, awaiting (`user` / `agent` / `none`), the open
gate with the file to read, the per-cause ledger, the policy, the last action, the last defect, the
artifacts present, and `next_command` — which you should copy-paste and confirm continues the run.
A finished run answers with its summary, not just the fact that it ended.

## M-7 Unattended policy

Fresh project, `--policy auto`:

```sh
RUN=$(node "$D" start --args "toy" --policy auto --root "$PWD" | python3 -c 'import json,sys;print(json.load(sys.stdin)["run_dir"])')
```

Write a plan whose `## Open questions` holds `- [BLOCKING] which storage backend?`, then its handoff.

**Expect** `abort`, reason naming the gate and quoting the blocking question — never an approval:

```
pipeline aborted at plan approval. plan_approval: the plan carries 1 [BLOCKING] open question(s) …
```

Then, with a clean plan and a `docs-writer` handoff carrying `docs_pending`, confirm auto **skips**
`docs_sync` and records the skip, and that `status` shows the run's `policy: "auto"` plus any
`send_backs`. Auto must never invent an answer: at a gate its table does not cover it stops, and
`events.jsonl` says "stopping rather than guessing" — not a fabricated choice.

## M-8 Nightly thin runner

The wrapper must name the run on every call. Check it by hand:

```sh
grep -n '"$driver"' "$FORGE/scripts/nightly/nightly-forge.sh"
```

**Expect** `start --args … --policy auto`, and every `next` carrying `--run "$run_dir"`. A bare
`next` is answered `{"action":"error","error":"next requires --run <dir>"}` with exit 1, which
`run_pipeline` maps to `return 1` — the story dies after its first agent. This happened once
(OPEN-1) while `p4_nightly_thin_runner` stayed green, because greps prove absence, not legality; the
`p4_nightly_argv_contract` scenario now checks each `"$driver" <verb>` line against the verb's
required flags.

The loop itself is now automated too: `p4_nightly_loop_reaches_done` and
`p4_nightly_loop_never_answers_a_gate` run `nightly-forge.sh` in a throwaway repo against a driver
stub that replays a scripted action list and refuses a `next` without `--run`, asserting that every
`next` names the run `start` returned, that the loop reaches `done`, and that an `ask_user` stops the
story instead of being answered. Removing `--run` from the wrapper turns both red.

What that cannot prove is a real night: the real driver, a real host, a story that takes an hour.
Run one and read the report in the morning:

```sh
cd "$FORGE" && scripts/nightly/nightly-forge.sh --story docs/nightly/<story>.md; echo "exit=$?"
```

**Expect** `exit=0`, the story moved to `docs/nightly/done/`, and a report under
`docs/nightly/reports/`. Note the flag is `--story`, not `--single` — an unknown argument is a hard
exit, so a mistyped run does nothing at all.

---

# Part 2 — live host walkthrough

Fixtures cannot test the prompts. One run per host, small task, real model.

## M-9 pi, human policy

Install per `bootstrap.md` (agents into `.pi/agents/`, commands into `.pi/commands/`, skills,
`scripts/`), run `doctor`, then `/forge <small task>` and follow `scripts/prompts/executors/pi.md`.

Check while it runs:
1. The host calls `subagent` with `agentScope: "both"` — without it every dispatch fails
   "unknown agent".
2. The host invokes exactly one agent per `invoke_agent`, prompt verbatim, and adds no stage logic.
3. Every `ask_user` is shown with `present_first` (the file) — not a paraphrase, and not the payload
   text inlined.
4. Your answer goes back through `bash` with a quoted heredoc, never as an argv element.
5. `events.jsonl` grows one line per decision, including your answers and their interpretations.

Deliberately test the paths the committed example never exercised
(`examples/workflow/run-20261031-125958/README.md` says so itself): answer **Revise** once with a
real correction, and get a `docs_sync` **Apply** with a pending document.

## M-10 Claude Code, human policy

Same walkthrough through `scripts/prompts/executors/claude.md`. The point is parity, not
re-verification of routing: the same script of answers must produce the same action sequence.
Grep the two templates for host flags before you trust them:

```sh
git -C "$FORGE" ls-files '*.md' | xargs grep -nE -- '--print|--output-format|--dangerously|--resume'
```

**Expect** nothing outside `docs/`. A host flag in an executor template is the neutrality claim
losing its meaning; a host flag in `scripts/nightly/*.sh` is currently tolerated, which is why the
nightly still only runs Claude.

## M-11 Sign-off

| id | scenario | pass criteria | result |
|---|---|---|---|
| M-1 | doctor + refusal | 9 checks; failure exits 1; `start` creates nothing | ✅ 2026-11-12 |
| M-2 | happy path | `done`; summary lists files, tests, changelog, living docs 3-way, design doc, logs | ✅ 2026-11-12 |
| M-3 | revise + freshness + cap | cap gate at 3/3 names the cause; `Retry` refunds; stale artifact never re-runs work | ✅ 2026-11-12 |
| M-4 | answer reading | no `error` action for any input; interpretation echoed; `$(…)` inert; `not ok` / `do not proceed` / `the build is broken` read as `Revise` | ✅ 2026-11-12 (W-1 open) |
| M-5 | recovery ladder | 7 injections, no stack trace, no lost run | ✅ 2026-11-12 (W-2, W-3 open) |
| M-6 | `status` | read-only, `next_command` works | ✅ 2026-11-12 |
| M-7 | auto policy | `[BLOCKING]` aborts, `docs_sync` skips, no invented answers | ✅ 2026-11-12 (W-5 cosmetic) |
| M-8 | nightly runner | loop automated (`p4_nightly_loop_*`); one real story reaches `done`, exit 0 | ◐ scripted half ✅; real night ⏸ not run |
| M-9/M-10 | both hosts | one run to `done` each, human gates exercised | ☐ |

---

## Walkthrough record — Part 1, 2026-11-12

Run by hand against `85d0ea2` + `533684f`, driver at `scripts/forge-driver.mjs`, throwaway projects
under `/tmp/forge-manual/`. Every quoted line below is captured output, not a paraphrase.

| id | verdict | the evidence that decided it |
|---|---|---|
| M-1 | pass | `doctor` → `ok`, 9 checks named exactly as listed; `FORGE_AGENTS_DIR=/tmp/nope` → `fail ['agents']`, `exit=1`; `start` → `action=error`, and `ls docs/workflow` → `No such file or directory` |
| M-2 | pass | all 9 rows as specified. `plan_approval` carried `present_first.path` to a real `plan.md`, `options [Approve, Revise, Abort]`, `auto {Approve, "the plan validator reported no problems"}`, and `grep -c` for the plan body in the payload → **0**. `done` summary listed files, `test result: pass`, the changelog, applied/pending/skipped (`docs/living/wordcount.md` under **skipped**), the design-doc line, and all 9 logs including `docs-updates.md` |
| M-3 | pass | 4th plan gate → `rework_cap`, `digest: ["rework spent — planner_revise: 3/3", "last reason: tighten requirement 3"]`, `cause: planner_revise, count: 3, cap: 3`. After `Retry`, `status.ledger` shows `planner_revise {count:0,cap:3}`. Unchanged artifact re-`next` → `"planner.md is unchanged since the previous round — it is the artifact the last invocation already consumed"`, no second copy of the work |
| M-4 | pass | 12 answers, **zero** `error` actions. `2` → `"2" selected option 2 of 3 by position.`; free text → `matched no option label, so it was passed on as the Revise instruction`; `Fix: …` at `plan_approval` → Revise, at `agent_output_invalid` → re-emit + `matched no option and this gate has no free-text branch. The options were: Retry, Proceed anyway, Abort`, exit 0; `not ok` / `do not proceed` / `the build is broken` → all Revise; `looks good` / `ok` → Approve. Injection: `/tmp/PWNED` absent, `events.jsonl` answer `char-exact: True` |
| M-5 | pass | missing handoff → 1/3, 2/3 then `agent_output_invalid`; wrong agent → `handoff was written by "coder" but read for stage "planner"`; bad enum → `"certainty" value "maybe" is not one of sure, unsure, dont-know`; missing `certainty` → gate opens (proved it normalises: a coder handoff with no `certainty` opened `coder_unsure`, not the review stage); truncated state → one JSON line, `exit=1`, **0 bytes on stderr**; v1 state → `found_version 1 / required_version 2` + `escape`; `next` after `done` → same summary, `exit=0` |
| M-6 | pass | `read-only OK` (sha256 of state + trail identical across `status`); report carried stage, `awaiting: user`, the open gate with its artifact, the 7-cause ledger, policy, `last_action`, `last_defect`, artifacts, `next_command`, `last_event`; the command continued the run (`Proceed anyway` → `invoke_agent`); finished run answered with its summary |
| M-7 | pass | `[BLOCKING]` → `abort`, reason quotes the question verbatim; `docs_sync` under auto → straight to `done`, trail line `"answer":"Skip","interpretation":"auto policy leaves living docs to the user — 1 document(s) recorded as skipped…","route":"done"`; uncovered gate → `abort` with `stopping rather than guessing`, run dir intact. No fabricated approval anywhere |
| M-8 | scripted pass | `grep '"$driver"'` → 3 calls: `start --args "$story_rel" --policy auto`, and two `next --run "$run_dir"`; `run_dir` captured from `start` with a hard `return 1` when absent; bare `next` → `{"action":"error","error":"next requires --run <dir>"}` exit 1; `p4_nightly_thin_runner`, `p4_nightly_loop_reaches_done`, `p4_nightly_loop_never_answers_a_gate`, `p4_nightly_argv_contract` all ok |

### Findings (none blocking, all recorded in the tracker's follow-up table)

- **W-1 · an abort leaves no trace in the state.** `Abort` at `plan_approval` returns `action: abort`
  and writes `"action":"abort"` to `events.jsonl`, but the state keeps `completed: false`,
  `gate: "plan_approval"` — `status` reports `"running"` and another `next` re-opens the same gate.
  An aborted run is indistinguishable from a live one without reading the trail.
- **W-2 · exit code disagrees with this file.** The v1-state refusal exits **1**; M-5 expects
  `exit 0 on the action's own terms`. Either the file or the code should move; the payload itself
  (versions + escape) is right.
- **W-3 · the `escape` command does not run.** It says
  `` `node scripts/forge-driver.mjs start "<run dir>"` `` and the CLI answers
  `start requires --args "<value>"`. The form that works is
  `start --args "<run dir>" --root <project>` — verified: it emits
  `{"verb":"resume","event":"resumed","found":"artifacts","stage":"coder"}` and rebuilds the gate.
  A recovery instruction nobody can execute is worse than none, because it is read in a bad moment.
- **W-4 · `next_command` is cwd-relative** (`node scripts/forge-driver.mjs next --run "<abs>"`).
  Correct in an installed project, fails when pasted elsewhere. Note, not a defect.
- **W-5 · the auto abstention still writes `"answer":"Abort"`.** D1's fix routes around the option
  membership test and the reason text is honest, but the trail line carries `Abort` — a legal label —
  so an audit of `events.jsonl` alone can still read a policy stop as a chosen answer.

### Two fixture traps worth knowing before you walk this

- The audit file's section headings are `## modified` / `## pending — needs user decision` /
  `## skipped` / `## design doc`. A file written with `## living docs pending` produces the digest
  line `docs_pending lists … but docs-updates.md '## pending' has no entry for it` — that is the
  validator being right about your fixture, not a defect.
- A `next` with **no** stdin re-emits the gate with its **cached** digest. Editing the artifact does
  not refresh the digest; answering does. Confirmed by calling `validateDocs` directly on the same
  run: corrected audit → `{"ok":true,"problems":[]}`, pending line removed → the problem returns.

**M-9 (pi, live, human policy) is done** — see `docs/todo/forge-driver-v2-m9-pi-live-run.md`.
`run-20261112-004737` reached `done` on `llama-swap/Qwen3.8-Flash-Next` with three gate kinds answered
by a person and one gate re-emitted by an agent that declined to edit its own source doc. Two facts
came out of it: pi's `tools:` front-matter is host vocabulary (fixed in the guide), and an idea-first
request under a headless host routes to `agent_output_invalid` because a one-shot stage cannot conduct
the interview — expected, not a defect.

Merge only with M-1…M-8 and M-9/M-10 checked. Part 1 is done (2026-11-12, record above): M-1…M-7
pass, M-8's scripted half passes and its real-night half has not been run, M-9/M-10 are not run. OPEN-1 and OPEN-2 were fixed on 2026-10-31
(`p4_nightly_argv_contract`, `p1_negation_never_approves`) — re-run both scenarios rather than
trusting this file, and the nightly loop gained an end-to-end test against a stub driver
(`p4_nightly_loop_reaches_done`, `p4_nightly_loop_never_answers_a_gate`). One limit ships with the
branch: the nightly harness itself is Claude-only (`CLAUDE_BIN`, `--output-format json`) even though
the driver and templates are host-neutral.

## Related

- `docs/todo/forge-driver-v2-tracker.md` — AC checklist and the open-findings section
- `docs/todo/forge-driver-v2-test-plan.md` — automated layers, `fake-host` harness
- `examples/workflow/run-20261031-125958/README.md` — a real run, and what it did not cover
- `docs/lessons/2026-10-31-static-greps-cannot-accept-a-shell-loop.md` — why M-8 exists
