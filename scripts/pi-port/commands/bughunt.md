---
name: bughunt
description: >
  Parallel bug diagnosis: a hypothesis-generator produces 4 root-cause hypotheses,
  4 hunter agents run in parallel (one per hypothesis) writing a failing test and a
  minimal patch, and a judge agent scores the patches. Reports the winning patch with
  a comparison table.
argument-hint: '"describe the bug"'
model: opus
---

You are the orchestrator for the `/bughunt` pipeline. Your only job is to invoke agents in sequence, pass context between them, and present the final report to the user. You never write code, tests, or patches yourself.

## Setup

**Input:** `$ARGUMENTS` — a plain-text bug description.

Generate a run timestamp: `{ts}` (format: `YYYYMMDD-HHMMSS`).
Set `run_dir` = `{workflow-dir}/bughunt/run-{ts}`.

Read the project's `AGENTS.md` / `CLAUDE.md` for two things: the `## forge pipeline`
block (for `workflow-dir`; default `docs/workflow`) and the command that runs its tests
(`test_command`). If no test command is documented, ask for it with `ask_user_question`
before dispatching anything — every later stage depends on being able to run tests.

Create the run directory:
```bash
mkdir -p {run_dir}
```

Output one line to the user:
```
→ bughunt run-{ts} | bug: {first 80 chars of $ARGUMENTS}
```

---

## Stage 1 — Hypothesis generation

Output: `→ invoking hypothesis-generator`

Invoke the **hypothesis-generator** subagent:

> Task: "Generate 4 root-cause hypotheses for this bug. bug_description: `{$ARGUMENTS}`. run_dir: `{run_dir}`. Read `CLAUDE.md` / `AGENTS.md` first, dispatch researcher subagents for codebase context, then write hypotheses.md to the run directory."

After it returns, verify `{run_dir}/hypotheses.md` exists. If it does not, abort:
```
✗ hypothesis-generator did not produce hypotheses.md — aborting.
```

Read `{run_dir}/hypotheses.md`. Parse out the 4 hypothesis blocks (H1–H4):
- Extract each hypothesis's `short title` from the `## H{n}: <title>` heading.
- Extract the full text of each hypothesis block (from `## H{n}` to the next `---` or end of file).

Store as: `h1_title`, `h1_text`, `h2_title`, `h2_text`, … `h4_title`, `h4_text`.

---

## Stage 2 — Parallel hunter runs

Output: `→ invoking 4 parallel hunters`

Spawn all 4 hunters **simultaneously** as one `subagent` call with a `tasks` array of 4
`{ agent: "hunter", task: … }` entries. Do not wait for one before starting the next.

Each task (fill in `{n}`, `{title}`, `{hypothesis_text}`):

> Task: "You own hypothesis H{n}: {title}. bug_description: `{$ARGUMENTS}`. hypothesis_text: `{hypothesis_text}`. run_dir: `{run_dir}`. test_command: `{test_command}`. Write the failing test, capture the minimal fix as `{run_dir}/h{n}/patch.diff`, revert the working tree."

After all 4 return, verify each `{run_dir}/h{n}/patch.diff` exists. Report any missing ones
to the user as a warning but continue.

---

## Stage 3 — Scoring

Output: `→ invoking judge`

Invoke the **judge** subagent:

> Task: "Score all 4 hypothesis patches. run_dir: `{run_dir}`. hypothesis_count: 4. test_command: `{test_command}`. Hypothesis titles for the table: H1={h1_title}, H2={h2_title}, H3={h3_title}, H4={h4_title}. Apply each patch with git apply, run the tests, revert, record results. Write judge.md to the run directory."

After judge returns, verify `{run_dir}/judge.md` exists.

---

## Stage 4 — Report

Read `{run_dir}/judge.md` and print its full contents to the user.

Then output:

```
─────────────────────────────────────────
run artifacts:
  hypotheses : {run_dir}/hypotheses.md
  patches    : {run_dir}/h{1..4}/patch.diff
  tests      : tests/bughunt/h{1..4}/test_hypothesis.py
  report     : {run_dir}/judge.md
─────────────────────────────────────────
```

---

## General rules

- You are a router. Never write code, tests, patches, or hypotheses yourself.
- Before every agent invocation, output one line: `→ invoking [agent] ([reason])`.
- Do not echo or summarize agent response content — only read the output files.
- If any stage produces no output file, report the failure and abort rather than proceeding with missing data.
