# Run 20261112-001928 — v2 pre-merge walkthrough, Part 1 (manual, scripted artifacts)

Not a `/forge` run. This is the walkthrough the branch itself asked for before merge:
`docs/todo/forge-driver-v2-manual-test.md`, Part 1, M-1…M-8, driven by hand against the real CLI
with hand-written agent logs, in throwaway projects under `/tmp/forge-manual/` — never in this repo,
so a stray artifact could not pass as a product.

- Branch: `forge-v2/p5-hosts-hygiene` at `85d0ea2` + `533684f` (tracker status-block correction)
- No code changed. Docs only: the walkthrough record, three tracker follow-ups, one lesson.
- Full suite before and after: **161 pass / 0 fail / 0 skipped**

## Why this was worth two hours

The suite was already at 161 green when the pre-merge audit on 2026-10-31 found three defects it
could not see. Part 1 asks a different question from a scenario: not "does this function return the
right value" but "if I am the operator, what do I actually see, and can I act on it". Three of the
five findings below are only visible from that seat.

## What passed

Every scenario in Part 1 passed. The evidence that decided each one is quoted in
`docs/todo/forge-driver-v2-manual-test.md` → "Walkthrough record — Part 1, 2026-11-12". In short:

| id | result |
|---|---|
| M-1 doctor | `ok` + 9 named checks; `FORGE_AGENTS_DIR=/tmp/nope` → `fail ['agents']` exit 1; `start` refused and created nothing |
| M-2 happy path | 9 steps, `done`; payload carries a path, never the plan body (`grep -c` → 0); summary names files, tests, changelog, the three living-doc buckets, design doc, all 9 logs |
| M-3 revise / cap / freshness | `rework_cap` at 3/3 naming `planner_revise`, `Retry` refunds to 0, unchanged artifact never re-runs work |
| M-4 answers | 12 answers, zero `error`; `$(touch /tmp/PWNED)` inert and recorded char-for-char in the trail; the three refusal cues (`not ok`, `do not proceed`, `the build is broken`) all read as Revise |
| M-5 recovery | 7 injections: defect-shaped feedback for wrong agent / bad enum / missing `certainty`, one JSON line + exit 1 + **0 bytes stderr** for truncated state, version refusal with `found_version`/`required_version`, `done` re-answers with the same summary |
| M-6 status | `read-only OK` by sha256; report carried all 11 fields; the `next_command` it printed continued the run |
| M-7 auto | `[BLOCKING]` aborts quoting the question; `docs_sync` auto-skips and records it; uncovered gate stops "rather than guessing" with the run dir intact |
| M-8 nightly | 3 driver calls, `start --args … --policy auto` + two `next --run "$run_dir"`; hard `return 1` when `start` returns no `run_dir`; bare `next` → error exit 1; the four nightly scenarios green |

**M-8's real night was not run** — it needs a real story, a worktree and an hour of a real host.
That, plus M-9 (pi, human policy) and M-10 (Claude Code), is what is left before merge.

## What it found

| id | finding | severity |
|---|---|---|
| W-1 | `Abort` writes to `events.jsonl` but not to state: `completed: false`, gate still open, `status` says `running`, and a bare `next` re-opens the gate. An aborted run looks live. | tracker **F-8** |
| W-2 | The v1-state refusal exits 1; M-5 expects 0 "on the action's own terms". | tracker **F-9** |
| W-3 | The same refusal's `escape` command — ``start "<run dir>"`` — is rejected by the CLI (`start requires --args "<value>"`). The working form `start --args "<run dir>" --root <project>` was verified to resume (`{"verb":"resume","found":"artifacts","stage":"coder"}`). | tracker **F-9** |
| W-4 | `status.next_command` is cwd-relative — correct in an installed project, fails when pasted from elsewhere. Note, not a defect. | documented |
| W-5 | Under auto, an abstention still writes `"answer":"Abort"` — a legal label — while its `interpretation` disclaims any rule. D1 fixed the reason; the trail line is still readable as a chosen answer. | tracker **F-10** |

W-3 is the one that would have cost a user real time: an escape hatch is read at the worst possible
moment, and this one does not run. Lesson recorded:
`docs/lessons/2026-11-12-a-recovery-command-must-be-run-verbatim.md`.

## Two fixture traps for the next walker

- Audit-file headings are `## modified` / `## pending — needs user decision` / `## skipped` /
  `## design doc`. Writing `## living docs pending` earns a real validator defect — the validator was
  right about the fixture.
- A `next` with no stdin re-emits the gate with its **cached** digest. Editing an artifact does not
  refresh the digest; answering does. Proven by calling `validateDocs` on the same run directory:
  corrected audit `{"ok":true,"problems":[]}`, pending line removed → the problem returns.

## Verification

| check | result |
|---|---|
| `node --test tests/scripts/*.test.mjs tests/scripts/acceptance/*.test.mjs` | 161 pass / 0 fail / 0 skipped |
| `doctor` on this repo | `ok`, 9 checks |
| Walkthrough Part 1 sign-off | M-1…M-7 ✅, M-8 ◐ (scripted half), M-9/M-10 ☐ |
| Working tree | only the user's own untracked files remain outside the commit |

## Related

- `docs/todo/forge-driver-v2-manual-test.md` — the scenarios and the quoted record
- `docs/todo/forge-driver-v2-tracker.md` — F-8, F-9, F-10
- `docs/workflow/run-20261031-131619/work-log.md` — the P5 run that preceded this
