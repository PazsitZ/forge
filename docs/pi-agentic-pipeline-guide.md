# Running the forge pipeline on pi

How to run this pipeline inside the [pi coding agent](https://pi.dev). Pi is the host the
machine was proven on: one complete unattended run, from a design document to `done`, is
committed at `examples/workflow/run-20261031-125958/`.

The pipeline is a Node driver plus markdown. The driver — `scripts/forge-driver.mjs` — owns
routing, gates, budgets and recovery. A host does three things: run the driver, execute the one
action it returns, and report the result. On pi that means shell access plus the subagent
extension, and nothing else.

| | |
|---|---|
| **Status** | live. `scripts/prompts/executors/pi.md` is the host contract; the example run above was made with it |
| **What pi provides** | a shell (`bash`), a `subagent` tool from an example extension, prompt templates for `/forge` |
| **What pi does not provide** | a routing role. Pi never decides which stage runs next |

## Concept mapping

| Forge | Pi equivalent |
|---|---|
| `scripts/forge-driver.mjs` | run with `bash`: `node <driver> start \| next \| status \| doctor` |
| `scripts/prompts/executors/pi.md` | the host contract, read once per run |
| `commands/forge.md` | a thin loader whose whole job is to hand you that contract |
| `agents/*.md` | `.pi/agents/*.md`, dispatched by the example **subagent extension** — one isolated `pi -p` subprocess per call |
| `skills/` (`interview-me`, `design-doc`) | no skill tool: `read` `skills/<name>/SKILL.md` and follow it |
| `Task` tool | `subagent` (single, parallel, chain) |
| `Read` / `Write` / `Edit` / `Bash` / `Glob` | `read` / `write` / `edit` / `bash` / `find` |
| `model: opus` in frontmatter | pi needs concrete `provider/model` ids, e.g. `llama-swap/planner`; omit `model` to inherit the session's |

Pi ships **without** a built-in subagent tool on purpose — its docs say to install that workflow
as an extension. The example extension supports exactly the dispatch shapes the pipeline needs:
one agent (`{ agent, task }`), parallel fan-out (`{ tasks: [...] }`, used by the planner and the
docs-writer for `researcher` dispatch), and sequential chains with a `{previous}` placeholder.

## Setup

### 1. Install the subagent extension, once, globally

```bash
mkdir -p ~/.pi/agent/extensions/subagent
cp <pi-install>/examples/extensions/subagent/index.ts \
   <pi-install>/examples/extensions/subagent/agents.ts \
   ~/.pi/agent/extensions/subagent/
```

Re-derive `<pi-install>` from the installed package on upgrade. Read both files before you install
them: they spawn subprocesses. Reviewed verdict for the version this guide was written against:
`agents.ts` only reads `.md` files from the agent directories; `index.ts` spawns an isolated
`pi -p --no-session` child with the agent's system prompt in a `0600` temp file removed in
`finally`, streams stdout, kills the child on abort, and asks before running repo-controlled
agents in an untrusted project. No network calls, no `eval`.

### 2. Per-project setup

```bash
mkdir -p .pi/prompts .pi/agents
cp <forge>/agents/*.md .pi/agents/          # then adapt frontmatter, see below
node <forge>/scripts/forge-driver.mjs doctor
```

`doctor` is the readiness check, and it reports nine named checks without repairing anything. If a
host answers `Unknown agent: "researcher"`, the fix is in `.pi/agents/`, not in the driver: the
driver names stages, the host resolves them.

Skills need no copying when the project already has `.agents/skills/` — pi discovers them there and
the spawned children, running in the same cwd, can read them.

The project must be **trusted** (`~/.pi/agent/trust.json`) for `.pi/` resources to load; trusted
projects also skip the project-agent confirmation prompt.

### 3. Dispatch scope

The subagent tool defaults to user-level agents. Pipeline agents are project-level, so every
dispatch sets `agentScope: "both"` and passes `cwd` when the session directory differs — and the
task prompt goes through **verbatim**, because the driver wrote it and an agent that receives a
paraphrase plans against the wrong constraints.

### 4. Model names

Claude Code resolves aliases through project env config; pi wants concrete ids. Map each alias to
a provider you actually run, e.g. `opus` → `llama-swap/planner`, `haiku` → `llama-swap/fast`. If
an alias has no local counterpart, delete the `model` line and the child inherits the dispatching
session's model and thinking level.

The `tools` list is host vocabulary too, and this one fails quietly. A spec written for Claude Code
lists `Read, Write, Edit, Bash, Glob, Grep, Task, Skill`; pi's built-ins are lowercase `read, bash,
edit, write` and its nested-dispatch tool is `subagent`. A child spawned with the capitalized names is
left with none of them, and says so in the transcript rather than in the exit code:
`Tools unavailable: Read, Glob, Grep, Bash are not present in this session… Available agents: none`.
A working pi spec therefore reads `tools: read, bash, subagent`.

A stage whose `tools` list dispatches another (planner, coder and docs-writer all call
`researcher`) must list `subagent` in its own `tools`, because the extension spawns the child with
`--tools <list>` — a list without it cannot fan out.

Prove the mapping in the host log instead of inferring it from a stalled run:
`grep -c "Available agents: none" <host log>` — zero across a run means the names resolved.

## Running a pipeline

Start pi in the project and type `/forge`. The loader reads `scripts/prompts/executors/pi.md`;
from there the run is a loop of driver calls:

```
/forge add rate limiting to the ingest endpoint   # idea-first: the planner interviews you first
/forge docs/todo/my-plan.md                       # doc-first: plan straight from the document
/forge docs/workflow/run-20261031-125958          # resume: the driver rebuilds from the run directory
```

Then, per action the driver returns:

| Action | What the host does |
|---|---|
| `invoke_agent` | dispatch that one agent with `task_prompt` verbatim, then call `next` |
| `ask_user` | print `present_first.path` **in full**, then ask, then send the answer back |
| `wait` | say who is being waited for, and stop calling `next` — do not answer it yourself |
| `done` | print `summary`, stop |
| `abort` | print `reason`, stop |
| `error` | print `error` and `escape` verbatim, stop, do not retry |

Answers go back on stdin behind a quoted delimiter, so nothing in them is interpreted:

```bash
node <forge>/scripts/forge-driver.mjs next --run <run_dir> <<'FORGE_ANSWER'
revise: the cache key must include the tenant id
FORGE_ANSWER
```

To watch a run from another terminal, use `status --run <dir>`: it answers what happened without
writing anything. Everything lands in the run directory — `plan.md`, one handoff per stage,
`review-findings.md`, `docs-updates.md`, `events.jsonl` (every decision the machine made, with the
reason), `.forge-state.json`.

For an unattended run there is `start --policy auto`, which resolves gates from a rule table
instead of asking — that is what nightly uses, and what the committed example ran. Interactive
runs never set it.

## What pi is good at here, and what it is not

The file-based handoff contract suits pi unusually well: the subagent tool returns only the
child's final text, so the parent's window never absorbs a stage's working context. The run
directory is the record; the host is a courier.

Two limits showed up in the real run and are worth planning for:

- **Nested dispatch needs the model to be able to do it.** In the example run the `researcher`
  subagent returned tool-call echoes instead of findings, and the stage noticed, recorded it in
  `docs-updates.md`, and verified by searching the tree directly. That is the designed behaviour —
  but a weak model degrades quietly, so read the logs of a run you did not watch.
- **Gates are the driver's, not the host's.** Pi has no structured question tool. That stops being
  a problem once the driver owns the decision: the question, the options and the artifact to print
  all arrive in the action. A pi host that invents its own `approve`/`reject` prompt is not running
  this pipeline.

## Maintenance: two copies of the agents

A project using both hosts keeps two agent sets — `.claude/agents/*.md` and `.pi/agents/*.md`.
They diverge only in frontmatter (tool and model names) and a few body references. Any contract
change — handoff-payload fields, section names, escalation rules — must be applied to **both**, or
`.pi/agents/` symlinked onto `.claude/agents/` if the frontmatter difference is ever removed.

The cheapest way to stay honest is to regenerate rather than hand-edit: derive the pi copies from
`agents/*.md` with a substitution script, so a drift check has one source of truth. That is how
the example run's toy host was built.

## Verification checklist

- [ ] `pi` starts with the `subagent` tool registered
- [ ] `/forge` appears in prompt-template autocomplete and loads the executor template
- [ ] `node <forge>/scripts/forge-driver.mjs doctor` reports `status: ok`
- [ ] Single dispatch works: run the `researcher` agent on a trivial question and read its answer
- [ ] Nested dispatch works: planner → researcher, which proves `subagent` is in the planner's `tools`
- [ ] `/forge "small task"` reaches the plan approval gate and prints `plan.md` before asking
- [ ] An answer round-trips: send `revise: <something>` and the planner receives your words unchanged
- [ ] `status --run <dir>` describes the run, and `events.jsonl` grows by one line per driver call
- [ ] Resume: `/forge docs/workflow/run-<ts>` re-enters at the right stage without re-running one
