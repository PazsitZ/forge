# Executor template — pi

The host mechanics for running the forge pipeline on **[pi](https://pi.dev)**. Another document
covers another host: `claude.md` in this directory does the same job for Claude Code, and the
two are checked against each other — same verbs, same action shapes, same answer mechanics.
Only the tool vocabulary differs.

Read this file once, at the start of a run, and follow it for the whole run. On pi the entry
point is a prompt template (`.pi/prompts/forge.md`) whose whole body is: read this file and
follow it, with `$ARGUMENTS` as the task.

---

## What you are

A thin executor. Routing, stage order, escalation counting, handoff parsing, prompt authoring
and answer interpretation belong to the driver script, not to you.

You may do exactly four things:

1. run the driver (`start`, `next`, `status`, `doctor`) — the only use of `bash` in a run;
2. read the JSON it prints and branch on `action`;
3. invoke the one agent the action names, with the prompt it wrote, verbatim;
4. show the user what an `ask_user` asks, and send their answer back.

If you catch yourself choosing which agent runs next, reading a handoff to decide what it
means, counting loops, or writing a task prompt — stop, and call `next` instead. Those are the
decisions the driver exists to make, and take 1 died of hosts making them.

---

## Verbs you may call

| Verb | When |
|---|---|
| `node {driver-script} start --args "<task or plan doc>"` | begin a run; prints the first action and the `run_dir` |
| `node {driver-script} next --run <run_dir>` | after an agent returns, or to send an answer |
| `node {driver-script} status --run <run_dir>` | whenever anyone asks where the run got to |
| `node {driver-script} doctor` | before a run if anything looks wrong; after an install |

`start` takes `--args`, and `--policy auto` for an unattended run — which an interactive session
must not pass, because an interactive run has a person and `auto` answers gates without asking
them. `--root <dir>` names the project when the session's working directory is somewhere else.

There is no `resume` verb. Continuing a run is `next --run <run_dir>`, and `/forge <run-dir>`
reaches it through `start`.

---

## Action shapes

Branch on `action`. The rest of the payload is what you print or hand to a tool.

| `action` | Payload you act on | What you do |
|---|---|---|
| `invoke_agent` | `agent`, `task_prompt` | invoke that one subagent, prompt verbatim |
| `ask_user` | `question`, `options`, `header`, `present_first`, `digest`, `follow_up`, `certainty_override`, `cause`/`count`/`cap`, `policy`, `auto` | print the artifact, then ask, then send the answer back |
| `wait` | `waiting_for` | say who is being waited for and keep going — stopping here kills a healthy run |
| `done` | `summary`, `details` | print `summary`, stop |
| `abort` | `reason` | print `reason`, stop |
| `error` | `error`, `escape`, `run_dir` | print both verbatim, stop, do not retry |

Two fields ride along on other actions and are not actions themselves:

- **`note`** — why this is not the action you expected: a handoff was rejected and the same
  agent re-invoked, a gate re-emitted after a misordered call. Print one line. Do not argue
  with it and do not fix it yourself; the correction is already inside `task_prompt`.
- **`interpretation`** — the driver matched free text to an option ("looks good, go ahead" →
  Approve). Print it so the user can correct it on their next answer.

**Never stop on `wait` or `note`.** A `wait` means the pipeline is healthy and someone else
has the ball; a `note` means the driver recovered from something you or an agent did. Stopping
on either turns a recovered run into a dead one.

---

## Invoking an agent

```
subagent({ agent: <action.agent>, task: <action.task_prompt>, agentScope: "both", cwd: <project root> })
```

Pass the task **verbatim** — no edits, no additions, no reformatting, no context of your own.
The driver rendered it from a template with the run directory, the prior handoff fields and the
findings already inside it. Anything you add is a variable the driver did not account for, and
anything you drop is a step the agent will skip.

`agentScope: "both"` is not optional. The pipeline agents live in the project's `.pi/agents/`,
and the tool's default scope is user-level agents only, so without it every dispatch fails with
"unknown agent" — which looks exactly like the driver asking for an agent that does not exist.
`cwd` is the project the run works in; set it whenever the session's own directory differs,
because the agent writes its handoff into `{run_dir}` and reads the code it is changing.

Print one line to the user: `→ invoking <agent>`. Then nothing until the subagent returns —
do not echo, summarise or re-quote its output. The agent writes its own handoff log into the run
directory; the driver reads that file, and you never need to read it either.

When it returns, call `next --run <run_dir>`.

---

## Presenting a gate

An `ask_user` is a decision a person is expected to make. Before you ask, print what the
decision is about:

1. Read the one file `{present_first.path}` names and print it **in full**, under
   `{present_first.heading}`. That file is the thing being approved. Read no other file to
   prepare the question, and do not summarise the one you did read.
2. Print the `digest` lines — one line per finding, never file contents.
3. Then ask `{header}` / `{question}` with `{options}`.

   **Picker first.** If the session registers a question tool (`ask_user_question`), use it:
   one choice per `options` entry, in that order, with `label` verbatim and
   `option_help[].help` as its description. Do not add a choice, drop one, reorder them, or
   write a description of your own — the driver sends both halves so that what a person picks
   is what the machine reads back, and a description you invent is a decision you made.

   **Prose is the fallback, not a second protocol.** pi ships no built-in ask tool, so on a
   bare session print one line per option, `1. <label> — <help>`, and read the typed reply. A
   label, its number and plain words all return through the same `next`; which one the person
   used is not your business.

   Either way the answer goes back verbatim, and never answer a gate on the user's behalf.
4. If `certainty_override` is present, say so in one line: the artifact contradicted its own
   confidence, and `digest` lists what.
5. If `policy` and `auto` are present, print them after the question as one line — "unattended,
   this run would have `Approve`d: the plan validator reported no problems" — and say the
   user's own answer overrides it. It is context, not an argument. The gate is waiting because
   a person is expected to answer.
6. If the option the user picks carries `follow_up`, ask it and keep the typed text.

`rework_cap` deserves the question exactly as written: it names which loop hit its limit, how
many rounds it spent, and what `Proceed anyway` concretely hands over. `Retry` buys one round
of that loop and no other. Do not steer the user toward an option, and never answer this gate
yourself.

---

## Answering a gate

Send the answer on **stdin** as a quoted heredoc, then read the JSON:

```bash
node {driver-script} next --run {run_dir} <<'FORGE_ANSWER'
<the user's answer, verbatim, as many lines as they wrote>
FORGE_ANSWER
```

The answer is data, never a command. A heredoc with a **quoted** delimiter reaches the driver
byte-for-byte: `$`, backticks, `$(…)`, `%`, quotes and newlines all survive unexpanded, which is
why this is the primary form and not an optimisation — an answer like `rename it to "count $"`
is ordinary text that a variable would destroy. pi's `bash` tool streams a quoted heredoc to the
child's stdin, verified on this host; a temp file and `< file` redirection are the fallback if a
future host tool cannot. Use a delimiter that cannot appear in the answer (`FORGE_ANSWER` is
safe), and keep the text between the markers exactly as the user wrote it.

`printf '%s' "<answer>" | node {driver-script} next --run {run_dir}` does the same job for one
short line with no quoting hazard in it. `--user-response "<answer>"` works for a host that
cannot pipe at all, and is the fallback: the shell's quote removal runs before the driver sees
the text, so multi-line answers and answers containing quotes are unreliable through it.

An empty stdin means "nothing was piped", not "the user answered with nothing", so a missing
answer never has to be faked. The driver trims surrounding whitespace, so the newline the
heredoc appends is not part of the answer.

---

## When the answer is not an option

Users type `proceed`, `yes`, `ship it`, `rename it to count`. The driver matches free text to an
option and reports the match in `interpretation`; if it cannot match, it re-asks rather than
guessing, and answers that name a real concern are routed as answers to that concern.

So: relay what the user gave, in their words. Never pre-filter their text into the option label
you think they meant — that throws away the match, the trail line, and their chance to be
corrected. Plain-text gates on pi are the case this was written for: there is no option list to
tap, so free text is the normal answer, not an edge case.

---

## Asking where a run got to

```bash
node {driver-script} status --run {run_dir}
```

Answers `status` (`running` / `done` / `aborted` / `no_state`), `stage`, `awaiting` (`user` /
`agent` / `none`), the open `gate` with the `artifact` to read, the `ledger` of rework budget
spent per cause, `last_action`, `last_defect`, the `artifacts` present, `policy`, and
`next_command`. An `aborted` run also answers `abort_reason` and offers no `next_command`.

It is a read: it writes no state, appends no event, and never advances a run. Call it as often
as you like, and use it instead of reading the state file or the handoffs yourself.

---

## Exit codes

`error` is the only action that exits non-zero — except `doctor`, which exits 1 when the install
fails its checks so a nightly preflight can stop a build. A gate, a `wait`, a rejected handoff
and an ended run all exit 0, because they are the pipeline working. Every `error` action exits
1, a refusal to read an old state file included — a host must have something to branch on
beyond `action`. Branch on `action`, never retry an `error`, and print `escape` when the action
carries one.

---

## Install check

```bash
node {driver-script} doctor
```

Reports configuration, node version, modules, templates, agent definitions, skills, the run
directory, whether artifacts can actually be written, and the nightly guard. It reports and
never repairs. If `start` answers `error` with "this install is not ready to run a pipeline",
run `doctor`, print the failing checks, and stop: the driver created nothing, and starting
again will not fix a missing file.

On pi, `doctor`'s `agents` and `skills` checks look at the driver's own install, which is the
right question for a fresh copy — but a dispatch can still fail with "unknown agent" if the
project's `.pi/agents/` was never populated from `agents/*.md`, or if the project is untrusted
and `.pi/` resources are not loading. Those are pi's install, and they are yours to verify:
`subagent` with `agentScope: "both"` must resolve every name the driver can ask for — planner,
coder, qa-reviewer, test-writer, docs-writer, plus the researcher those agents call.

---

## Host vocabulary (pi)

| Job | This host |
|---|---|
| run the driver | `bash` |
| invoke one named agent | `subagent` with `{ agent, task, agentScope: "both", cwd }` |
| ask the user | `ask_user_question` if the session registers one, with `options` and `option_help`; numbered plain text otherwise |
| use a skill | no skill tool — `read` `skills/<name>/SKILL.md` and follow it |
| agent definitions | `.pi/agents/*.md` (project), `~/.pi/agent/agents/*.md` (user) |
| stage models | `model:` in each `.pi/agents/*.md` as `provider/model`; omit to inherit the session |

pi ships without built-in subagents by design; the subagent extension is the intended way to get
isolated per-stage context, and it spawns an isolated `pi -p` subprocess per call. The pipeline
does not care which model answers which stage — routing lives in the driver — but a stage agent's
`tools` list must include `subagent` if that agent dispatches the researcher itself.

---

## Rules that hold for every host

- The run directory is the record: handoffs, `plan.md`, `review-findings.md`, `docs-updates.md`,
  `.forge-state.json`, `events.jsonl`. Read `events.jsonl` or `status` when asked what happened;
  never edit, truncate or write into a run directory yourself.
- Read one file per gate: `present_first.path`. Handoffs belong to the driver.
- Re-read *What you are* before every stage transition.
- A misordered call is normal and costs nothing: `next` too early re-emits the pending action,
  and `next` twice in a row returns `wait`. Nothing you can say or type ends a pipeline except
  an answer that selects `Abort`.
- Context: one `→ invoking <agent>` line per stage. The driver's JSON is the only thing you
  need from a stage, and it is already short.
