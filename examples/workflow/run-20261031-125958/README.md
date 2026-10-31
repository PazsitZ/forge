# Example run — `summarize()` in a toy word-counter, driven on pi

One complete run of the pipeline, kept as the single committed example. It is here to answer
the question the rewrite raised: does a driver that owns all the routing actually work on a host
other than Claude Code, with nobody at the wheel?

It does. Nothing in this directory was written by the orchestrator you may remember from take 1 —
`forge.md` asked for stages, and this driver emitted them.

## What ran

| | |
|---|---|
| Host | pi, driven through `scripts/prompts/executors/pi.md` |
| Stage execution | one `pi -p --no-session --provider <provider> --model <model> --append-system-prompt <agent spec> -- <task_prompt>` subprocess per `invoke_agent` |
| Gate policy | `--policy auto` — no human answered anything during this run |
| Input | a design document, `<project>/docs/todo/summarize-design.md` |
| Project | a scratch repository: a 30-line `wordcount.py` and four tests |
| Result | `done`. 12 tests pass, changelog written, design doc marked `final` |

The host loop was seven lines of shell with no routing in it: ask the driver, execute the one
action it returned, call `next`. That is the whole host. Its side of the conversation is
`host-transcript.jsonl`; the driver's own record is `events.jsonl`.

## What the run did

1. `start` returned `invoke_agent` for the planner, in doc-first mode, with a `run_dir`.
2. The planner wrote `plan.md`, dispatched the `researcher` subagent, and handed off.
3. `plan_approval` — the auto policy read the plan validator's verdict and **sent it back once**:
   five problems, quoted by name, including three `Reachability` rows with no yes/no verdict and
   a `## Hazards` section with text but no rows.
4. The planner revised, the validator found nothing, the policy approved, and the coder ran.
5. The reviewer returned `overall: clean` with coverage notes for the test-writer. The policy
   approved — notes are not findings, and this run is what proved the difference matters.
6. The test-writer added eight tests (4 → 12, all passing) against the code the coder wrote.
7. The docs-writer wrote `docs/changes/20261031-add-summarize-to-wordcount.md`, marked the design
   document `final`, and recorded in `docs-updates.md` that nothing was pending.
8. `done`, with a summary naming every file and log.

## What to look at

- **`events.jsonl`** — seven lines, one per driver call, three of them policy decisions with the
  reason a human would have been given. `status --run` reproduces the same picture from a
  different angle.
- **`plan.md`** — the second revision. The five defects it fixes are in the transcript, so you can
  check whether the validator was right.
- **`review-findings.md`** — `overall: clean`, and a `**notes for test-writer**` block citing
  `tests/test_wordcount.py:17` and `wordcount.py:41`. Under the pre-P5 reading of "finding" these
  bullets were three open issues, and this run would have sent test-file work to the one agent
  forbidden to edit `tests/`.
- **`docs-updates.md`** — the docs-writer grading its own edits line by line, and recording that
  the `researcher` subagent returned tool-call echoes instead of findings, which forced it to
  search the tree directly. An agent admitting its subagent failed is a feature of the log, not a
  defect of the run.

## Limits of this example

- One small feature in a toy repository. It exercises the pipeline, not your codebase.
- The stages ran on a small instruct model. Two degradations are visible in the logs — the
  researcher echoing tool calls, and the planner needing one revision round. Both were handled by
  the machine rather than by a person, which is the point, but a stronger model would not have
  needed them.
- Under `auto` nobody was asked anything, so this example never tests a human gate. `docs_sync`
  had nothing pending and did not need a decision.
- `review-findings.md` here is clean. A review that raises *test-file* problems still routes to
  the coder, which cannot fix them — a design gap this run surfaced and P5 did not fix. See
  `docs/changelog/20261031-forge-driver-v2-p5-hosts-hygiene.md`.

## Redaction

Machine-specific strings were replaced throughout: the toy project's absolute path became
`<project>`, the forge checkout became `<forge-install>`, and the model provider and model name
became `<provider>` and `<model>`. Nothing else was edited — the artifacts are byte-for-byte what
the run produced, including the two revision rounds and the researcher complaint.
