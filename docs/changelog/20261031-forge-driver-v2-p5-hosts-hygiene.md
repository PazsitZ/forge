# Forge v2 Phase 5 — A second host, and documents that survive contact with it

## Context

Phases 0–4 rebuilt the machine and left it described in documents written for the machine that
came before. `commands/forge.md` still carried host mechanics, README still said there was a
subagent doing the routing, `docs/pi-agentic-pipeline-guide.md` stated — in present tense — that the
driver had *not* been ported to pi. Meanwhile the repository ignored `/docs`, so a document could
disappear without ever existing in a git object, and the two committed pipeline diagrams had no
generator under version control.

P5's claim is host neutrality, and a claim like that is worth nothing until a run happens on a host
that is not the one it was written for. So this phase is deliberately empirical: port to pi, run a
real feature end to end with nobody at the wheel, keep the artifacts, and let the run decide what the
documents have to say.

That run found two machine defects and one spec defect, all three of them invisible to 155 harness
tests, because a harness fixture is written by the same mind that writes the code. Fixing them is
part of this phase; the run is the proof of both the pipeline and the review process.

---

## What changes

### `scripts/prompts/executors/claude.md`, `scripts/prompts/executors/pi.md` *(new)*

Host mechanics now live per host instead of inside `commands/forge.md`. Each template states the
verbs, the action shapes, the dispatch call the host actually has (`Task(...)` vs the pi
`subagent` tool with `agentScope: "both"`), how a skill is reached (Skill tool vs reading
`skills/<name>/SKILL.md`), and how an answer goes back. What they share is the protocol, and
`p5_executor_parity` enforces the shared part by reading both files against `contract.mjs`: every
callable verb, every action value, and four pinned mechanics.

`AC-P5-1` exists because the divergence it prevents already happened twice during the rewrite — the
Claude side gaining a field the other host never heard of.

### Answer transport: quoted heredoc is primary

`<<'FORGE_ANSWER' … FORGE_ANSWER` on stdin, `printf '%s'` as the short-answer fallback,
`--user-response` last. A quoted delimiter is the only form in the set that carries `$`, backticks,
`$(…)`, `%` and newlines unchanged, and corrections are exactly the kind of text that contains them.
Both templates say so in the same words, and README shows the shape.

### `commands/forge.md` *(rewritten)*

A thin loader: read the executor template for your host, then stay out of the run. The old copy of
the host mechanics is gone rather than kept "for convenience". Hosts with no template — Copilot, or
anything that can shell out and name a subagent — get an appendix checklist with **one row per
`doctor` check**, so readiness is verified by reading a table and running one command instead of
guessing nine things.

### `scripts/forge/contract.mjs` + `scripts/forge-driver.mjs`

`CALLABLE_VERBS` is the single source for what the CLI accepts; the entry point builds its usage and
its unknown-verb error from it, and the templates are tested against it. A doc can no longer advertise
a fifth verb.

`REVIEW` gains `STATUS`, `ISSUES` and `NOTES` — the structure the reviewer already declared and the
validator had never been told about.

### `agents/*.md` — word sweep and one real contract fix

`dispatcher` → `driver` in `coder.md`, `planner.md`, `qa-reviewer.md`, `test-writer.md`; the
idea-first template now points at the skill in host-neutral terms instead of naming a Claude tool.

The real fix is less cosmetic. `agents/planner.md`'s handoff example omitted `ts` and `agent`, both
of which `COMMON_HANDOFF_REQUIRED` demands, so the first live pi run had its planner handoff
**rejected by the driver for following its own spec**. The example now carries both keys, the phase-0
parity test compares the payload keys in each agent spec against the contract, and `handoff.mjs`
understands a spec value written `… | null` as nullable instead of required-with-a-literal.

### `scripts/forge/validators.mjs` — a review finding is what the reviewer declared (defect D2)

`validateReview` treated *any* bullet containing a `file:line` reference as an open finding. The
reviewer's `**notes for test-writer**` block is full of those, in reviews whose `overall` is `clean`.
On the live run, a clean review produced "3 finding(s) open", the auto policy sent the work back to
the coder, and the coder — forbidden from editing `tests/` — correctly answered `files_touched: []`,
which the coder validator then reported as an empty change. Three honest components, one wrong
premise.

Findings now come from `declaredIssues()`: per-file sections, their `status:`, and bullets inside
`**issues**` blocks. The loose line-reference scan survives only as a fallback when `overall` says
`issues-found` but no bullet was declared, because under-reporting a reviewer's findings is the
dangerous direction. A file that says `status: issues` with no `**issues**` bullet is now itself a
problem. `stripMd` also stopped mangling identifiers containing underscores (`most_common_word`),
which had been corrupting the text several validators read.

### `scripts/forge/policy-auto.mjs` + `machine.mjs` — an abstention is not an invented answer (defect D1)

Under `--policy auto`, a gate with no rule aborts. That was implemented by returning `OPTION.ABORT`
and letting the option-membership check fall through, so the run got *two* contradictory statements
in one reason: the policy answered `coder_unsure` "with `Abort`, which is not one of its options",
and the policy "has no rule for gate `coder_unsure`". A resolution now carries an explicit `abort`
flag, `policyAnswer` branches on it before checking membership, and the reason is one coherent
sentence that names the stage, the artifact, the defects, the gate's real options, and the fact that
the run directory is intact.

The distinction matters beyond wording: "the machine did not know" and "the machine answered wrongly"
need different responses from whoever reads the log.

### `.gitignore`, `assets/pipeline.py`, `docs/pi-agentic-pipeline-guide.md`, `examples/`

`.gitignore` shrinks to `.claude`, `__pycache__/`, `/docs/workflow/`, `/docs/nightly/`: run
artifacts and nightly logs are machine output, everything else under `docs/` is versioned. The
generator behind the README diagram is now tracked, and both SVGs regenerate byte-identically from
it.

The pi guide is tracked and rewritten. Its central claim was false against this branch; what it
keeps is the pi-specific knowledge that is genuinely hard to rediscover — the subagent extension and
its safety review, trust, `agentScope: "both"`, concrete `provider/model` ids, `subagent` needing to
be in the dispatcher's `tools`, and what a real run taught about nested dispatch on a small model.

`examples/workflow/run-20261031-125958/` is one complete run on pi, from design document to `done`,
under `--policy auto`: plan, five stage handoffs, review findings, docs audit, `events.jsonl`, state
at `version: 2`, a `host-transcript.jsonl`, and a README that states what the run proves and what it
does not. Absolute paths and the provider/model names are redacted; nothing else was edited.

### Docs

README gains a pi install section, the four verbs, the stdin answer shape, the corrected repository
layout, and links to the guide, the run-directory template and the example. `bootstrap.md`'s install
layout finally lists `agents/`, `commands/` and `skills/` with a copy step — before this phase the
document copied the driver and the guard but never the agents. Prose that used braces as braces
(`{name}`, `{placeholder}`, `{slug}`) is rewritten, because `p5_docs_commands_exist` treats a brace in
those files as a claim that something fills it.

### Tests

`tests/scripts/acceptance/phase-5.test.mjs` *(new)* lands all nine criteria. `phase-4` gains
`p4_clean_review_notes_are_not_findings`, whose fixture is the real review from the live run, and the
`p4_auto_no_guessing` assertions now demand one coherent statement listing the gate's real options.
`phase-0` permits exactly the approved P5 word sweep when diffing agent specs against master, and
checks handoff payload keys against each spec. `fake-host` gains a `cwd` override so a scenario can
run inside this repository, which is how AC-P5-6 gets tested rather than asserted.

Goldens were re-recorded once, for the `interview-me` wording in the idea-first template.

---

## Known defect left open — D3

A review whose findings name only **test** files routes to the coder, which is forbidden from
touching `tests/`. The coder's only honest answers are an escalation it does not owe or an empty
`files_touched`, and both look like a stalled run. The live run surfaced this; P5 changed what a
finding *is* (D2) but not who receives one. A fix needs routing on the file class named in the
findings — likely a test-writer send-back path — and a decision about whether the coder should be
allowed to add a test when the plan says so. Deliberately not squeezed into a hygiene phase.

## Deviations

- **AC-P5-5 asks for a diagram generated "reading `contract.mjs`".** `assets/pipeline.py` hardcodes
  its node table; the test asserts the committed SVGs regenerate byte-identically *and* that their
  labels match `STAGES`, contain no dispatcher node, and end at `done`. Same guarantee, no
  Python-parses-JavaScript machinery.
- **AC-P5-9 says `doctor --json`.** There is no `--json` flag — JSON is the only thing the driver
  prints — so the test runs `doctor` and compares its reported checks with `DOCTOR_CHECKS` and with
  the rows of the host checklist. `p5_docs_commands_exist` is what keeps any document from
  advertising a flag that does not exist.
- **AC-P5-4's exemption list is wider than `docs/changelog/`.** Root `CHANGELOG.md`, `docs/todo/`,
  `docs/lessons/` and committed run directories are append-only history; rewriting a record of a
  decision to satisfy a word list replaces a stale word with a lie. Four test files are exempt
  because their job is to name the dead things so they stay dead, and one skill reference cites the
  `grill-me` rename as evidence for content-hashed identity — narration, not a reference anything
  routes through. The test also asserts that history *still* names the old orchestrator, so the
  exemption cannot quietly become an excuse.
- **The example ran in a scratch repository**, not in this one, by explicit decision: a real feature
  in forge's own tree would have mixed the phase's edits with the pipeline's output.
- **Nested pi needed an explicit provider and model** in this environment (`pi -p --no-session
  --provider … --model …`); the default invocation reached a provider with no credentials. Recorded in
  the guide rather than papered over.
- **Not run via `/forge`.** P5 edits the agent specs and the validators that the run depends on, and
  the live run was started before those fixes existed — which is precisely why it found them.

---

## Verification (2026-10-31)

| check | result |
|---|---|
| `node --test tests/scripts/acceptance/phase-5.test.mjs` | 9 / 9 pass — AC-P5-1..9 |
| `node --test tests/scripts/*.test.mjs tests/scripts/acceptance/*.test.mjs` | 156 tests — 156 pass, 0 fail, 0 skipped |
| `tests/scripts/forge-driver.test.mjs` (legacy) | 75 / 75 |
| `tests/scripts/contract.test.mjs` | 8 / 8 |
| phase 0 / 1 / 2 / 3 / 4 acceptance | 8 / 14 / 18 / 11 / 13, all pass |
| goldens | re-recorded once for the idea-first wording; `ideal.jsonl` diff inspected line by line |
| `node scripts/forge-driver.mjs doctor` | `{"status":"ok", …}`, exit 0 |
| `python3 assets/pipeline.py` | both SVGs regenerate byte-identical, no `dispatcher`, all five stages present |
| **live pi run** `examples/workflow/run-20261031-125958` | 7 driver calls, 3 auto gate decisions on the trail, ends `done`; toy suite 4 → 12 tests, all passing |
| AC-P5-6 in-repo run | `git status --porcelain docs/` empty during and after; lesson index complete |
