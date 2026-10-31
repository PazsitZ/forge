---
status: done          # decisions taken and implemented 2026-10-31; the table at the bottom is the record
date: 2026-10-31
tags: [fix-options, orchestrator, forge-driver, open-1, open-2]
source_doc: docs/todo/forge-driver-v2-tracker.md
---

# Fix options for the pre-merge findings

Options with measured consequences, written for selection and then decided. **The choices are
implemented** — see the record at the bottom for what was picked, what was rejected and why. Evidence
columns are real runs from 2026-10-31, not reasoning; they were produced by patching
`interpret.mjs` in place, running the suite, and restoring the file.

---

## OPEN-2 — a rejection read as an approval

Live path is `interpret.mjs:answer()` (called from `run.mjs:369`). Order today: exact → `Label:`
prefix → **ordinal** → **keyword needles** → gate `free_text` → no-match.

Two independent causes, one symptom:

| cause | evidence |
|---|---|
| the APPROVE branch is a positive-word list (`yes, ok, okay, fine, proceed, go ahead, ship it, looks good, lgtm`), matched with `String.includes` | `"not ok" → Approve`, `"do not proceed" → Approve`. Because it is `includes`, not word-boundary: `"the build is broken"` → Approve (`ok` inside `br**ok**en`) |
| ordinal runs before keywords, and word-ordinals include `one` | `"one more time" → Approve` at `plan_approval` (option 1); only at `rework_cap`, where `Retry` is option 1, does it land right — by accident |

Design D6 states the order as exact → prefix → **branch keyword** → ordinal → free-text, and "never
a positive-word list". So the code contradicts the design in both places, and `p1_free_text_gate`
currently asserts the contradiction (`"looks good, go ahead"` must resolve to Approve, phase-1.test:292).

Blast radius measured on the full suite (`node --test "tests/scripts/**/*.test.mjs"`, 156 tests):

| answer today | A reorder | B guarded | C strict |
|---|---|---|---|
| `Approve` | Approve | Approve | Approve |
| `2` | Revise | Revise | Revise |
| `looks good, go ahead` | Approve | Approve | **Revise** |
| `yes` / `ok` | Approve | Approve | **Revise** |
| `not ok` | **Approve** | Revise (verbatim) | Revise (verbatim) |
| `do not proceed` | **Approve** | Revise (verbatim) | Revise (verbatim) |
| `the build is broken` | **Approve** | Revise (verbatim) | Revise (verbatim) |
| `one more time` | **Approve** | Revise (verbatim) | Revise (verbatim) |
| suite | 156 pass | 156 pass | **155 pass, `p1_free_text_gate` fails** |

`Revise` here means the gate's `free_text` branch: the text goes to the planner verbatim as the
correction instruction, and `interpretation` says no label matched. Five of seven gates have a
`free_text` branch and all five point at rework (`Revise`, `Clarify`, `Fix`, `Fix issue`) except
`docs_sync`, where it is `Apply` (R-P2-5, deliberate). `rework_cap` and `agent_output_invalid` have
none, so an unreadable answer there re-emits the gate with the option list — never an accidental
"Proceed anyway".

### A — reorder only

Move the ordinal step after the keyword step. 4-line diff, no test change.

- pro: cheapest; fixes nothing dangerous, but costs nothing.
- con: leaves all three dangerous readings (`not ok`, `do not proceed`, `the build is broken`) and
  still reads `one more time` as Approve at `plan_approval`. Does not satisfy D6 either way — the
  positive-word list remains.
- pick only if OPEN-2 is being deferred with a release note and someone wants the cheap half.

### B — guarded matching (measured: suite stays green)

Reorder, plus three guards: whole-word needle matching; a negation cue anywhere in the answer vetoes
an approval read (`not/no/never/dont/cannot/wont/hold/wait/stop/cancel/abort`); word-ordinals only
count when they are the whole answer, so `one more time` is not "option 1". Praise still approves.

- pro: the two filed symptoms plus the `broken`/`ok` substring class all go away; zero test churn;
  no host-visible change, so both executor templates keep working; `interpretation` still explains
  every judgment call.
- con: a veto list is a heuristic with a heuristic's holes — "not bad, proceed" now costs a planner
  round; the needle list stays, so someone must keep it honest; D6's "never a positive-word list" is
  satisfied in spirit, not letter.
- ~15 lines in `interpret.mjs`, no contract change. Add a table-driven test over the strings above
  before merging, or this regresses the first time a needle is added.

### C — strict, D6 letter

Reorder and delete the APPROVE branch: approval requires the exact label, `Approve: <note>` prefix,
or a bare ordinal. Everything else takes the gate's rework branch.

- pro: no list to keep honest; it is impossible for prose to approve a plan. Matches D6 as written.
- con: `yes` and `looks good` now burn a planner revision (cap-bounded at 3, then `rework_cap`),
  which reads as the machine arguing with a user who approved; `p1_free_text_gate` and R-P1-4
  wording must change in the same commit, and the phase-1 phase doc quotes that example. Both host
  templates show users "Approve" as the word to type, so real friction is probably low — but it is
  a UX change shipped during a merge window.
- ~10 lines + test + two doc edits.

### D — confirm the judgment calls

Keep any reading, but when the read is non-exact **and** the option is irreversible (`Approve`,
`Proceed anyway`, `Apply`), return a confirmation step instead of acting: "I read *<text>* as
**Approve** — confirm?" A second `yes` applies it.

- pro: the only option that is correct regardless of what the needle list contains; makes the
  `interpretation` field actionable instead of merely post-hoc legible.
- con: new state (`awaiting` a confirmation), so `status`, `resume`, the D13 re-emit ladder and the
  auto-policy preview all gain a case; both executor templates must show and answer the extra round
  or a run stalls at a question nobody can see — which is worse than today's bug. 4 files +
  2 prompts + a new AC. Not a merge-window change.
- worth doing as its own phase after the branch merges; A/B/C are candidates to hold until then.

---

## OPEN-1 — nightly calls `next` with no `--run`

`run_pipeline` in `scripts/nightly/nightly-forge.sh` starts a run, then loops on
`"$NODE_BIN" "$driver" next` at `:344` and `:358`. `start` returns `run_dir`, and nothing keeps it.
Every story therefore gets `{"action":"error","error":"next requires --run <dir>"}` → `return 1`.

### N-A — carry the run dir (minimal)

`RUN_REL=$(printf '%s' "$out" | jfield run_dir)` after `start`, then `next --run "$RUN_REL"` at both
sites. `start` prints an absolute path, and both calls already run inside `$worktree`, so no other
change. 3 lines.

- pro: fixes the failure with no new concept; keeps the invariant that every call names its run.
- con: does nothing about the class — a fourth call site can repeat the mistake, and AC-P4-10 will
  still be green while it does.

### N-B — N-A plus a test that can actually see it

Two sub-variants, either after N-A:

- **N-B1 argv contract test (~20 lines)** — parse `nightly-forge.sh` for every `"$driver" <verb>`
  and check the flags each verb requires (requirement table read from `contract.mjs`, so a new verb
  has to be declared in both places). Static, like today's greps, but it checks *legality* against
  the CLI's own contract instead of presence of a filename.
  pro: cheap, fast, no host, catches this exact bug and its siblings.
  con: still static — it cannot prove the loop reaches `done`.
- **N-B2 stub-host loop test (~80 lines, slower)** — run `run_pipeline` with `CLAUDE_BIN` pointed at
  a script that writes the handoff the prompt names, and assert the story reaches `done` and returns
  0. `CLAUDE_BIN` is already env-overridable (`:31`), so no production change is needed; extracting
  `run_pipeline` into its own sourced file keeps the story/git/report machinery out of the test.
  pro: this is what AC-P4-10 claims to test. Proves the loop, exit codes, and that the driver and
  wrapper agree.
  con: needs the extraction, and a handoff-writing stub that tracks the prompt — real maintenance,
  though `tests/scripts/fake-host.mjs` already solves most of it.

### N-C — port the loop to Node

Replace `run_pipeline` with `scripts/nightly/run-story.mjs`: parse the action JSON with
`JSON.parse`, invoke the host through a command template (`FORGE_HOST_CMD`, e.g.
`claude -p {prompt} --output-format json` or `pi --agent {agent}`), keep the shell for worktrees,
`story.py` and `report.py`.

- pro: deletes the `jfield` python-from-bash JSON wrangling that hid this bug; the host stops being
  hard-coded, which also closes the "nightly is Claude-only" item below; the loop becomes
  testable in-process against `run.mjs` with no CLI at all.
- con: ~120 new lines plus the deletion of a wrapper that at least exits correctly today; a rewrite
  of the unattended path during a merge window is exactly how take 1 died. Best done as a follow-up
  with N-B2's loop test as the safety net.

### N-D — let `next` find the run

Driver default: with no `--run`, resolve the single non-terminal run under `workflowDir`, error when
ambiguous.

- pro: the nightly works as written; a human typing a bare `next` gets what they meant — the pi
  executor template already has to spell this out.
- con: implicit state against D13's "ambiguity is decided before it can bite"; the wrong cwd can
  drive a different run than the one you were reading; makes `--run` optional in tests, which is how
  tests start passing for the wrong directory. Recommend rejecting: the wrapper bug is real, the
  invariant is worth more.

---

## Smaller items

| id | choice | options |
|---|---|---|
| nightly host coupling (`CLAUDE_BIN`, `--output-format json`, `--permission-mode dontAsk` at `:336`) sits outside the `*.md`/`*.mjs` neutrality grep | (a) leave and narrow the claim in README + design ("the nightly harness is Claude-only today; the driver and executor templates are host-neutral"); (b) rename to `FORGE_HOST_BIN` + `FORGE_HOST_ARGS` array now; (c) fold into N-C | (a) is honest and free; (b) half-measure unless something consumes it; (c) right place, later |
| `phase-4-unattended-config.md:176` still shows `claude -p "/forge … --policy auto"` | rewrite as the resolved host command, or mark it as the historical question it answered (the answer: loop on the driver in bash, which is what the wrapper does) | doc-only |
| `forge-driver-v2-design.md:151` promises a "leading YAML front-matter block" fallback that `handoff.mjs` does not implement | (a) amend the design to the truth (bare object, then fenced block in the head region, then fenced anywhere — all implemented); (b) implement YAML fallback | (a): plan R3/H3 never required YAML, and no agent writes it. (b) adds a parser path with no producer |
| tracker says 73 scenarios, test plan says 69; landed LANDED tables sum differently (P2 18, P4 13 vs planned 15 and 12) | restate both from the test files, in one place | doc-only, but do it before quoting a number in release notes |
| `docs/todo.md`, `docs/todo/paralell-coder.md`, `docs/todo/archive/`, `docs/todo/20261022-review-highlight-stage-design.md` untracked | `git add` them (the `.gitignore` comment says an ignored document is a document that can vanish; only `/docs/workflow/` and `/docs/nightly/` are excluded on purpose) | one command; check nothing personal in them first |

---

## Decision record (2026-10-31)

| item | chosen | implemented as | rejected, and why |
|---|---|---|---|
| OPEN-2 | **B — guarded matching** | `interpret.mjs`: keywords before ordinals, whole-word needles, refusal-cue veto on `Approve`/`Proceed anyway`, word-ordinals only alone or before punctuation. Guard test `p1_negation_never_approves` (phase-1, AC-P1-8). Suite 158/158; mutation check: restoring `includes` fails the new scenario | **A** left all three dangerous readings. **C** was defensible and stricter (D6's letter) but turned `yes` into a planner round and required rewriting `p1_free_text_gate` + R-P1-4 wording in a merge window. **D** is the right long-term answer and is worth its own phase: it needs confirmation state, `status`/`resume` cases, and both executor templates showing the extra round |
| OPEN-1 | **N-A + N-B1** | `nightly-forge.sh`: `run_dir` captured from `start`, `next --run "$run_dir"` at both sites, plus a hard failure if `start` returns no `run_dir`. New scenario `p4_nightly_argv_contract` (phase-4, AC-P4-10) validates every `"$driver" <verb>` line against required flags, with `CALLABLE_VERBS` as the verb source. Mutation check: deleting `--run` fails it | **N-B2** (stub-host loop test) is the test that proves the loop reaches `done`; it needs `run_pipeline` extracted first, so it is recorded as the follow-up that closes M-8. **N-C** rewrites the unattended path during a merge window — the failure mode that ended take 1. **N-D** traded a real invariant (every call names its run) for convenience |
| nightly host coupling | **(a) narrow the claim** | README "one honest limit" paragraph; D12 scope note in the design. Code untouched | **(b)** env-renamed flags nothing consumes; **(c)** correct home, but it belongs with N-C |
| doc + hygiene | **all four** | design's handoff-parse wording now matches `handoff.mjs` (bare → fenced in head → fenced anywhere, no YAML path); phase-4 `[VERIFY]` rewritten as `[RESOLVED]`; scenario counts restated (69 planned / 75 landed, 78 after F-1 and F-2); the four untracked `docs/todo*` files added to git | — |

Follow-ups this document leaves open, in priority order:

1. **N-B2** — extract `run_pipeline`, test the nightly loop against a handoff-writing stub. Until then
   M-8 in the manual walkthrough is the only proof the loop runs.
2. **D** — confirmation round for non-exact reads of irreversible options.
3. **N-C** — `FORGE_HOST_CMD`, which also makes the nightly host-neutral.
4. **D3** from the plan — findings naming only test files still route to the coder.

---

# Round 2 — the recorded follow-ups (2026-10-31)

The tracker's follow-up table (F-1…F-7), options and costs. Chosen rows are marked; the rest is the
record for whoever picks them up.

**Status after the same session:** F-1, F-2, F-3 and F-4 landed as chosen, on this branch —
`ownerOfFindings()` and the `testwriter_review_fix` cause, `p4_nightly_loop_reaches_done` and
`p4_nightly_loop_never_answers_a_gate`, the diagram label check, and `.pi/` in `.gitignore`. F-5, F-6
and F-7 stay open for the reasons given below each.

## F-1 · D3 — findings naming only test files still route to the coder

The coder's own spec bars it from `tests/` (`agents/coder.md:61`), so the round returns nothing and the
run grinds toward the cap gate.

- **A — route by file class**: the driver reads the file paths named in the finding lines; all-test →
  test-writer, mixed or source → coder as today. *Pro:* deterministic, no new gate, no agent-spec
  change, the writer/tester separation survives. *Con:* a classifier to maintain (`tests/`,
  `test_*.py`, `*.test.mjs`), and a mixed review still costs two rounds.
- **B — a plan may authorize the coder to edit tests**: routing unchanged, the bar becomes conditional.
  *Pro:* one round, no classifier. *Con:* the point of the bar is that the stage which wrote the code
  does not decide how it is proved; a conditional bar is one a confident planner erases.
- **C — ask the human** when findings name only test files. *Pro:* nobody guesses. *Con:* a new gate in
  the most travelled path, and under `auto` a gate must not appear — so it needs a default anyway,
  which is option A wearing a hat.
- **D — document it and leave it**: the coder answers "I cannot", the cap gate catches it. *Con:* that
  is today's bug, described more politely.

**Chosen: A.** The bar stays absolute; the driver stops sending work the receiver cannot do.

## F-2 · the nightly loop has no end-to-end test

- **A — extract `run_pipeline` into Node** and test with a stub host: covers loop and host, retires the
  D2 coupling. *Con:* a real port (log rotation, exit codes, state) — the N-C work, not a clean-up.
- **B — bash-level test with a fake driver** recording argv and replaying canned handoffs: covers
  run-identity threading, gate feeding, abort paths — exactly the bug class OPEN-1 was. *Con:* no real
  host under test.
- **C — leave it**, manual M-8 only.

**Chosen: B now**, A whenever F-6 is taken up. Landed as `p4_nightly_loop_reaches_done` and
`p4_nightly_loop_never_answers_a_gate`; deleting `--run` from the wrapper turns three tests red.

## F-3 · the diagram and the contract can drift

Already half-guarded: `p5_diagram_matches_contract` regenerates the SVGs and checks each stage name
appears. What was missing is the generator's own table. **Chosen: compare `pipeline.py`'s drawn labels
to `contract.mjs`'s `STAGES`** — same names, same order, so a renamed stage fails the suite instead of
redrawing a green picture.

## F-4 · `.pi/` is neither tracked nor ignored

- **Track it** — the pi copies differ from `agents/*.md`, so today they exist nowhere else.
- **Ignore it** — `.claude` is already ignored (`.gitignore:7`); host directories are install targets,
  and tracking a copy invites drift between copy and source.

**Chosen: ignore `.pi/` and ship the installer step** that reproduces it. A tracked copy is a second
source of truth; the tracked source is `agents/`, and `bootstrap.md` already says to copy it into
`.pi/agents/`.

## F-5 · confirmation round for non-exact gate reads

Deferred by choice, not oversight. The D6 machinery (echo the parsed read with one letter) is the right
shape but needs new state plus both host contracts — a phase, not a clean-up. Guard B already refuses
the dangerous readings and M-4 walks them. Revisit if a real run is ever bitten.

## F-6 · `FORGE_HOST_CMD`

Deferred with N-C: an env-renamed flag nobody consumes until a host reads it is decoration. Do it in
the same change as the port.

## F-7 · `AUTO_SEND_CAP`

Needs a week of nightly `events.jsonl` before the number means anything. No option is honest before the
data.
