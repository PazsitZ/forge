# M-9 — pi as host, live, human policy (2026-11-12)

Host: `pi -p --no-session`, model `llama-swap/Qwen3.8-Flash-Next` for every stage.
Project: `/tmp/forge-m9/widgetizer`, a throwaway repo (one module `textstat.py`, a pytest suite, a
living doc, two design docs in `docs/todo/`). `agents/`, `scripts/` and `hooks/` copied from this
repo at the v2 branch. Driver invoked as `node scripts/forge-driver.mjs <verb>`, `--policy human`.

The host loop is what the exercise tests: it branches on `action` and nothing else — never names an
agent, never counts attempts, never answers a gate. Gate answers arrive on stdin from a file named by
the `ANSWER` environment variable, which is how a loop with no TTY answers at all.

## run-20261112-004737 — doc-first, reached `done`

Story: `docs/todo/avg-word-length.md`. Full trail from `events.jsonl`:

```
23:47:37 start  invoke_agent invoke_agent:planner
23:50:34 next   ask_user     ask_user:plan_approval
23:53:48 next   invoke_agent invoke_agent:planner          ← Revise, with the human's corrections
23:56:07 next   ask_user     ask_user:plan_approval        ← Approve
23:57:11 next   invoke_agent invoke_agent:coder
23:58:37 next   invoke_agent invoke_agent:qa-reviewer
23:59:55 next   ask_user     ask_user:review_approval      ← Approve
00:01:21 next   invoke_agent invoke_agent:test-writer
00:02:11 next   invoke_agent invoke_agent:docs-writer
00:05:05 next   ask_user     ask_user:docs_sync            ← Apply
00:06:04 next   invoke_agent invoke_agent:docs-writer      ← agent declined, re-emitted the gate
00:08:57 next   ask_user     ask_user:docs_sync            ← Skip
00:10:32 next   done         done
```

The `docs_sync` loop is the interesting part. Told to Apply, the docs-writer classified the design doc
as `source_doc` — its spec forbids editing a source document's body — declined, and the gate came back
a second time carrying that reason. The machine neither applied silently nor skipped silently; a human
who kept choosing Apply would keep being asked. There is no counter and no ledger line for that
abstention, which is acceptable while a person is actually present.

Artifacts afterwards: `plan.md`, `planner.md`, `coder.md`, `qa-reviewer.md`, `test-writer.md`,
`docs-writer.md`, `review-findings.md`, `docs-updates.md`, `events.jsonl`, plus a real
`docs/changes/20261112-average-word-length.md` and two `docs/lessons/` files. The project's suite:
**13 passed** (`PYTHONPATH=. pytest tests`, a fixture detail of the toy repo, not a pipeline fact).

## run-20261112-011600 — killed mid-gate and resumed

Story: `docs/todo/sentence-count.md`. `plan_approval` was answered **Revise** with free prose:

> I am not comfortable yet with what happens to "wait... what" — three dots look like three sentences
> to a `.` split, and nothing …

The trail recorded the interpretation instead of pretending a label was chosen: it matched no option
label, so the text was passed on as the Revise instruction, and the record names the options it did not
match (`Approve, Revise, Abort`). The planner's revision addressed the ellipsis case.

The host process was then killed while a gate was pending. Recovery was the documented path:
`status --run <dir>` showed the pending gate; `next --run <dir>` re-emitted the same `ask_user` with
`present_first` pointing at the file and heading to read. Nothing was lost, nothing duplicated. Typing
`resume` returns `unknown verb "resume"; expected "start", "next", "status", "doctor"` — the templates'
claim that no resume verb exists is true, and the error names the four that do.

The run is parked at `qa-reviewer` awaiting an answer (`What fix instruction should the coder apply?`).
It is resumable with `next --run docs/workflow/run-20261112-011600`; its evidence above does not depend
on finishing it.

## run-20261112-003643 — idea-first, aborted, and correctly so

`--args "Add a function that computes the average word length in a sentence"` opened with
`mode_ambiguous`, answered by re-running `start` with the choice (mode selection belongs to `start`,
not `next`). The planner then ran `interview-me` with nobody in front of it: three batched questions
returned as its output — not a handoff, no `## did` researcher dispatch, no plan body. Validation
rejected it three times; `agent_output_invalid` offered `Abort / Retry-as-idea / Retry-with-context`
and Abort was chosen. **Not a driver defect**: a one-shot stage has no user channel, so idea-first
under a headless host routes to that gate. Left in the record so nobody files it as a bug.

What it does leave is F-8, already open: after an explicit Abort the state file still reads
`current_stage: planner, awaiting: user_response`, so `status` calls the dead run running.

## What pi needed that the guide did not say

Nested dispatch (a stage invoking the researcher) failed until two front-matter fields in
`.pi/agents/*.md` were corrected:

1. **`model: inherit` is not resolved on pi** — it must be a concrete `<provider>/<model>` id. The
   guide says this (§4, Model names). It is the first thing that breaks.
2. **`tools:` names are host-specific, and the guide is silent.** Specs written for Claude Code list
   `Read, Write, Edit, Bash, Glob, Grep, Task, Skill`. pi's built-ins are lowercase `read, bash, edit,
   write`, and the nested-dispatch tool is `subagent`. A child spawned with the Claude names gets none
   of them and says so: `Tools unavailable: Read, Glob, Grep, Bash are not present in this
   session… Available agents: none`.

After `tools: read, bash, subagent`, fan-out worked: the researcher returned real
`textstat.py:4 word_count` / `:9 char_count` / `:16 average_word_length` facts, which `plan.md` cited.

**Prove the mapping rather than inferring it from a stalled run.** Stage transcripts go to the host's
own log (the run directory holds artifacts, not logs):

```sh
grep -c "Available agents: none" /tmp/forge-m9/.host-run11.log   # 1 — the run before the tools fix
grep -c "Available agents: none" /tmp/forge-m9/.host-run12.log   # 0 — the same shape after it
```

## Verdict

M-9 passes. One full human-policy pipeline to `done` on pi, two gate kinds answered by a person, one
gate re-emitted by an agent that refused to overstep its role, a kill-and-resume, a free-text answer
recorded as an interpretation, and an idea-first deadlock correctly routed to a gate instead of
looping.
