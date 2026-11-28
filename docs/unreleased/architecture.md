# Architecture — repository layout and module map

> **Unreleased.** The Node-driver pipeline lives on the `forge-v2/*` branches and is not in a
> release. What you install today is the prose pipeline — see the [README](../../README.md).

Companion to the [README](../../README.md). Moved out of it so the README stays about using
forge; this file is about where its parts live and which part owns what.

## The three layers

| Layer | Files | Owns | Never does |
|-------|-------|------|------------|
| **Driver** | `scripts/forge-driver.mjs`, `scripts/forge/` | mode detection, stage machine, routing, prompt rendering, artifact validation, rework budgets, gates, run state, the event trail | any creative work |
| **Host** | `commands/forge.md`, `scripts/prompts/executors/*.md` | run the driver, execute the one action it returned, show the gate, relay the answer | choose a stage, author a prompt, read a handoff, count a loop |
| **Agents** | `agents/*.md`, `scripts/prompts/*.md` | the work of one stage, and a graded handoff log | decide what runs next |

Routing is a code lookup. That is the whole design bet: an LLM misreading a stage transition or
miscounting a loop becomes impossible, at the cost of requiring Node.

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
  nightly/          unattended runner, its settings, the guard install and the morning report
hooks/
  tool_guard.py     PreToolUse guard for unattended runs
skills/
  interview-me/     Skill used for interviewing
  design-doc/       optional Stage 0 — interviews, writes a decision document, stops
  explore-space/    ToT-lite — widens a vague idea into a scored top-3 shortlist
  curate-learnings/ prunes, merges and promotes lessons/memories from measured usage
    references/     verdict policy and usage-ledger format
    scripts/        transcript scanner (read-only, stdlib only)
assets/
  pipeline.py       generator for the two diagrams — regenerate, never hand-edit the SVG
  pipeline-light.svg
  pipeline-dark.svg animated pipeline diagram, switched on prefers-color-scheme
examples/
  workflow/         one complete run, redacted, kept as the worked example
tests/
  scripts/          driver tests, incl. the fake-host harness and golden transcripts

bootstrap.md        placeholder guide and install layout for setting up a new project
```

## Data flow of one action

```
host                     driver                     run dir
 │  next --run dir ─────►  read .forge-state.json
 │                         read the handoff log
 │                         validators → route → ledger
 │  ◄── one JSON action ──  log the decision
 │  invoke_agent            ──────────────────────► agents write handoff here
 │  ask_user                ──────────────────────► present_first.path is the one file to read
 │  answer on stdin ─────►  interpret → next state (atomic write)
```

`events.jsonl` gets one line per decision, `state.mjs` refuses a state file from another driver
version rather than guessing, and a run whose trail cannot be written still runs.

## Where to look for a decision

Only shipped documents are linked here. The phase plans, the per-change entries and the lessons are
the development record: useful in a working copy, not versioned (see `.gitignore`), so they are named
rather than linked.

- Why routing left the LLM — `docs/changelog/20260723-script-driven-orchestrator.md` (development record)
- Driver v2 phases, design and test plan — `docs/todo/` (development record)
- Field-by-field contents of a run directory — [`workflow-template.md`](../workflow-template.md)
- Corrected behaviour rules learned from runs — `docs/lessons/lessons.md` (development record)
