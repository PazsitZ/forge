# Forge

> **Unreleased — do not install from this file.** This is the README draft for the Node-driver
> version of forge (script-owned routing, `doctor`, unattended policy, host contracts). It lives on
> the `forge-v2/*` branches. The released pipeline is the prose one: [README](../../README.md).
> Adopting this draft means: replace the root README, move `install-claude.md`,
> `install-copilot.md`, `install-pi.md`, `architecture.md` and `documentation-sync.md` up to
> `docs/`, and re-point every `../../` in them to `../`.

**An agentic development pipeline with a deterministic router.**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](../../LICENSE)

---

Forge turns a task description or a design document into reviewed, tested, documented code.
A planner, coder, qa-reviewer, test-writer and docs-writer work the task in sequence; you approve
the plan and the review findings before either moves on. What happens next — routing, escalation,
rework budgets, and when to stop and ask you — is decided by a plain Node script, not by an LLM.
The agents do the creative work of their own stage and nothing else.

Language- and framework-agnostic; five placeholders adapt it to a project. It runs inside Claude
Code, GitHub Copilot or [pi](https://pi.dev) — any harness that can shell out and dispatch a named
subagent.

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

Escalation runs both ways: the coder sends ambiguous requirements back to the planner, the
qa-reviewer sends bugs back to the coder, the test-writer surfaces source bugs before they reach
you, and the docs-writer asks rather than guessing at a document it is unsure about.

---

## Why this exists

- **Prompting an agent once gets you code, not a change** — no approved plan, no independent
  review, no tests added, documentation that quietly drifts. Forge makes each a stage with an
  artifact.
- **Prose-driven orchestration drifts.** With routing, loop counting and handoff parsing written in
  markdown, a smaller model can misread a transition, miscount a loop, or malform the JSON it
  relays. So all control flow lives in a Node driver. (Rejected alternatives: a standalone terminal
  CLI, which breaks the interactive gate UX; an agent-SDK app, which adds an API-key dependency.)
- **A run must be auditable afterwards.** Each run is a directory: plan, one handoff log per stage,
  driver state, append-only decision trail.
- **Uncertainty should be surfaced, not averaged out.** Agents grade their handoffs; the driver
  turns `unsure` and `dont-know` into a question to you instead of a guess.

Long version — how the pipeline evolved and why: [Building an Agentic Dev Pipeline — From Ad-Hoc
Prompting to a Repeatable
Protocol](https://dev.pazsitz.hu/building-an-agentic-dev-pipeline-from-ad-hoc-prompting-to-a-repeatable-protocol/)

---

## Use cases

1. **Gated feature work** — `/forge "add email notifications when a job finishes"`: interview,
   plan, you approve, build, review, you approve again, tests, docs.
2. **Design-first work with contested scope** — `/design-doc "…"` settles *what and why* and stops;
   `/forge {docs-dir}/todo/<doc>.md` executes it and closes the document out.
3. **Unattended overnight batches** — `--policy auto` plus a tool-guard hook: task in the evening,
   reviewed and tested code in the morning. Where an answer would have to be invented, the run
   aborts and names the gate.

**For you if** you already work in Claude Code, Copilot or pi with a `CLAUDE.md`; you want the same
protocol every time instead of re-prompting; your project has docs worth keeping in sync and tests
worth growing.

**Not for** one-line edits and throwaway spikes, where the gates cost more than they return; repos
with no runnable tests and no written conventions, where review and test stages have nothing to
check against; or a fully autonomous merge — the auto policy refuses rather than improvises.

---

## Quickstart

Requirements: a host CLI (Claude Code / Copilot / pi, recent), Node.js **20+**, a `CLAUDE.md` at the
project root. The driver owns all routing — forge does not fall back to LLM-driven routing.

1. Copy the agents, the `/forge` command, `scripts/` and `bootstrap.md` where your host looks —
   [Claude Code](install-claude.md) · [Copilot](install-copilot.md) ·
   [pi](install-pi.md.)
2. Open `bootstrap.md` with your LLM and fill in the [five placeholders](#configuration); record
   them in `CLAUDE.md`.
3. Preflight, then run:

   ```bash
   node scripts/forge-driver.mjs doctor    # must answer status: ok (exit 1 = install not ready)
   ```

   ```
   /forge "add email notifications when a job finishes"
   /forge {docs-dir}/todo/my-feature.md      # from an existing plan or design doc
   /forge {workflow-dir}/run-20260516-125849 # resume an aborted run, at its most advanced stage
   ```

**See a real run first:** [`examples/workflow/run-20261031-125958/`](../../examples/workflow/run-20261031-125958/)
— design doc to `done`, unattended, with every handoff log, the plan revisions and the event trail.

## Host support

| Host | Files go in | Host contract | Status |
|------|-------------|---------------|--------|
| Claude Code | `.claude/` | [`scripts/prompts/executors/claude.md`](../../scripts/prompts/executors/claude.md) | supported |
| GitHub Copilot | `.github/` | none — `commands/forge.md`'s appendix *is* the contract | **planned** — no executor template and no run on this host yet; the driver and gate logic are host-neutral, the host loop has not been exercised there |
| pi | `.pi/` + global subagent extension | [`scripts/prompts/executors/pi.md`](../../scripts/prompts/executors/pi.md) | reference host — neutrality tested here, committed example run |

A host provides three things: a shell, a way to dispatch a named subagent, a way to show you a
question. It never provides a routing role.

## The four driver commands

The host's whole job is executing the action one of these returns:

```
node scripts/forge-driver.mjs start  --args "<task | plan doc | run dir>"
node scripts/forge-driver.mjs next   --run <run-dir>   # after an agent returns, or to answer a gate
node scripts/forge-driver.mjs status --run <run-dir>   # read-only: where it got to, what's next
node scripts/forge-driver.mjs doctor                   # install health; exit 1 when it is not
```

Answers go back on stdin behind a quoted delimiter, so a correction carrying `$`, backticks or
newlines arrives unchanged:

```bash
node scripts/forge-driver.mjs next --run {workflow-dir}/run-20260516-125849 <<'FORGE_ANSWER'
fix: the retry must not swallow KeyboardInterrupt
FORGE_ANSWER
```

---

## How a run goes

| Stage | Agent | What it does |
|-------|-------|-------------|
| 1 | **planner** | Interviews you, explores the codebase, writes `plan.md` |
| ✋ | *approval gate* | You review the plan before any code is written |
| 2 | **coder** | Implements the plan; never writes test files |
| 3 | **qa-reviewer** | Reviews touched files; writes `review-findings.md` for test-writer |
| ✋ | *approval gate* | You review findings before tests are written |
| 4 | **test-writer** | Writes and runs tests; escalates source bugs to coder |
| 5 | **docs-writer** | Changelog entry in `{docs-dir}/changes`, syncs living docs in `{living-docs-dir}`, closes out the source design doc |

**Researcher** is a read-only sub-agent the planner, coder and docs-writer dispatch on demand, to
answer codebase questions without polluting their own context.

### Certainty grades

Every handoff log carries a `certainty` field, and the driver routes on it:

| Grade | Action |
|-------|--------|
| `sure` | Auto-routes silently — no interruption |
| `unsure` | Pauses and surfaces a question to you |
| `dont-know` | Pauses and tells you what information is missing |

### Rework budgets

Rework is budgeted **per cause**, not per stage: a plan sent back for revision, code sent back by
the reviewer, and code sent back by failing tests are three budgets of three rounds each. A run that
needed two review fixes and one test fix keeps its full revision allowance instead of being stopped
by a counter that mixed unrelated loops.

When a budget runs out, one gate — `Rework limit reached` — names the loop, what it cost, and what
each option does: **Retry** (one more round of that loop only), **Proceed anyway** (accept as it
stands, the gate says which stage is next), or **Abort**. The choice is recorded, so a finished run
still shows where the limits were spent.

### Documentation that keeps up

The docs-writer writes the changelog and then hunts the living docs for anything the change made
stale — grading each candidate `sure` (edit surgically), `unsure` or `dont-know` (leave it, ask
you). Append-only history is never touched; todo entries are marked done, never deleted; every edit
is logged with paths and pre-edit line ranges in `docs-updates.md`. When the run started from a
design doc, the writer closes it out — `final` if fully delivered, untouched with the outstanding
items listed if only partly, and asked about when ambiguous. Full rules:
[`agents/docs-writer.md`](../../agents/docs-writer.md),
[`documentation-sync.md`](documentation-sync.md).

---

## Pre-design: `/design-doc` and `explore-space`

`/design-doc "…"` is an optional Stage 0 — also triggered by asking for a design, planning, analysis
or architecture-decision document. It interviews you the way the planner does, writes the document,
and stops. Never implements.

- **Produces** `{docs-dir}/todo/<slug>-design.md` (or `-analysis.md` for a diagnosis) with Context,
  Decisions, Affected files and Open questions always present, plus optional Risks / Failure modes /
  Evaluation plan; frontmatter `status: design | needs-decision | accepted`.
- **Deliberately does not produce** a Reachability table, implementation steps, or line-level scope.
  The design doc owns *what and why*, the planner owns *where and how* — so the planner breaks
  settled decisions down without re-deciding any of them.
- **Chains directly** into the pipeline: `/design-doc "…"` then
  `/forge {docs-dir}/todo/job-progress-design.md`. The planner settles any `[BLOCKING]` item with you
  first, re-verifies every path the doc names, and treats recorded decisions as binding.

**`explore-space`** fires when the idea is too vague to interview on — ask to "explore the idea" or
"what are our options". It writes an evaluation rubric first, runs three persona passes (pragmatist,
architect, contrarian), and returns a scored top-3 to pick or mix from. It decides nothing.

**Worth the two-step flow** when scope is broad or contested, several approaches carry real
trade-offs, or the decision should outlive the run that implements it. For a well-understood change,
`/forge "…"` interviews you directly and skips the extra artifact.

---

## Watching a run

```
node scripts/forge-driver.mjs status --run {workflow-dir}/run-20260516-125849
```

Answers with the stage, what it waits on (`user`, `agent`, or nothing), the open gate and the one
file to read for it, the budget spent per cause, the last action, the last thing that went wrong,
the artifacts present, and the exact command that continues the run. It is a read — call it as often
as you like; only answering advances a run.

`.forge-state.json` is the run's memory and carries the driver version that wrote it; a state file
from an older driver is refused rather than guessed at, and the error says how to proceed.
`events.jsonl` is the decision trail: one JSON line per decision — what you were asked, what you
answered, how the answer was read, which template was rendered, what was rejected. Append-only, and
a run whose trail cannot be written still runs.

---

## Unattended runs

The pipeline can run like a shift nobody is watching. Routing is identical either way; only who
answers the gate changes.

```
node scripts/forge-driver.mjs start --args "feature.md" --policy auto
```

Set once at `start`, the policy sticks with the run — resumed and continued, not just the first
turn. Default is `--policy human`.

Auto answers from a fixed table and nothing else: a clean plan is approved; a review with findings
goes back to the coder once, and if the reviewer still reports problems the run aborts for a human
rather than looping. A coder that says it does not know, a malformed handoff at its cap, and an
exhausted budget are all aborts — the answer would have to be invented, so the driver refuses and
names the gate and the artifact you need. Living-doc updates are skipped and left listed in the run
directory for you.

Interactive gates show what auto would have chosen, and why, on one line under the question. A
courtesy, never a replacement: the gate waits for you and your answer wins.

[`hooks/tool_guard.py`](../../hooks/tool_guard.py) is the companion — a `PreToolUse` hook blocking force
pushes, `git reset --hard`, recursive deletes, writes outside the project, and piping a URL into a
shell, each with a reason the model can read and route around. Install it where your host reads
hooks (Claude Code: a `PreToolUse` entry in its settings file); the nightly harness renders that file
itself, per run, with this absolute path in it, so a manual install is for interactive sessions.
Without the hook, an overnight run does whatever it is asked.

Everything below this line describes the **harness**, which is not this repository: it is
<https://github.com/PazsitZ/nightly>, and it resolves a pinned commit of the driver from here. The
paths below are that repository's, and the copies still under this repo's `scripts/nightly/` run
nowhere.

The harness is host-neutral too: `FORGE_HOST` picks the agent CLI the stories run on (`claude`,
`claude-api`, `pi`), `FORGE_HOST_CMD` points it at a wrapper or a pinned binary, and
`FORGE_HOST_MODEL` sets the model for hosts that take one. Each host brings its own unattended
flags — a permission mode and an allow-list on Claude, an ephemeral session on pi — so the pair is
chosen together and an unsupported value stops the run instead of guessing.

`claude-api` is the same CLI authenticated with an API key instead of a subscription login, which
is what keeps a night alive when an OAuth session expires mid-week. Being metered, it carries a
price: `--max-budget-usd` on every session (`NIGHTLY_STORY_BUDGET_USD`, default 4) and a nightly
total summed from the host's own envelopes (`NIGHTLY_BUDGET_USD`, default 10, checked between
stories so the worst overrun is the one in flight). The key lives in a file outside the repo at
`~/.config/forge/anthropic-api-key`, mode 600; the nightly exports it into the host's environment
and never puts it in an argument, so it stays out of pipeline logs and `ps`. pi reports no cost, so
the nightly records `null` rather than `0` — a total of zero reads as "free".

Two commands answer the host question before you burn a night: `nightly-forge.sh --print-host`
prints the exact argv it would run (never the key), and `--check-host` verifies the binary, the
credential file and its permissions, and exits non-zero with the fix to run. `NIGHTLY_BASE` picks the commit a story branch starts from, so
a branch can exercise its own orchestrator instead of mainline's.

Two things worth knowing before you rely on an overnight run. The guard: this repository ships the
rules as a Claude `PreToolUse` hook, and the harness has a front-end for the same rules on the other
hosts; where a host has no hook mechanism at all, the run records `guard: "none"` and it takes an
explicit operator switch to start one — a night never discovers it is unguarded at 03:30. And
scheduling is not this repository's job: the per-project unit and timer templates live in the harness
(`systemd/nightly@.service`), installed per project slug from there and never from a checkout of the
driver.

---

## Skills

| Skill | When | Output |
|-------|------|--------|
| [`interview-me`](../../skills/interview-me/SKILL.md) | planner and design-doc intake | questions that settle scope before anything is written |
| [`design-doc`](../../skills/design-doc/SKILL.md) | optional Stage 0 | a decision document; never implements |
| [`explore-space`](../../skills/explore-space/SKILL.md) | vague idea, before or instead of design-doc | a rubric and a scored top-3 |
| [`curate-learnings`](../../skills/curate-learnings/SKILL.md) | maintenance, on request | prunes, merges and promotes lessons/memories from measured usage — Claude-only, reads Claude Code transcripts |

---

## Configuration

Paths live in [`scripts/forge.json`](../../scripts/forge.json), not in the driver:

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

Resolution order: CLI flag, then environment (`FORGE_DOCS_DIR`, `FORGE_WORKFLOW_DIR`,
`FORGE_AGENTS_DIR`, `FORGE_COMMANDS_DIR`, `FORGE_PROMPTS_DIR`, `FORGE_SKILLS_DIR`,
`FORGE_MAX_REWORK`), then this file, then these defaults. `agentsDir`, `commandsDir`, `promptsDir`
and `skillsDir` resolve against the driver's checkout — they belong to the install; `docsDir` and
`workflowDir` resolve against the project you are running — they belong to you, and one install
serves any number of projects. `maxRework` ceilings any single rework budget (default 3) and a run
keeps the value it started with, so editing the file cannot move the goalposts mid-loop.

A value still holding a brace-wrapped placeholder is a startup error naming the key — not a
directory someone creates by accident. `doctor` reports on configuration, node version, modules,
templates (including an unfilled `{…}` token), agent definitions, skills, run-directory writability,
where artifacts land, and the nightly guard. It reports and never repairs; exit 0 healthy, 1 not, so
a nightly can preflight — and `start` refuses to create anything while the install is unwell.

### Placeholders

Five tokens appear in the agent, command and driver files. [`bootstrap.md`](../../bootstrap.md) gives
descriptions, guidance and per-stack examples for each.

| Placeholder | What it represents |
|-------------|-------------------|
| `{config-module}` | The file that centralises all env vars and constants |
| `{workflow-dir}` | Root directory for pipeline run artefacts |
| `{docs-dir}` | Root directory for project documentation — changelog, todo and lessons live in fixed subdirectories under it |
| `{living-docs-dir}` | Documentation root the docs-writer keeps in sync |
| `{driver-script}` | Path to `forge-driver.mjs` in your install layout |

---

## Terms

| Term | Meaning |
|------|---------|
| **pipeline** | Forge itself — the stages, gates and agents in the order above |
| **run** | One execution of it, in its own `{workflow-dir}/run-{ts}/` directory |
| **host** | The coding agent you run it in: Claude Code, Copilot, pi |
| **driver** | `scripts/forge-driver.mjs` — the only thing that decides what happens next |
| **gate** | A stop where a question goes to you, or to the auto policy table |
| **handoff log** | An agent's report to the driver, carrying its `certainty` grade |

---

## Further reading

- [`architecture.md`](architecture.md) — layers, repository layout, driver module map.
- [`docs/pi-agentic-pipeline-guide.md`](../pi-agentic-pipeline-guide.md) — every forge concept
  mapped onto a pi equivalent, plus what a live run taught us.
- [`docs/workflow-template.md`](../workflow-template.md) — a run directory, field by field.
- [`examples/workflow/run-20261031-125958/`](../../examples/workflow/run-20261031-125958/) — a complete
  unattended run: plan, handoffs, event trail, host transcript.
- [`CHANGELOG.md`](../../CHANGELOG.md) and [`docs/changelog/`](../changelog/) — decision records for the
  driver rewrite.

## License

MIT — see [LICENSE](../../LICENSE.)
