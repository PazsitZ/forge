# Forge 

**Structured, multi-agent development pipeline**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

---

A drop-in set of Claude Code / CoPilot agent definitions and a slash command that turn a task description
into reviewed, tested code — with human approval gates at each major stage.
Language and framework agnostic. Configurable for any project via five placeholders.
(Applicable for any other agentic tool with the correct placing of agents skill and command.)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/pipeline-dark.svg">
    <img src="assets/pipeline-light.svg" width="100%"
         alt="Forge pipeline: an optional design-doc feeds /forge, then planner, an approval gate, coder, qa-reviewer, a second approval gate, test-writer and docs-writer, ending at done. Each stage lights up in turn and darkens once it has passed.">
  </picture>
</p>

<details>
<summary>Text version</summary>

```
  [design-doc]  ←── optional, interview-driven
       │
       ▼
idea, or design/plan doc in {docs-dir}/todo/
       │
   [planner]  ←── interview-me Skill
       │
  approval gate ──► you
       │
    [coder]
       │
  [qa-reviewer]
       │
  approval gate ──► you
       │
  [test-writer]
       │
  [docs writer]
       │
     done
```

</details>

Escalation paths run in both directions — the coder can send ambiguous requirements back to
the planner; the qa-reviewer can send bugs back to the coder; the test-writer can surface
source bugs before they reach you; the docs-writer asks rather than guessing at a living
document it is not sure about.

---

## Requirements

- [Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code) / CoPilot / [pi](https://pi.dev)
  (any recent version). The routing lives in a Node driver, so a host only needs a shell and a way
  to dispatch a subagent — see [`docs/pi-agentic-pipeline-guide.md`](docs/pi-agentic-pipeline-guide.md).
- A project with a `CLAUDE.md` at its root
- Node.js — required. The orchestration driver (`scripts/forge-driver.mjs`) runs the pipeline;
  forge does not fall back to LLM-driven routing.

---

## Installation

### Claude
1. Copy the `agents/`, `commands/`, `scripts/`, and `bootstrap.md` into your project's
   `.claude/` directory:

   ```
   .claude/
     agents/
       coder.md
       docs-writer.md
       planner.md
       qa-reviewer.md
       researcher.md
       test-writer.md
     commands/
      forge.md
     scripts/
       forge-driver.mjs
       prompts/
         planner-idea-first.md
         planner-doc-first.md
         planner-escalation.md
         planner-revise.md
         coder-implement.md
         coder-clarify.md
         coder-fix-review.md
         coder-fix-user.md
         coder-fix-testbug.md
         qa-reviewer.md
         test-writer.md
         docs-writer.md
     skills/
      interview-me/
       SKILL.md
      design-doc/
       SKILL.md
      explore-space/
       SKILL.md
      curate-learnings/
       SKILL.md
       references/
       scripts/
     bootstrap.md          ← fill this in first
   ```

### CoPilot
1. Copy the `agents/`, copy `commands/forge.md` -> `agents/`, copy `skills/interview-me` -> `skills/`, copy `prompts/`, copy `scripts/` -> `.github/scripts/`, and `bootstrap.md` into your project's `.github/` directory:

   ```
   .github/
     agents/
       coder.md
       docs-writer.md
       forge.md
	     planner.md
       qa-reviewer.md
       researcher.md
       test-writer.md
     prompts/
       forge.prompt.md
	 skills/
	   interview-me/
	     SKILL.md
     design-doc/
       SKILL.md
     explore-space/
       SKILL.md
     scripts/
       forge-driver.mjs
       prompts/
         ... (same set as the Claude tree above)
     bootstrap.md          ← fill this in first
   ```

   `skills/curate-learnings` is Claude-only: it measures usage from Claude Code session
   transcripts (`~/.claude/projects/<slug>/*.jsonl`). Under CoPilot it finds no transcripts,
   reports "no evidence available", and proposes no evictions.

2. Open `bootstrap.md` with your LLM and fill in the five project-level placeholders.
   The guide walks through each one and tells you what to remove if a concept doesn't apply.
   
+ align models to use in agents frontmatter to fit your provider options. Follow the grades of models:
	planner	-> deep thinking model
	coder, qa-reviewer, test-writer, docs-writer	-> smart model
	researcher -> fast/cheap model

3. Run `/forge` inside your coding agent.

### pi
Pi is the host the host-neutrality claim was tested on, and the one with a committed example run.
Four steps:

1. Install pi's example **subagent extension** once, globally — and read its two files first, they
   spawn subprocesses.
2. Copy the pipeline per [`bootstrap.md`](bootstrap.md)'s install layout, with the host-side files
   in `.pi/`: stage definitions in `.pi/agents/`, `/forge` as a prompt template. The project must
   be trusted (`~/.pi/agent/trust.json`) or `.pi/` never loads.
3. Set each agent's `model:` to a concrete `provider/model` your pi can reach — pi resolves no
   aliases — and keep `subagent` in the `tools` of any agent that dispatches the researcher.
4. `node scripts/forge-driver.mjs doctor` must answer `status: ok` before the first run.

The host contract the loader hands out is
[`scripts/prompts/executors/pi.md`](scripts/prompts/executors/pi.md);
[`docs/pi-agentic-pipeline-guide.md`](docs/pi-agentic-pipeline-guide.md) maps every forge concept
onto a pi equivalent and records what a real run taught us.

---

## Usage

```
/design-doc "rework how jobs report progress"      ← optional, writes a design doc
explore options for offline mode                   ← explore-space: scored top-3 for a vague idea
/forge "add email notifications when a job finishes"
/forge {docs-dir}/todo/my-feature.md
/forge {workflow-dir}/run-20260516-125849
```

`/design-doc` is the optional pre-design step described below — it settles the design and stops.

The first `/forge` form interviews you to clarify scope, then plans and builds.
The second form reads an existing plan document and picks up from there.
The third form resumes an aborted run — the pipeline re-enters at the most advanced completed stage.

Under `/forge` there are four commands, and the host's whole job is executing the action one
returns:

```
node scripts/forge-driver.mjs start  --args "<task | plan doc | run dir>"
node scripts/forge-driver.mjs next   --run <run-dir>   # after an agent returns, or to answer a gate
node scripts/forge-driver.mjs status --run <run-dir>   # read-only: where it got to, and what's next
node scripts/forge-driver.mjs doctor                   # install health; exit 1 when it is not
```

An answer goes back on stdin behind a quoted delimiter, so a correction carrying `$`, backticks or
newlines arrives unchanged:

```bash
node scripts/forge-driver.mjs next --run {workflow-dir}/run-20260516-125849 <<'FORGE_ANSWER'
fix: the retry must not swallow KeyboardInterrupt
FORGE_ANSWER
```

---

## Pre-design Phase

`design-doc` is an optional Stage 0. Invoke it as `/design-doc "…"`, or by asking for a design,
planning, analysis, or architecture-decision document. It interviews you the same way the
planner does, then writes the document and stops — it never implements.

**What it produces.** A decision document at `{docs-dir}/todo/<slug>-design.md` (or
`<slug>-analysis.md` when it diagnoses an existing system rather than proposing a change), with
four sections that are always present — Context, Decisions, Affected files, Open questions —
plus optional sections such as Risks, Failure modes, or an Evaluation plan, added only when the
topic warrants them. Frontmatter carries `status: design | needs-decision | accepted`. See
[`skills/design-doc/SKILL.md`](skills/design-doc/SKILL.md) for the full contract.

**What it deliberately does not produce.** No Reachability table, no ordered implementation
steps, no line-level scope. The design doc owns *what and why*; the planner owns *where and
how*. That split is the point of the two-step flow — you settle the design at a high level
first, and the planner's job narrows to breaking those decisions down into a spec the coder can
execute without re-deciding anything.

**Chaining.** The document is directly ingestible by forge's doc-first mode:

```
/design-doc "rework how jobs report progress"
/forge {docs-dir}/todo/job-progress-design.md
```

The planner reads the document, settles any `[BLOCKING]` item with you before researching,
re-verifies every path it names, and treats decisions already recorded there as binding. It
records the path as `source_doc`, and the docs-writer closes the document out at the end of the
run — see [Design-doc closure](#design-doc-closure).

**When it is worth it.** Reach for the two-step flow when the scope is broad or contested, when
several approaches have real trade-offs, or when the decision should outlive the run that
implements it. For a well-understood change, `/forge "…"` interviews you directly and skips
the extra artifact.

---

## Pipeline stages

| Stage | Agent | What it does |
|-------|-------|-------------|
| 1 | **planner** | Interviews you, explores the codebase, writes `plan.md` |
| ✋ | *approval gate* | You review the plan before any code is written |
| 2 | **coder** | Implements the plan; never writes test files |
| 3 | **qa-reviewer** | Reviews touched files; writes `review-findings.md` for test-writer |
| ✋ | *approval gate* | You review findings before tests are written |
| 4 | **test-writer** | Writes and runs tests; escalates source bugs to coder |
| 5 | **docs-writer** | Writes a changelog entry in `{docs-dir}/changes`, syncs living docs in `{living-docs-dir}`, closes out the source design doc |

Routing between stages — including escalation, the rework budgets and the approval gates — is
decided entirely by `scripts/forge-driver.mjs`, not by an LLM. There is no orchestrator agent:
the host instruction is a thin loader that relays the driver's `invoke_agent` / `ask_user` /
`wait` / `done` / `abort` actions and nothing else.

**Researcher** is a read-only sub-agent dispatched on demand by the planner, coder, and
docs-writer to answer specific codebase questions without polluting their context.

### Living documentation sync

The docs-writer does not stop at the changelog. It builds a keyword set from the plan and the
coder's handoff log, dispatches researchers over `{living-docs-dir}` to find documents the
change affects — `*-documentation*` files, `todo/` backlogs, architecture and usage guides —
and grades each candidate before touching it:

| Grade | Action |
|-------|--------|
| `sure` | Related and demonstrably stale — apply a surgical edit |
| `unsure` | Related but the correct wording or scope is a judgment call — leave it, ask you |
| `dont-know` | Cannot tell if it is related — leave it, ask you |

Append-only history is never touched: `{docs-dir}/changes`, `{workflow-dir}` run directories,
dated archive files, and `{docs-dir}/lessons/`. Todo entries are marked done, never deleted.

Every modification is recorded with file paths and pre-edit line ranges in
`{workflow-dir}/run-{ts}/docs-updates.md` — written on every run, including runs that changed
no documentation.

### Design-doc closure

When a run started from a design doc (`/forge {docs-dir}/todo/my-feature.md`), the planner
records that path as `source_doc` and the docs-writer closes it out at the end. It checks the
document's decisions, affected files, `[BLOCKING]` and `[VERIFY]` items, and the test result
against what the run actually delivered:

- **All delivered** → frontmatter gets `status: final` and a `completed:` date. If
  `{docs-dir}/archive` exists, the document moves there; if not, it stays put — the directory
  is never created for you.
- **Partly delivered** → nothing is touched. The outstanding items are listed in
  `docs-updates.md`. A large design doc consumed by several runs stays open on purpose.
- **Ambiguous** → surfaced to you at the docs gate rather than decided.

The document body is never rewritten and no frontmatter key other than `status` and
`completed` is changed — a design doc records what was decided, not what was built.

---

## Routing and certainty grades

The driver reads a `certainty` field from every handoff log's JSON payload:

| Grade | Action |
|-------|--------|
| `sure` | Auto-routes silently — no interruption |
| `unsure` | Pauses and surfaces a question to you |
| `dont-know` | Pauses and tells you what information is missing |

Work that goes back for another round is budgeted **per cause**, not per stage: sending the plan
back for revision, sending code back because the reviewer escalated, and sending it back because
the tests failed are three different budgets of three rounds each. That way a run that needed two
review fixes and one test fix keeps its full revision allowance, instead of being stopped by a
counter that mixed unrelated loops.

When one budget runs out, the driver asks you at a single gate — `Rework limit reached` — naming
the loop, how many rounds it spent, and what each option does:

| Option | Effect |
|--------|--------|
| **Retry** | one more round of that loop, and only that one |
| **Proceed anyway** | accept the work as it stands and move to the next stage — the gate says which |
| **Abort** | stop, with the cause in the reason |

Whichever you choose is recorded, so a finished run still shows where the limits were spent.

---

## Watching a run

Every run directory is self-describing, and you never have to read prose to find out where a run
stands:

```
node scripts/forge-driver.mjs status --run {workflow-dir}/run-20260516-125849
```

It answers with the stage, what it is waiting on (`user`, `agent`, or nothing), the open gate and
the file you should read for it, the rework budget spent per cause, the last action, the last
thing that went wrong, the artifacts present, and the exact command that continues the run.
`status` is a read: it changes nothing, so call it as often as you like. It never advances a run —
only answering does.

Two files back that up. `.forge-state.json` is the run's memory and carries the driver version
that wrote it; a state file an older driver wrote is refused rather than guessed at, and the error
tells you how to proceed. `events.jsonl` is the decision trail — one JSON line per decision the
driver made, recording what you were asked, what you answered, how the answer was read, which
template it rendered, and what was rejected. It is append-only, and a run whose trail cannot be
written still runs.

---

## Unattended runs

The pipeline can run with nobody at the keyboard. The routing is identical either way; what changes
is who answers the gate.

```
node scripts/forge-driver.mjs start --args "feature.md" --policy auto
```

`--policy auto` is set once, at `start`, and sticks with the run — resumed and continued, not just
the first turn. The default is `--policy human`, which is the ordinary interactive pipeline.

Auto answers gates from a fixed table and nothing else. A clean plan is approved; a review with
findings goes back to the coder once, and if the reviewer still reports problems the run aborts for
a human rather than looping. A coder that says it does not know, a malformed handoff at its cap, and
a rework budget that has run out are all aborts: the answer would have to be invented, so the driver
refuses instead, naming the gate and the artifact you need. Living-doc updates are skipped and left
listed in the run directory for you to apply later.

Interactive gates show what auto would have chosen, and why, on one line under the question. It is a
courtesy, never a replacement — the gate waits for you, and your answer wins.

`hooks/tool_guard.py` is the companion for unattended runs: a `PreToolUse` hook that blocks force
pushes, `git reset --hard`, recursive deletes, writes outside the project and piping a URL into a
shell, with a reason the model reads and can route around. Install it wherever
`scripts/nightly/nightly-settings.json` says; without it, an overnight run will do whatever it is
asked to.

One honest limit on host neutrality: the **driver and the two executor templates are host-neutral**
(Claude Code and pi, checked by `p5_*`), but the **nightly harness is Claude-only today**.
`scripts/nightly/nightly-forge.sh` names `CLAUDE_BIN` and passes Claude's flags
(`--output-format json`, `--permission-mode dontAsk`), so an overnight batch runs one vendor's CLI.
The check that keeps host flags out of `*.md` and `*.mjs` does not cover `*.sh`. Making the
unattended runner take any host is tracked as the `FORGE_HOST_CMD` port in
`docs/todo/forge-driver-v2-fix-options.md`.

---

## Configuration

Paths live in `scripts/forge.json`, not in the driver:

```json
{
  "docsDir": "docs",
  "workflowDir": "docs/workflow",
  "agentsDir": "agents",
  "commandsDir": "commands",
  "promptsDir": "scripts/prompts",
  "skillsDir": "skills",
  "maxRework": 3
}
```

Resolution order is CLI, then environment (`FORGE_DOCS_DIR`, `FORGE_WORKFLOW_DIR`,
`FORGE_AGENTS_DIR`, `FORGE_COMMANDS_DIR`, `FORGE_PROMPTS_DIR`, `FORGE_SKILLS_DIR`,
`FORGE_MAX_REWORK`), then this file, then the defaults above. `agentsDir`, `commandsDir`,
`promptsDir` and `skillsDir` resolve against the driver's checkout, because they belong to the
install; `docsDir` and `workflowDir` resolve against the project you are running, because they
belong to you — one install serves any number of projects. `maxRework` is the ceiling on any single
rework budget (default 3); a run keeps the value it started with, so editing the file cannot move
the goalposts under a loop that is already running.

A value still holding a brace-wrapped placeholder is a startup error naming the key, not a
directory someone creates by accident.

`doctor` checks the install before you find a problem in the middle of a run:

```
node scripts/forge-driver.mjs doctor
```

It reports — and never repairs — configuration, node version, the modules, the templates (including
a brace-wrapped token no driver fills), the agent definitions, the skills, whether the run directory is
writable, where artifacts land, and the nightly guard. Exit code is 0 when healthy and 1 when it is
not, so a nightly can preflight with it; `start` refuses to create anything while the install is
unwell. `bootstrap.md` ends with this command for exactly that reason.

---

## Placeholders

The agent, command, and driver files use five tokens that must be filled in for your project.
See [`bootstrap.md`](bootstrap.md) for descriptions, guidance, and examples for each.

| Placeholder | What it represents |
|-------------|-------------------|
| `{config-module}` | The file that centralises all env vars and constants |
| `{workflow-dir}` | Root directory for pipeline run artefacts |
| `{docs-dir}` | Root directory for project documentation — changelog, todo, and lessons live in fixed subdirectories under it |
| `{living-docs-dir}` | Documentation root the docs-writer keeps in sync |
| `{driver-script}` | Path to `forge-driver.mjs` in your install layout |

---

## Repository layout

```
agents/
  coder.md          writes code, never test files
  docs-writer.md    writes changelog entry and syncs living docs, never modifies source files
  planner.md        produces plan.md from task or existing doc
  qa-reviewer.md    reviews code, writes review-findings.md
  researcher.md     read-only codebase explorer, discarded context
  test-writer.md    writes and runs tests, escalates source bugs
commands/
  forge.md          /forge slash command — thin executor of the driver's actions
scripts/
  forge-driver.mjs  entry point: parses the verb, emits the action, sets the exit code
  forge.json        paths and the rework ceiling; env and CLI flags override it
  forge/
    contract.mjs    every name, value and gate definition the other modules share
    machine.mjs     the stage machine: routing, gates, rework budgets
    run.mjs         the verbs: start, next, status, doctor
    policy-human.mjs    asks the person — and nothing else
    policy-auto.mjs     the unattended gate table, and the caps that stop it looping
    config.mjs      where things live: CLI, environment, forge.json, defaults
    doctor.mjs      install health, reported and never repaired
    ledger.mjs      rework budget per cause
    log.mjs         stdout, and the append-only events.jsonl
    validators.mjs  artifact contracts, checked before routing
    gates.mjs       what a gate asks, built once for the live and the resumed view
    state.mjs       run state: atomic writes, version refusal
    handoff.mjs     reads and validates a handoff log
    interpret.mjs   matches a free-text answer to a gate option
    render.mjs      fills in a prompt template
    paths.mjs util.mjs  small shared helpers
  prompts/          per-stage task-prompt templates the driver renders
    executors/      one host contract per host: claude.md, pi.md
  nightly/          unattended runner, its settings, and the morning report
hooks/
  tool_guard.py     PreToolUse guard for unattended runs
skills/  
  interview-me/
    SKILL.md        Skill used for interviewing
  design-doc/
    SKILL.md        optional Stage 0 — interviews, writes a decision document, stops
  explore-space/
    SKILL.md        ToT-lite — widens a vague idea into a scored top-3 shortlist
  curate-learnings/
    SKILL.md        prunes, merges and promotes lessons/memories from measured usage
    references/     verdict policy and usage-ledger format
    scripts/        transcript scanner (read-only, stdlib only)
assets/
  pipeline.py       generator for the two diagrams — regenerate, never hand-edit the SVG
  pipeline-light.svg
  pipeline-dark.svg animated pipeline diagram, switched on prefers-color-scheme
examples/
  workflow/         one complete run, redacted, kept as the worked example

bootstrap.md        placeholder guide for setting up a new project
```

---

## Docs
> Evolution of the pipeline and explanation of decision summarized here: [Building an Agentic Dev Pipeline — From Ad-Hoc Prompting to a Repeatable Protocol](https://dev.pazsitz.hu/building-an-agentic-dev-pipeline-from-ad-hoc-prompting-to-a-repeatable-protocol/)

- [`docs/pi-agentic-pipeline-guide.md`](docs/pi-agentic-pipeline-guide.md) — running the pipeline on pi.
- [`docs/workflow-template.md`](docs/workflow-template.md) — what a run directory contains, field by field.
- [`examples/workflow/run-20261031-125958/`](examples/workflow/run-20261031-125958/) — one unattended
  run on pi from design doc to `done`: plan, every handoff, the event trail, the host transcript.

---

## License

The rest of this repository is MIT — see [LICENSE](LICENSE).
