# Run directory

A run writes everything into one directory: `{workflow-dir}/run-{ts}/`, where `{ts}` is
`YYYYMMDD-HHMMSS` created at `start`. Nothing a run produces is stored anywhere else, so one path
answers "what did this change do, and why?". Resuming a run means passing that path to `/forge`.

The directory is append-only history. Once a run ends, the directory is never edited, cleaned or
rewritten — the changelog and the living docs carry the result forward, this carries the reasoning.

## What is in it

| File | Written by | Read by |
|------|-----------|---------|
| `plan.md` | planner | coder, qa-reviewer, test-writer, docs-writer; you at the plan gate |
| `planner.md` | planner handoff | driver (routing, `source_doc`), you when a decision is questioned |
| `coder.md` | coder handoff | driver, qa-reviewer, test-writer, docs-writer |
| `review-findings.md` | qa-reviewer | test-writer; you at the review gate |
| `qa-reviewer.md` | qa-reviewer handoff | driver |
| `test-writer.md` | test-writer handoff | driver (the test result appears in the final summary) |
| `docs-writer.md` | docs-writer handoff | driver |
| `docs-updates.md` | docs-writer audit | you — every docs-writer pass writes it, including one that changed nothing |
| `.forge-state.json` | driver | driver only |
| `events.jsonl` | driver | `status`, and you when a run needs explaining |

Agent-written files are the artifacts: they are what the next agent is told to read, and what a
gate shows you before it asks you to decide. Handoff logs are machine-read: the driver parses the
status, certainty and escalation fields out of them and never trusts the prose around them.

## `.forge-state.json`

The run's memory: mode, current stage, what it is waiting for, the open gate, rework budget spent
per cause, retry counts, pending corrections, and the artifacts already consumed.

- Written atomically — a temporary file in the same directory, then a rename — so an interrupted
  write cannot leave a run half-recorded.
- Carries the driver `version` that wrote it. A state file from an older driver is refused, not
  repaired: guessing at missing counters would spend budgets the run already used.
- One writer at a time. Two hosts driving the same run overwrite each other.
- Nothing in it is yours to edit. When a run looks stuck, read it with `status`; the fix is an
  answer, not a file change.

## `events.jsonl`

The decision trail: one JSON object per line, one line per action the driver printed, appended and
never rewritten. It exists because the state file holds only the present, and handoff prose does
not say how a gate was answered or which limit a loop hit.

Common fields:

| Field | Meaning |
|-------|---------|
| `ts` | UTC timestamp of the decision |
| `run_dir` | the run the line belongs to, so a line copied out of a file still says where it came from |
| `verb` | `start`, `next` or `resume` — which call produced it |
| `action` | `invoke_agent`, `ask_user`, `wait`, `done`, `abort`, `error` |
| `route` | who the action addresses: `invoke_agent:coder`, `ask_user:plan_approval`, … |

Recorded when they apply, absent otherwise:

| Field | Meaning |
|-------|---------|
| `stage` | agent the decision is about |
| `gate` | gate the line answers, or hits |
| `template` | prompt template rendered, name only — never the prompt text |
| `answer` | what the human typed, verbatim, including text that matched nothing |
| `interpretation` | how the driver read it, and why |
| `rework` | `{cause, count, cap}` — a budget spent |
| `retry` | attempt number on a rejected handoff |
| `defects` | the rejection reasons or validator findings, verbatim |
| `resume` | present on the line a resume produced, after it picked the run up |
| `policy` | `human` or `auto` — who answered, present on every line that answers a gate |

Under `--policy auto` nobody typed anything, so the line records the rule instead: `answer` holds the
choice the table made, `interpretation` the reason the table gave (including the findings it refused
to loop on), `policy` says `auto`. That is what makes an overnight run readable next to a daytime
one — the same field carries the decision whichever side of the keyboard it came from.

One example per action kind:

```json
{"ts":"2026-10-30T18:00:00.000Z","verb":"start","action":"invoke_agent","stage":"planner","template":"planner-idea-first.md","route":"invoke_agent:planner"}
{"ts":"2026-10-30T18:04:11.000Z","verb":"next","action":"ask_user","stage":"planner","route":"ask_user:plan_approval"}
{"ts":"2026-10-30T18:09:52.000Z","verb":"next","action":"invoke_agent","stage":"coder","gate":"plan_approval","answer":"looks good, go ahead","interpretation":"matched \"Approve\" by keyword: good","template":"coder-implement.md","rework":{"cause":"planner_revise","count":1,"cap":3},"route":"invoke_agent:coder"}
{"ts":"2026-10-30T18:20:03.000Z","verb":"next","action":"invoke_agent","stage":"coder","template":"coder-fix-testbug.md","rework":{"cause":"coder_test_fix","count":1,"cap":3},"route":"invoke_agent:coder"}
{"ts":"2026-10-30T18:22:40.000Z","verb":"next","action":"invoke_agent","stage":"planner","template":"planner-idea-first.md","retry":2,"defects":["\"certainty\" value \"possibly\" is not one of sure, unsure, dont-know"],"route":"invoke_agent:planner"}
{"ts":"2026-10-30T18:24:07.000Z","verb":"next","action":"wait","stage":"planner","gate":"plan_approval","route":"wait"}
{"ts":"2026-10-30T18:31:15.000Z","verb":"next","action":"ask_user","gate":"rework_cap","route":"ask_user:rework_cap"}
{"ts":"2026-10-30T18:35:00.000Z","verb":"next","action":"abort","stage":"planner","gate":"plan_approval","answer":"Abort","route":"abort"}
{"ts":"2026-10-30T18:36:00.000Z","verb":"next","action":"done","stage":"docs-writer","route":"done"}
{"ts":"2026-10-30T18:37:00.000Z","verb":"next","action":"invoke_agent","stage":"coder","gate":"review_approval","answer":"Fix","interpretation":"the review left 2 finding(s) open: \"run.mjs:42 saves state without a temp file\", \"gates.mjs:88 reads state.gate_view before it exists\"","template":"coder-fix-review.md","policy":"auto","route":"invoke_agent:coder"}
{"ts":"2026-10-30T18:40:00.000Z","verb":"resume","event":"resumed","found":"state","stage":"planner","gate":"plan_approval","awaiting":"user"}
```

The last line is the one that is not an action: a resume notes where it picked the run up, on its
own line, before the line for what it answered with.

Three rules keep it useful:

- **Append-only.** A resume adds a `resumed` line and its own action line; it never rewrites the
  earlier ones. A trail you cannot trust to be complete is not evidence.
- **It never stops a run.** If the file cannot be written, the run continues without the trail —
  the trail is a record of decisions, not a participant in them.
- **No file contents.** Defects and findings go in as the verbatim lines, artifact paths go in as
  paths. A retry storm stays tens of lines.

## Reading a run

```
node scripts/forge-driver.mjs status --run {workflow-dir}/run-20260516-125849
```

Returns the stage, what it awaits, the open gate and the file to read for it, the rework budget
spent per cause, the last action, the last defect, the artifacts present, and the command that
continues the run. `status` is a read: it writes no state and appends no event, so calling it
repeatedly is harmless and correct.

For the trail itself, the last few decisions:

```
tail -n 20 {workflow-dir}/run-20260516-125849/events.jsonl
```

`status`, this file, and `contract.mjs`'s `RUN_FILES` are the three places the run-directory file
list is written down, and they must agree with what the driver actually writes.
