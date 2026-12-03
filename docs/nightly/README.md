# `docs/nightly/` — the autonomous forge queue

Drop a story file here. At 02:00 a systemd timer runs the nightly harness, which
takes each pending story, builds it on its own feature branch through the full
forge pipeline with no human gates, and leaves one report behind for you to
review in the morning.

That harness is no longer in this repository. It is
[`PazsitZ/nightly`](https://github.com/PazsitZ/nightly), which resolves a pinned
commit of the driver from here and owns the queue loop, the worktrees, the units,
the run records and the report renderer. What still sits under
[`scripts/nightly/`](../../scripts/nightly/) is the superseded original, and
nothing runs it: `nightly-forge.sh`, the two python helpers it calls
(`story.py`, `cost.py`), and `report.py` with the `handoff_json.mjs` adapter it
reads handoffs through. They stay only while two acceptance guards here need
this repo's `report.py`, and the runner plus its helpers leave with that
renderer. The installer and the systemd units are already gone — every consumer
keeps its own copy, and the scheduled path lives in the harness repo's
templated `nightly@.{service,timer}`. Read the commands below as the harness's,
and its own README for how a night actually runs.

## Writing a story

Copy [`_TEMPLATE.md`](_TEMPLATE.md) to `NNN-short-slug.md`. Files starting with
`_` or `.` are skipped.

```bash
cp docs/nightly/_TEMPLATE.md docs/nightly/010-grep-tool-cache.md
```

Three sections carry most of the weight for unattended quality:

| Section | Why it matters |
|---|---|
| **Out of scope** | Bounds the blast radius. The auto policy treats it as forbidden, not deprioritised. |
| **Acceptance criteria** | Becomes the test-writer's target. Falsifiable statements beat "works correctly". |
| **Decisions already made** | Every fork you pre-answer is one the pipeline does not have to guess at. |

A story with those three filled in produces a reviewable branch. One with only a
Goal produces a guess — and that guess will show up in the report's
**Decisions needing your attention** section.

## Front-matter

| Field | Set by | Meaning |
|---|---|---|
| `id` | you | Must match the filename stem. Becomes branch `nightly/<id>`. |
| `title` | you | One-line imperative summary. |
| `priority` | you | `1` runs first; higher runs later. Ties break on filename. |
| `status` | both | `pending` → `running` → `complete` \| `failed` \| `timed-out` \| `parked`. |
| `branch` `run` `verdict` `started` `finished` | runner | Leave blank. Stamped on completion. |

## Lifecycle

```
docs/nightly/010-grep-tool-cache.md     pending
        │
        ├─ success ──→ docs/nightly/done/010-grep-tool-cache.md
        ├─ parked ───→ docs/nightly/parked/010-grep-tool-cache.md
        └─ failure ──→ docs/nightly/failed/010-grep-tool-cache.md
```

`parked` means a person, a turn cap, or an infrastructure fault stopped the story with its worktree intact, so
a resume can continue the same branch; the report marks it ⏸. `budget` (¤) and `host-error` (⚠) are the other two
verdicts a record may carry that are not the story's own failure — read the reason line, not the mark.

The filesystem *is* the queue state — there is no separate ledger to desync. A
crash mid-run leaves the file in place, so the next night simply retries it.

**To retry a failed story:** move it back and reset `status`. Plain `mv` — this
queue is not versioned, so there is nothing for `git mv` to track.

```bash
mv docs/nightly/failed/010-grep-tool-cache.md docs/nightly/
# then set status: pending in the front-matter
```

## Reviewing the morning after

```
docs/nightly/reports/2026-08-07.md                          ← start here
docs/nightly/reports/2026-08-07/010-grep-tool-cache.diff.md  ← full diff, one click away
```

The report opens with an LLM-written executive summary, then a deterministic
table generated from the agents' handoff logs, then **Decisions needing your
attention** — every choice the pipeline made at medium or low confidence, hoisted
out of the individual plans into one flat list. That section is the point of the
whole report: it is where an unattended run tells you what it guessed.

Branches are local and never pushed. Review and merge by hand:

```bash
git log --oneline master..nightly/010-grep-tool-cache
git diff master...nightly/010-grep-tool-cache
git branch -D nightly/010-grep-tool-cache   # if you reject it
```

## Running it by hand

```bash
scripts/nightly/nightly-forge.sh --dry-run                       # no $FORGE_HOST calls
scripts/nightly/nightly-forge.sh --story docs/nightly/010-*.md   # one story
MAX_STORIES=1 scripts/nightly/nightly-forge.sh                   # top of the queue
```

Scheduling is not here either. The harness repo ships a templated
`nightly@.{service,timer}` pair, one instance per project slug, and installing
one schedules real unattended work — a human decision, never a doc step.

## Which agent CLI, and which credential

`FORGE_HOST` picks it — `claude` (subscription login), `claude-api` (API key), `pi` — and each
host brings its own unattended flags, so the value selects a profile rather than a binary name:

```bash
scripts/nightly/nightly-forge.sh --print-host   # exact argv tonight, key never included
scripts/nightly/nightly-forge.sh --check-host   # binary, credential, caps — non-zero if unusable
```

An expired subscription login used to fail every story and waste the night quietly; `--check-host`
fails at 02:00 in one line instead, and `FORGE_HOST=claude-api` keeps running on a key. Being
metered, that host carries price caps: `NIGHTLY_STORY_BUDGET_USD` (default 4) on each agent
session and `NIGHTLY_BUDGET_USD` (default 10) for the night, summed from the host's own cost
envelopes and checked between stories. The key lives at `~/.config/forge/anthropic-api-key`, mode
600, exported into the environment rather than passed as an argument. Setup and limits:
[install-claude.md](../unreleased/install-claude.md).

`NIGHTLY_BASE` chooses the commit a story branch starts from (`master`), so a branch can prove its
own orchestrator before merge.

A base is a staging branch, not a branch you edit. `forge-v2/nightly-pi` is the base for unattended
pi runs of the v2 driver, cut from `forge-v2/p5-hosts-hygiene` at `807c2db` (suite 187/187) on
2026-11-28:

```
p5-hosts-hygiene ---A---B---C          develop here
                  \       \
nightly-pi  ---------M-------          merge dev in when nights should pick the work up
nightly/<story>          \-- s1         cut by the harness; review, then merge or drop
```

```bash
NIGHTLY_BASE=forge-v2/nightly-pi FORGE_HOST=pi scripts/nightly/nightly-forge.sh --check-host
NIGHTLY_BASE=forge-v2/nightly-pi FORGE_HOST=pi scripts/nightly/nightly-forge.sh
```

Two rules come with it. **Merge, never fast-forward or reset**: a story's diff is taken against the
base commit that existed at 02:00, so moving the base backwards makes that diff unreproducible — and
`NIGHTLY_BASE_SHA`, pinned at preflight, is the only thing keeping a long night honest about what the
story actually changed. **Do not develop on it.** The worktree is cut from the base *commit*, so an
uncommitted edit in that checkout is invisible to the night — you watch pi run code you already
changed and read it as your change — and a half-finished commit puts six hours of unattended work
behind it. Land work on the development branch, get it green, then merge it across when you want the
nights to carry it.

## How it works

Each story gets its own git worktree under `WORKTREE_BASE` (default: `.raz-nightly`
beside the repo), branched from `NIGHTLY_BASE`, so your main checkout — dirty
files, stash, open editor — is never touched.

Nothing here routes the pipeline. The harness runs
`scripts/forge-driver.mjs start --policy auto` and does what the action JSON
says — `invoke_agent`, `wait`, `done`, `abort` — so no model picks the next stage
and no model answers a gate. `--policy auto` is what replaces the human gates:
the driver answers each gate from a rule table, and where it has no rule it
abstains and stops rather than inventing an answer, which leaves the run parked
and the report showing it unfinished. The planner's `interview-me` is replaced by
self-resolution against `docs/lessons/`, `AGENTS.md` and the project docs, and
every question it had to guess at is recorded for the report.

The tool-guard hook (`hooks/tool_guard.py`) is a Claude `PreToolUse` hook, so a
`pi` night runs unguarded — the isolated worktree is what contains it.

