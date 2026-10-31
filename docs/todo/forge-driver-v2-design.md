---
status: accepted
date: 2026-10-19
tags: [design, workflow, orchestrator, forge-driver]
---

# Script-driven orchestrator, take 2 — Design

## 1. Context

`script-drive-orchestrator` moved forge's control flow out of prose and into
`scripts/forge-driver.mjs`: the driver owns mode detection, the run directory, the
stage graph, routing, escalation caps and approval gates; `commands/forge.md` became a
thin executor that calls the driver, invokes the named subagent verbatim, relays the
user's answer, and loops. The dispatcher agent is gone. The motivation (recorded in
`docs/todo/script-driven-orchestrator.md` and
`docs/changelog/20260723-script-driven-orchestrator.md`) was that prose routing
drifts — an orchestrator model re-decides `sure` / `not_sure` from narrative text, and
small models get it wrong.

The experiment was tested for a week inside a consumer project as the nightly driver
(`commands/forge-autopilot.md`, `scripts/nightly/`), produced bugs, and was abandoned.
`docs/pi-agentic-pipeline-guide.md` records the outcome plainly: *"The driver-script
version was **not ported** — it is WIP/buggy."* The sessions and the exact failures
were never written down, so the branch carries no failure evidence.

This document is the bottom-up reconstruction of why it failed and the settled plan to
fix it.

**The branch is three months behind master.** Everything master added after the fork is
absent from the branch's `agents/*.md` and therefore from `scripts/prompts/*.md`, which
were derived from them:

```
ff0e8e3 (2026-07-03) ─┬─ 2716372 script-driven orchestrator ─ 7d729a2   ← branch tip
                      └─ 16 commits on master ────────────────────────  506fe11 (2026-08-27)
```

Missing on the branch: planner identity v2–v4, the `interview-me` rename and its
"decisions are mine, facts are the codebase's" rewrite, the `design-doc` skill,
`curate-learnings`, docs-writer's living-docs sync + design-doc closure +
`docs-updates.md` audit log, `[BLOCKING]`/`[VERIFY]` handling in doc-first mode, the
`{docs-dir}`/`{living-docs-dir}` placeholders, and the pipeline diagram. The branch
changelog's claim that "six other agent files are unchanged" is untrue against master.
So most apparent *deletions* in the branch are staleness, not decisions — and each one
is a place where the driver's contract disagrees with the agents it drives.

Faults F1–F11 and F15 were reproduced by driving `scripts/forge-driver.mjs` directly —
real CLI calls against synthetic run directories and hand-written handoff logs; F12–F16
come from reading the install and nightly surfaces against `master`:

| id | fault | evidence |
|---|---|---|
| F1 | Every protocol slip is fatal: `next` without `--user-response`, a missing handoff, or a handoff with no fenced JSON returns `{"action":"error"}` with exit 1, and `commands/forge.md` instructs the host to stop. | `error: --user-response is required while awaiting a user response` |
| F2 | Free-text gate answers are rejected: `proceed`, `continue`, `yes`, `looks good, go ahead` all die at `coder_unsure`. AskUserQuestion "Other" and pi's plain-text answers are the common case, not the edge case. | `error: unrecognized response "proceed" for gate coder_unsure` |
| F3 | Stale handoffs are accepted. On re-entry stages (Revise / Fix / escalation) the previous handoff is still on disk, so a premature `next` routes off it and the rework is silently skipped. | `Revise: reword scope` → `next` → `ask_user "Plan review"` with the planner never re-run, escalation counted |
| F4 | Gates carry no artifact. `ask_user` payloads contain question + options only, while master's prose required presenting `plan.md` in full — and the thin executor is forbidden from reading files. You approve what you have not seen. | gate payload inspection |
| F5 | Resume is broken: `docs-writer` is absent from `scanOrder`, so a finished run resumes into `test-writer`, and a run directory whose newest artifact is `docs-writer.md` aborts with "no completed steps found"; resuming a completed run returns `unexpected awaiting value: null`. | reproduced both |
| F6 | The docs-writer stage ignores its handoff: `certainty: dont-know` (master's signal for "docs not applied") goes straight to `done`. No `docs_sync` gate, no re-invoke, no `docs_updated` / `docs_pending` / `design_doc` lines in the summary. | reproduced |
| F7 | Escalation counters are conflated: one `escalations.coder` budget is shared by clarify bounces, qa review fixes, user-fix bounces and test-bug fixes, and is never reset, so "you have reached the limit" fires during legitimate work. The cap is 2 reworks, not 3. A unit test locks this conflation in. | `escalations: {coder: 2}` after one review loop plus one test bounce |
| F8 | Mode detection is string shape only: a task ending in `.md` becomes doc-first against a file that does not exist; resume detection keys on a `/run-` substring. | `/forge "fix the typo in docs/install.md"` → doc-first |
| F9 | Handoff parsing takes the first ```json fence anywhere, ignores the `agent` field, and validates no enums — `test_result: "passed"` reads as not-`fail` (a pass), and a YAML-front-matter handoff is fatal. | reproduced |
| F10 | User text travels through `--user-response "<text>"`: quotes, backticks and `$(…)` break or execute, and multi-line answers cannot be passed. | call shape |
| F11 | No observability. `.forge-state.json` is rewritten in place; there is no append-only record of the actions taken, so a failed run cannot be reconstructed. | code + this whole exercise |
| F12 | Two pipelines exist and neither is wired up: interactive (`forge.md` + driver) and unattended (`forge-autopilot.md` + dispatcher + `gate.sh`). They already disagree — `scripts/nightly/nightly-forge.sh` invokes `/forge-legacy-autopilot`, a command that exists in neither this branch nor `master`, and `gate.sh`'s header names the same dead command. `gate.sh`'s validation and send-back rules exist nowhere in the driver. | `nightly-forge.sh:176`, `gate.sh:2` |
| F13 | Install drift: templates say `skill: grill-me` while master ships `skills/interview-me/SKILL.md`, and the branch installs `commands/grill-me/skill.md` (lowercase — Claude Code discovers `SKILL.md`); bootstrap defines 4 placeholders while master's agents reference `{docs-dir}` and `{living-docs-dir}`; the README says "five placeholders", has a broken bold marker, and dropped the animated diagram. | `bootstrap.md`, `README.md`, `skills/` |
| F14 | The planner's plan-contract validation step (master's Stage 1, a subagent with no structured contract) has no counterpart in the driver — the concern raised in `docs/todo/script-version_strict-gating.md`: gates trust a self-reported word. | `docs/todo/script-version_strict-gating.md` |
| F15 | `start` creates the run directory before validating anything, so failed starts leave empty `run-*` dirs; `{workflow-dir}` is resolved against the host's cwd, so runs land wherever the host happens to be. | code |
| F16 | The nightly safety net is unshipped: `scripts/nightly/nightly-settings.json` installs a `PreToolUse` guard pointing at `$CLAUDE_PROJECT_DIR/.claude/hooks/tool_guard.py` — a file that exists nowhere in this repo, is not copied by `bootstrap.md`, and lives under gitignored `.claude/`. An unattended run gets whatever that guard was, or none. | `find` and `git ls-files` show no hook on branch or master |
| F17 | **The driver cannot read the handoff format its own agents write.** `readHandoffJson` accepts only a fenced ` ```json ` block, while master's planner writes a bare JSON object followed by a line of `---` — the shape the nightly's own report parser expects. After the D1 rebase every stage handoff fails to parse, `routeAfterStage` returns `error`, and the run stops at stage one. The parser was written against the fenced illustration in the pre-fork agent file, not against the format the pipeline actually emits, which makes this the most likely cause of the abandoned first attempt. | `scripts/forge-driver.mjs:66-72` vs `master:agents/planner.md:248` and `scripts/nightly/report.py:104-120` |
| F18 | Everything the branch deleted from `master` is still current. The fork predates 16 master commits: planner identity v2–v4, the `design-doc` skill, docs-writer's living-docs sync and design-doc close-out, `{docs-dir}`/`{living-docs-dir}`, `[BLOCKING]`/`[VERIFY]` intake. The branch's 12 templates were derived from three-month-old prose, so "the agents already say this" is true of master and false of the branch. | `git log --oneline ff0e8e3..master` |

The 81 existing tests pass. Several of them *assert* the faults above (F1, F2, F7, F6),
so the suite is part of the problem: it encodes the current contract, not the intended
one.

## 2. Decisions

### D1 — Rebase the driver onto master; master's prose is the contract source of truth

**approach:** Start from current `master`. `commands/forge.md` on the new branch is only
the thin executor loop; every stage's *content* lives in `agents/*.md` and
`scripts/prompts/*.md`, re-derived from master's stage text (its validation step, its
present-in-full gate wording, its summary shape, its docs-writer Part A/B/C/D). Deleting
the dispatcher stays a deliberate diff: routing moves to code, judgment stays with the
agents.

**rationale:** The branch's failures split into "the driver is fragile" and "the driver
drives 3-month-old agents". Only the second class is invisible at review time, and
rebasing makes the diff honest: `agents/*.md` becomes byte-identical to master, so the
only new surface is control flow plus prompts.

**rejected:** *Merge master into the branch* — conflicts in `agents/*.md` would resolve
in the branch's favour by inertia, which is how F13 and F6 got in. *Selective
forward-port* — hands the reviewer the job of reconstructing the contract by hand, the
exact analysis that took this investigation.

### D2 — One machine-readable contract module shared by driver, prompts and tests

**approach:** `scripts/forge/contract.mjs` declares the stage graph, every handoff's
required fields and enum values (`status: done|escalate`,
`certainty: sure|unsure|dont-know`, `test_result: pass|fail`), the section names the
prompts depend on (`## Handoff JSON`, `## What I did`, `## Why I am handing over`,
`## Open issues`, `## Plan`, `## Open questions`, `## Reachability`), the gate ids and
their option sets. Driver validators, the `ask_user` digests and the test suite all read
that one module. A test asserts that each `agents/*.md` still documents the fields and
section names the contract requires, and that each `scripts/prompts/*.md` asks for
exactly the artifact its stage's validator will check.

**rationale:** Drift is the failure mode that killed take 1, and it was silent because
the contract existed only as prose in two places. A single source makes a master-side
agent edit fail loudly — the test names the field that went missing.

**rejected:** *Generate templates from the agent files* — removes drift entirely but
turns the agent prose into a template language and makes hand-editing an agent
awkward, which is the thing forge is best at. *Docs and review discipline only* — zero
code, and it already failed once on this very branch.

### D3 — A recovery ladder instead of fatal errors

**approach:** The action vocabulary becomes `invoke_agent | ask_user | wait | done |
abort | error`. `error` is reserved for unrecoverable conditions (no state file,
unwritable run directory, contract violation in the driver's own data). Everything else
recovers, bounded and logged:

| condition | driver behavior |
|---|---|
| expected handoff absent | re-emit `invoke_agent` for the same stage with a one-line nudge (`wait` first if the agent may still be running) |
| handoff present but stale (D4) | re-emit `invoke_agent` for the same stage; state records `retries[stage]` |
| handoff present, schema invalid | re-invoke the same agent naming the exact defects ("handoff JSON: `test_result` must be `pass` or `fail`") |
| retry budget for the stage exhausted (3) | `ask_user` with the defect list and `Proceed anyway` / `Retry` / `Abort` |
| protocol slip (`next` while awaiting an answer, answer without a prompt) | re-emit the pending action unchanged, with a `note` explaining the slip |

**rationale:** The driver sits between a language model and a filesystem: misordered
calls are the expected case. A run that costs 30 minutes of subagent work must not die
because the executor called `next` one step early — and after F1 the only recovery was
deleting the run directory.

**rejected:** *Ask the user on every slip* — honest but stops an unattended nightly run
on every hiccup, which is what the auto policy exists to avoid. *Keep hard errors and
make resume better* — deterministic, but the pipeline's whole value is finishing
unattended work; dying mid-run is the failure we are fixing.

### D4 — Handoff freshness and schema validation

**approach:** On every `invoke_agent` the driver records, in `.forge-state.json`, the
stage, the timestamp, and a fingerprint (size + content hash) of the target handoff file
if it already exists. A handoff is only accepted when its fingerprint differs from the
recorded one. Parsing is strict about placement and tolerant about content, in this order
(`handoff.mjs`): a leading **bare JSON object** outside any fence, then a fenced `json` block
inside the region above the `---` divider (the shape master's templates show), then a fenced
block anywhere — deprecated, and the caller logs the form it settled for. There is **no YAML
front-matter path**: no agent writes one, and a second accepted shape is a second way to be
ambiguous. the `agent` field must match the expected stage; required fields and enums are
checked against `contract.mjs` (`test_result` normalises `passed`/`FAILED`, missing
`certainty` is `unsure`, not `sure`). Rejections are recorded verbatim in the event log
(D8) and fed into the re-invoke prompt (D3).

**rationale:** F3 is the most dangerous fault found: it does not stop the run, it makes
the run *silently skip the work the user just asked for* — a Revise is accepted, then
the old plan goes to the coder. A fingerprint is the only freshness signal available
where file mtimes are coarse and the file is overwritten in place.

**rejected:** *mtime comparison alone* — one-second granularity plus hosts that copy or
restore run directories make it both flaky and exploitable by the very resume path it
guards. *Require each agent to write a nonce from the driver's prompt* — works, but puts
a burden on the agent prose for a driver-side problem.

### D5 — Deterministic validators at every stage, able to override self-reported certainty

**approach:** `scripts/forge/validators.mjs`, porting and extending the checks
`scripts/nightly/gate.sh` already runs, driven by the contract:

| stage | validated | on failure |
|---|---|---|
| planner | `plan.md` exists; required sections (`## Scene`, `## Plan`, `## Open questions`); `### Step N —` step headings; every `## Reachability` row has a `| yes |` / `| no |` verdict; `[BLOCKING]` present ⇒ never auto-approvable; `- researcher:` recorded in `planner.md ## What I did` | certainty forced to `unsure`, defects listed in the gate digest and injected into `planner-revise` |
| coder | `coder.md` exists with valid handoff; `files_touched` non-empty; escalate branch carries `escalate_reason` | gate with defect list |
| qa-reviewer | `review-findings.md` exists, contains a `## Verdict` and at least one finding or an explicit clean verdict | certainty forced to `unsure`, re-invoke once |
| test-writer | handoff `test_result` present and a contract enum; `tests_updated` recorded | gate with defect list |
| docs-writer | `docs-updates.md` written; `docs_updated` / `docs_pending` arrays present | gate before `done` (D7) |

Validators are pure functions of the run directory. Their output is data: the `digest`
in the gate payload (D6), the `problems` list in a revise/fix prompt, and one line in
the event log. A validator never edits an artifact.

**rationale:** This is the reason to have code in the loop at all: the certainty field is
the agent's opinion, and an agent that skipped its researcher dispatch reports `sure`
with a straight face. F14 is the design gap the branch was created to close, and
`gate.sh` already proved the checks work against real runs — on the *other* pipeline.

**rejected:** *Plan gate only* — cheapest, but review and test stages are where a
confident wrong agent costs the most, since their output is the last thing between the
run and `done`. *Also run the project's own test command and diff* — genuine ground
truth, but it needs per-project configuration (test command, diff base) and pushes the
driver into the repo; the same checks already belong to the host and to the nightly
wrapper. Deferred to the CoPilot/later phase (D9), tracked in §4.

### D6 — Gates present the artifact by path and take the answer back on stdin

**approach:** `ask_user` carries the artifact to show and a driver-computed digest:

```json
{
  "action": "ask_user",
  "gate": "plan_approval",
  "header": "Plan review",
  "question": "Plan ready for review — how to proceed?",
  "present_first": {"path": "docs/workflow/run-…/plan.md"},
  "digest": {
    "open_questions": ["[BLOCKING] which DB?"],
    "validation": ["Reachability row 3 marked no", "no '- researcher:' in planner.md ## What I did"],
    "certainty_override": "sure -> unsure"
  },
  "options": ["Approve", "Revise", "Abort"],
  "free_text": true
}
```

The executor reads `present_first.path` and shows it in full before asking — that read
is the one file access the thin executor is allowed, and it is scoped to that path. The
answer goes back on stdin, verbatim, with no shell quoting:

```
node scripts/forge-driver.mjs next --run DIR <<'EOF'
revise: use sqlite, not postgres
EOF
```

Matching is normalised and total: canonical label → case-insensitive prefix → keyword or
ordinal (`1`/`2`/`3`, "approve", "abort") → otherwise free text. Free text is never an
error: for `Revise`-style gates it becomes the correction handed to the agent, and the
driver names the interpretation it chose ("interpreting your answer as a revision
request"). An answer that changes meaning under interpretation (`Approve, but add
metrics`) is routed to the agent as an instruction rather than dropped.

**rationale:** F2 killed runs on "looks good, go ahead", and F4 meant the answer to
"Approve?" was given blind. Path-not-content keeps the orchestrator context small — the
whole point of the thin executor — while the digest guarantees a host that skims the
file still surfaces the blocking questions and validator complaints. Stdin removes F10:
quotes, backticks, `$()` and multi-line answers arrive as typed.

**rejected:** *Inline the artifact text in the payload* — maximally host-independent,
but re-sends the whole plan on every gate round-trip, including on resume, which is the
context cost the driver was written to remove. *Digest only* — cheapest, and it asks you
to approve a plan you never read.

### D7 — Restore the full stage set, including plan validation and the docs-writer close-out

**approach:** The stage graph becomes: planner → **plan validation (driver code, D5)** →
`plan_approval` gate → coder → qa-reviewer → `review_approval` gate → test-writer →
docs-writer (changelog + living-docs sync + design-doc close-out, i.e. master's
Part A/B/C/D, restored to `agents/docs-writer.md` and `scripts/prompts/docs-writer.md`)
→ `docs_sync` gate → `done`. `docs-writer`'s handoff is read like any other:
`certainty: dont-know` or a non-empty `docs_pending` opens the `docs_sync` gate with
Apply / Skip / Abort, and Apply re-invokes docs-writer with the pending list. The `done`
summary carries master's shape: files changed, test result, changelog path, living docs
applied and pending, `design_doc` → `design_doc_status` (+ `design_doc_archived`), and
the run-directory log listing including `docs-updates.md`. `scanOrder` gains
`docs-writer` as most advanced, and resuming a completed run returns the summary instead
of an error.

**rationale:** F6 and F5 are the same root cause: the docs stage was treated as a
formality rather than a stage with a contract, so its signal, its gate and its
place in resume all went missing. Master already designed the `docs_sync` gate and the
summary lines; re-deriving them is cheap and keeps the two implementations saying the
same thing to the user.

**rejected:** *Leave docs-writer changelog-only* — that is the current state and it
silently discards the living-documentation sync, which is the mechanism that keeps the
repo's docs true. *Gate on every docs candidate* — master's design already applies `sure`
candidates without asking and only reports the rest; re-asking per file would make the
final gate noisy.

### D8 — Per-cause escalation ledger, and an append-only event log

**approach:** `.forge-state.json` gains `version: 2` and a ledger keyed by cause —
`planner_revise`, `planner_escalation`, `coder_clarify`, `coder_review_fix`,
`coder_user_fix`, `coder_test_fix`, `testwriter_review_fix` — each capped at 3 reworks, each reported
by name. The last of the seven exists because a finding that names only test files cannot be worked by
the coder, whose definition bars it from `tests/`; the driver routes on the paths the findings name.
The cap gate says which budget ran out and what it was being used for, and the ledger
delta is written to the log. Alongside it, the run directory gets `events.jsonl`: one
line per driver decision — verb, action emitted, agent, template, validator results,
gate + raw answer + interpretation, ledger delta, timestamp. A `status` verb prints
where the run is, what it is waiting for, the last error and the next command.

**rationale:** F7 makes the pipeline quit during normal work because one integer stands
for four different loops. F11 is why this investigation had to re-derive behaviour from
code: the only state file is overwritten on every transition, so a week of nightly runs
left no trace. Per-cause keys match how the caps are actually meant to work — "don't
loop the same fix three times" — and the log makes a failed run legible after the fact.

**rejected:** *One budget per stage* — closer to the old "max 3 loops per stage" prose,
but a legitimate review-fix plus test-fix plus clarify sequence still caps out, which is
the complaint. *One run-wide budget with warnings at 70%* — keeps total cost visible and
is tempting for its simplicity, but it cannot tell the user which loop is stuck, and
"stuck" is the thing caps exist to detect.

### D9 — One pipeline, two gate policies; the unattended variant is a mode, not a second command

**approach:** The driver takes a gate policy — `human` (default, `ask_user` on every
gate) or `auto` (`--policy auto`), which resolves gates deterministically the way
`scripts/nightly/gate.sh` does today: the first send-back per gate is honoured, the
second is skipped with a note in the log, a `[BLOCKING]` question or a failed
`[VERIFY]`-style check aborts the run with the reason. `commands/forge-autopilot.md` and
`gate.sh` are retired; `scripts/nightly/nightly-forge.sh` stops naming a command of its
own and starts a host with the thin executor plus `--policy auto`, keeping the story-queue
contract `story.py` defines (`id`, `title`, `priority`, `status`, `branch`, `run`,
`verdict`, `started`, `finished`) and the report shape `report.py` reads. Gate ids, option
labels and interpretation rules are one definition for both policies. The `PreToolUse`
guard the nightly settings file wires up becomes a tracked template file installed by
`bootstrap.md`, so unattended runs are guarded by something that ships.

**rationale:** F12 is the divergence that turned a one-week experiment into an
unmaintainable fork: two definitions of the same pipeline, one with working validation
rules and one without, and the unattended one driving a command name that no longer
exists in the repo it lives in. Counting was already moved out of the prompt for exactly
this reason — `gate.sh`'s own header says miscounting is what a confidently wrong model
gets wrong; gates are the same kind of decision.

**rejected:** *Keep prose autopilot separate* — two pipelines drift at the rate of
commits, and this branch is the evidence. *Drop nightly from the template* — the runner
is genuinely useful, but its consumer-specific defaults (`WORKTREE_BASE` beside the repo,
the `claude` binary name, a systemd timer) are one project's setup. They stay
env-overridable and gain documented `scripts/forge.json` counterparts (D10) rather than
being deleted.

### D10 — Configuration in `scripts/forge.json`, resolved from the driver's own location, with a `doctor` preflight

**approach:** `scripts/forge.json` holds `workflowDir`, `docsDir`, `livingDocsDir`,
`changelogDir`, `projectRoot` and the runner overrides (`model`, `host`). The driver
resolves them relative to its own file, not the process cwd, and accepts `FORGE_*`
environment overrides so a git worktree runner can point each run at its own tree; an
explicit `--root` flag overrides both. `forge-driver.mjs doctor` preflights an install:
config parses, no `{placeholder}` token survived bootstrap substitution, all 12 prompt
templates present, all agent files discoverable in the host's location (`agents/` for
Claude, `.pi/agents/` for pi), skill names resolvable, run directory writable, Node
version adequate — and prints a pass/fail table. `start` runs the same checks and
creates the run directory only after they pass.

**rationale:** F13 and F15 are install-time faults that look like runtime bugs, which is
the worst possible combination for diagnosis — the pi guide's integration notes say the
same thing from the other side (absolute `{driver-script}` paths, missing prompts).
`doctor` turns "the pipeline misbehaves" into a named missing file before any subagent
is paid for, and gives the CoPilot port a checklist to satisfy.

**rejected:** *Keep placeholder substitution and just check it* — one mechanism, but two
sources of truth for the same path the moment anyone edits `bootstrap.md`, and it still
cannot tell the driver where it was installed from. *Environment only* — ideal for the
runner, hostile for interactive users who should never have to export anything.

### D11 — Module tree with a thin CLI entry

**approach:** `scripts/forge-driver.mjs` stays the single command the host runs
(`start | next | status | doctor`) and imports `scripts/forge/{contract,state,machine,gates,validators,ledger,render,interpret,policy-human,policy-auto,log}.mjs`.
Zero runtime dependencies, Node built-ins only, ESM, runnable by absolute path. The
install story is unchanged because `bootstrap.md` already copies the whole `scripts/`
tree.

**rationale:** With validators, an interpreter, two policies, a ledger and a log, a
single file reaches well past a thousand lines and every change touches the same review
surface. Since install already copies `scripts/`, modularity costs the consumer nothing.

**rejected:** *Keep one file* — trivially copyable into a foreign project, but the copy
is exactly what goes stale; a documented `scripts/forge/` directory is no harder to copy
than a file. *Modules plus a generated bundle* — best install ergonomics, and the worst
place for a repo whose install story is "copy these files": a build step nobody can
debug from a checkout.

### D12 — Host scope now: Claude Code and pi, harness-neutral payload; CoPilot deferred with a checklist

**approach:** The driver's JSON stays host-neutral — no tool names, no host vocabulary.
Two executor prompt templates ship: `commands/forge.md` for Claude Code (AskUserQuestion
with `options` + `free_text`, `Task` with `subagent_type`) and a pi variant under
`.pi/prompts/` that presents the same gate as a plain-text question with numbered options
and pipes the answer back, and dispatches subagents with `agentScope: "both"` so
project-level agents win. The payload's `present_first` / `digest` / `options` /
`free_text` fields are identical in both. The CoPilot surface keeps the same
`commands/forge.md` and is validated later.

**scope note:** neutrality is a property of the driver payload and the executor templates, and the
check says so — it greps `*.md` and `*.mjs` for host flags. The **nightly harness is Claude-only
today**: `scripts/nightly/nightly-forge.sh` names `CLAUDE_BIN` and passes `--output-format json` and
`--permission-mode dontAsk`. That is a known gap, not a violation of this decision; closing it is the
`FORGE_HOST_CMD` port in `docs/todo/forge-driver-v2-fix-options.md`. Do not describe the nightly as
host-neutral until it is.

**rationale:** pi is where forge actually runs today — `docs/pi-agentic-pipeline-guide.md`
documents the full port of the *prose* pipeline and explicitly excludes the driver.
Making the fixed driver host-neutral costs nothing now and is the precondition for the
later CoPilot phase; a payload that survives two very different hosts is evidence the
abstraction is right.

**rejected:** *Claude only* — leaves the driver unported in the environment in daily use,
which is how take 1's fixes never got exercised. *All three hosts now* — CoPilot's Bash
capability (the guide lists it as untested) decides whether the driver runs at all there,
and that answer should not gate the other two.

### D13 — Mode detection uses the filesystem, and ambiguous input asks

**approach:** `start` classifies by fact, not shape: an existing directory, or an
argument resolving to an existing `.md` file, wins; a plain string is an idea;
`--mode idea|doc|resume` overrides. An argument that *looks* like a path but does not
exist returns an `ask_user` — "no such file: `docs/install.md`, treat it as an idea or
abort?" — rather than guessing.

**rationale:** F8 sends a task that merely mentions a filename into doc-first mode, where
the planner is told to read a plan that is not there. Mode is the one decision that
cannot be corrected later, so it gets a check instead of a regex.

**rejected:** *Shape-only detection with a better regex* — a regex cannot distinguish
"fix the typo in docs/install.md" from "implement this plan", because the difference is
not textual. *Silent fallback to idea-first* — the run proceeds with a prompt the user
never intended.

### D14 — Repo hygiene, skills, and documentation catch-up

**approach:** Commit the currently-untracked material that belongs to the template
(`docs/lessons/`, `docs/pi-agentic-pipeline-guide.md`, `assets/pipeline.py`); keep
`docs/workflow/` and `docs/nightly/reports/` gitignored and ship one redacted example run
under `examples/workflow/run-…/`; regenerate the pipeline diagram without the dispatcher
and re-link it in the README; restore `skills/interview-me/SKILL.md` (uppercase, master's
content) and update every `skill:` reference in the templates to match; reconcile the
placeholder set with master (`{docs-dir}`, `{living-docs-dir}`, `{changelog-dir}`,
`{workflow-dir}`, plus the config module) and make `bootstrap.md`, `README.md` and
`docs/workflow-template.md` agree on it and on the template count; fix the README's broken
bold marker and its "five placeholders" claim; add a changelog entry for the pipeline
change itself.

**rationale:** `docs/lessons/install-path-inference.md` already recorded that gitignoring
`docs/` swallows the examples the template is supposed to ship, and
`docs/lessons/prompt-contract-contradictions.md` that a prompt pointing at a skill or
section that does not exist makes an agent improvise. Both apply here: the diagram still
shows a deleted agent, the README counts placeholders that do not exist, and the
lowercase `skill.md` is why `skill: grill-me` resolves to nothing in a real install.

**rejected:** *Track `docs/workflow/` runs in git* — searchable history of past runs, at
the cost of a noisy diff per run in every consumer project and, in this repo, commits
containing whatever a nightly run produced (the run already committed at
`docs/workflow/run-20260723-135841/` is exactly that). *Aggressive cleanup* (delete the
nightly runner and the example) — tidiest tree, discards the only real-world usage
evidence there is.

### D15 — The test suite is rewritten against the new contract, and a fault-injection harness drives it

**approach:** The 81 subprocess tests are re-derived from `contract.mjs`, including
tests that *replace* the ones asserting F1, F2, F6 and F7. A fake-host harness drives the
whole machine under both policies with fault injection: missing handoff, fenced-YAML
handoff, wrong `agent` field, stale handoff, premature `next`, double `next`, empty
answer, free-text answer, `Other`-style answer, each validator rejection, each ledger
cap, resume at every gate, resume of a completed run, resume with no state file.
Termination is asserted per scenario (no infinite loops), and every scenario asserts the
event log explains what happened.

**rationale:** The existing suite is green with F1, F2, F6, F7 present, which is what
"passing tests" is worth when they encode the observed implementation. Fakes at the
driver's real boundary — argv, stdin, the run directory — are the only place this class
of bug is reachable.

**rejected:** *Unit tests only* — fast, and the faults that ended take 1 all live at the
seam between host, driver and filesystem. *Harness-first TDD against the current driver* —
produces the cleanest evidence chain, but the current driver is being re-based onto
master (D1) and re-shaped into modules (D11), so a red baseline against that code is
throwaway work.

## 3. Affected files

| path | change |
|---|---|
| `scripts/forge-driver.mjs` | thin CLI entry: `start`, `next`, `status`, `doctor`; argv/stdin parsing; delegates to `scripts/forge/*` |
| `scripts/forge/contract.mjs` | new — stage graph, handoff fields and enums, section names, gate ids and options |
| `scripts/forge/state.mjs` | new — `version: 2` state read/write, atomic replace, migration from v1 |
| `scripts/forge/machine.mjs` | new — stage routing, recovery ladder, `wait`/retry semantics, invoke fingerprints |
| `scripts/forge/gates.mjs` | new — gate questions, `present_first`, digest assembly, resume-parity rendering |
| `scripts/forge/validators.mjs` | new — per-stage artifact validators, certainty override, problem lists |
| `scripts/forge/ledger.mjs` | new — per-cause escalation budget, cap gates naming the cause |
| `scripts/forge/interpret.mjs` | new — answer normalisation: label, prefix, keyword, ordinal, free text |
| `scripts/forge/render.mjs` | from the driver's `renderTemplate`; placeholder set from `scripts/forge.json` |
| `scripts/forge/policy-human.mjs`, `scripts/forge/policy-auto.mjs` | new — gate resolution for interactive and unattended runs |
| `scripts/forge/log.mjs` | new — append-only `events.jsonl`, `status` assembly |
| `scripts/forge.json` | new — workflow/docs/living-docs/changelog dirs, project root, runner overrides |
| `scripts/prompts/*.md` | re-derived from master's stage text; docs-writer prompt restored to changelog + living docs + design-doc close-out; `skill:` references corrected; validation and `docs_sync` wording aligned with the code |
| `commands/forge.md` | thin executor; stdin answers; scoped read of `present_first.path`; never stops on a recoverable action |
| `.pi/prompts/forge.md` | new — pi variant: numbered plain-text gates, `agentScope: "both"` |
| `agents/docs-writer.md` | restored to master's full contract (Part A/B/C/D), with the handoff fields the validators read |
| `agents/dispatcher.md` | deleted (routing lives in code); `agents/planner.md` and the rest byte-identical to `master` |
| `bootstrap.md` | placeholder set and install tree updated for `scripts/forge/`, `scripts/forge.json`, `examples/`; `doctor` added as a verification step |
| `README.md` | pipeline description without the dispatcher, placeholder count and install tree corrected, broken bold marker fixed, diagram re-linked |
| `assets/pipeline.py`, `assets/*.svg` | tracked; diagram regenerated without the dispatcher node |
| `skills/interview-me/SKILL.md`, `skills/design-doc/SKILL.md`, `skills/curate-learnings/` | master's versions, uppercase `SKILL.md`; `grill-me` command removed |
| `scripts/nightly/nightly-forge.sh` | drives the thin executor with `--policy auto` instead of the deleted `/forge-legacy-autopilot`; story-queue and report contracts unchanged; consumer defaults stay env-overridable |
| `scripts/nightly/nightly-settings.json` | guard hook path pointed at a tracked, bootstrap-installed file |
| `hooks/tool_guard.py` | new — tracked `PreToolUse` guard installed by `bootstrap.md`, so the unattended policy has the tool allowlist its settings file promises |
| `scripts/nightly/story.py`, `scripts/nightly/report.py` | field-compatible; report gains the per-story `events.jsonl` decision trail |
| `scripts/nightly/gate.sh` | deleted — policy moves to `scripts/forge/policy-auto.mjs` |
| `commands/forge-autopilot.md` | deleted — unattended mode becomes a policy |
| `docs/workflow-template.md` | gains `events.jsonl`; document list aligned with the restored stages |
| `examples/workflow/run-…/` | new — one redacted example run replacing the committed `docs/workflow/` run |
| `.gitignore` | `.claude/`, `docs/workflow/`, `docs/nightly/reports/`; `docs/lessons/`, `assets/`, `docs/todo/` tracked |
| `tests/scripts/test_forge-driver.mjs` | rewritten against `contract.mjs`; fault-injection scenarios; both policies; termination and log assertions |
| `tests/scripts/fake-host.mjs` | new — scripted host driving the CLI end to end |
| `docs/todo/script-version_strict-gating.md` | superseded by D5, marked accordingly |
| `docs/changelog/` | entry for the pipeline change itself |

## Failure modes

- **Validator false positive.** A hand-written or resumed `plan.md` uses different
  section wording than `contract.mjs` expects; the planner is reported `unsure` and the
  gate shows a defect that is not real. The gate stays passable and the event log records
  which rule fired, so the user can see the mismatch rather than being blocked.
- **Fingerprint false stale.** A host that copies or restores a run directory can make a
  fresh handoff look identical to the recorded fingerprint; the driver re-invokes the
  agent once and then gates, so the outcome is a wasted subagent call, not a wrong result.
- **Interpretation mismatch.** A free-text answer is read as a revision when the user
  meant an approval. The driver echoes its interpretation in the emitted action, and the
  gate can be answered again — an `ask_user` is idempotent until it resolves.
- **Auto-policy loop.** With `--policy auto`, a stage that fails validation on every
  attempt consumes its ledger and then aborts with the accumulated defect list in
  `blocked_reason`; the run cannot spin, and the nightly report says why.
- **Missing skill.** A prompt template naming a skill the host cannot resolve makes the
  planner improvise an interview. `doctor` fails the install on an unresolvable skill
  name, so this is caught before the first run.
- **stdin unavailable.** A host whose Bash tool cannot pipe a heredoc gets an explicit
  driver error on the first gate, and `scripts/forge.json` can switch that install to the
  documented answer-file fallback.

## Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| Re-deriving 12 templates from master re-introduces wording drift | med | D2's contract test asserts each template asks for the artifact its validator checks; the templates' prose is copied from master's stage text, not rewritten |
| Validators are too strict and block runs that would have been fine | med | Validators override certainty and inform a gate; only `[BLOCKING]` blocks, and only in the auto policy. Every rejection prints the rule that fired |
| Rewriting the test suite hides a regression the old tests guarded | med | Replace tests one behaviour at a time and keep the fault-injection matrix in the repo, so the replacement coverage is reviewable scenario by scenario |
| Auto policy removes the human check from a run that needs one | med | `[BLOCKING]` questions and validator failures abort rather than proceed in `auto`; the first send-back per gate is still honoured |
| Two executor templates (Claude, pi) drift apart | med | One payload spec in `contract.mjs`; the pi template is a rendering of the same fields, and one harness scenario drives both payloads |
| CoPilot surface left untested while the code assumes a neutral payload | low | accepted — the payload carries no host vocabulary, so the CoPilot port is additive; §4 tracks the Bash-capability question |
| `scripts/forge.json` becomes a second source of truth next to `bootstrap.md` | med | `doctor` compares config against the installed tree and fails on an unsubstituted placeholder or an unresolvable path |

## Consequences

- **(+)** Control flow, gates, validation and budgeting live in one reviewable place; a
  change to the pipeline is a code change with tests, not a prompt edit whose effect is
  discovered by a model three stages later.
- **(+)** Interactive and unattended runs share one stage definition, so nightly coverage
  exercises the same pipeline the interactive user runs.
- **(+)** `events.jsonl` and `status` make a finished or failed run legible without
  replaying it — the specific thing that made take 1's failures unrecoverable.
- **(+)** `agents/*.md` matching `master` byte-for-byte means future master changes are a
  clean rebase, and the contract test names the fields a change touched.
- **(−)** More moving parts at install time: `scripts/forge/`, `scripts/forge.json`, the
  module tree and the `doctor` step all have to be present, so an incomplete copy fails
  loudly instead of half-working.
- **(−)** The driver becomes the definition of the pipeline. Editing flow now requires
  code changes and tests; the prose-only path stays alive as documentation of intent
  rather than as a runnable alternative.
- **(?)** `contract.mjs` is a candidate for the template's public surface: consumers could
  declare their own stages and gates. Nothing here depends on it, but it is the natural
  extension point and a later plan should decide deliberately.

## Evaluation plan

1. **Contract tests** — every gate, option set, handoff field and stage transition
   asserted from `contract.mjs`; agent files and templates asserted consistent with it.
2. **Fault-injection matrix** — the fake-host harness runs, under both policies: missing
   handoff, YAML-front-matter handoff, wrong `agent` field, stale handoff, premature
   `next`, double `next`, empty answer, free-text answer, `Other`-style answer, each
   validator rejection, each ledger cap, resume at every gate, resume of a completed run,
   resume with no state file. Per scenario: terminal state, action sequence, and that
   `events.jsonl` explains the decision.
3. **Termination proof** — no scenario can exceed its ledger; asserted, not observed.
4. **Doctor check** — a deliberately broken install (missing template, unsubstituted
   placeholder, missing skill) fails `doctor` with the named defect.
5. **Real smoke run** — one complete run in a throwaway repo on pi with the restored
   stages, plus one `--policy auto` run that hits a `[BLOCKING]` plan and stops. The
   transcript, `events.jsonl` and the run artifacts are committed under `examples/` as
   evidence.
6. **Acceptance** — every fault F1–F18 has a test or a `doctor` check that reproduces it
   on the pre-fix code and passes after; the fault table in §1 is the checklist.

## Open questions

- **[DEFERRED — CoPilot phase]** Whether the GitHub Copilot CLI/IDE host can run `node` via its
  Bash tool (D12). This decides whether the port is a payload exercise or needs a different
  execution model, so it stays open until that phase opens. Nothing on this branch depends on it:
  the shipped hosts are Claude Code and pi.
- **[RESOLVED]** pi's subagent dispatch payload — `docs/pi-agentic-pipeline-guide.md:75`: the example
  extension's `subagent` tool, `agentScope: "both"` so project agents beat user agents, `cwd` passed
  when the session directory differs, task prompt forwarded verbatim. Handoff semantics: the subagent
  writes its own log (`scripts/prompts/executors/pi.md:95`). Proven by the unattended run at
  `examples/workflow/run-20261031-125958/`.
- **[POST-MERGE — needs data]** Whether `AUTO_SEND_CAP` (`contract.mjs:486`, one today) is the right
  `auto` budget rather than zero or two. Source, once a week of nights exists: per run `events.jsonl`, the events with a
  `gate` field whose `answer` was not an exact option label (the `interpretation` says so), split by
  gate and policy. Zero is right if most send-backs repeat the same defect; two is right if a first
  send-back usually succeeds. Do not decide this from impressions.

## Addendum — 2026-10-19

**`docs_sync` under `auto` is settled: Skip.** The open question above (whether an unattended
run should apply living-doc syncs and design-doc close-out, or leave them) is resolved in favor
of **Skip**: a nightly run writes its changelog as docs-writer's own stage work, records
`docs_pending` in the summary and the event trail, and does not edit living docs or archive
design docs. Rationale: the changelog is a record of what happened, so writing it unattended is
faithful; a living-doc edit and a design-doc archive are *claims about the present state of the
system*, and an unmanned run cannot know whether a human has since changed the doc or whether
the story survived contact with the branch. The human pass therefore still has something to
read rather than something to audit.

Consequences: D9's auto table gains a row (`docs_sync` → `Skip`), and the nightly report shows
an explicit pending-docs column so a run that accumulated docs work is visible rather than
silently deferred.

## Related docs

- `docs/todo/forge-driver-v2-plan.md` and `docs/todo/phases/phase-0..5` — the phasing, the
  acceptance criteria (`AC-Pn-m`) and the per-stage contracts (`SC-<stage>-n`) derived from
  this document. This one stays decision-only: if a phase finds a decision needs amending, the
  amendment is appended here as a dated addendum rather than rewritten into a phase that has
  already run, so the rationale is never retrofitted to whatever got built.
- `{docs-dir}/todo/script-driven-orchestrator.md` — the original analysis and hybrid plan
- `{docs-dir}/todo/script-version_strict-gating.md` — the strict-gating note this document resolves in D5
- `{docs-dir}/pi-agentic-pipeline-guide.md` — the pi port of the prose pipeline; the driver was explicitly excluded
- `{docs-dir}/lessons/prompt-contract-contradictions.md` — why `skill: grill-me` and `{changelog-dir}` matter
- `{docs-dir}/lessons/install-path-inference.md` — why gitignoring `docs/` swallowed the shipped examples
- `{docs-dir}/changelog/20260723-script-driven-orchestrator.md` — what take 1 shipped
- `{docs-dir}/todo.md` — the diagram regeneration this document schedules in D14
