#!/usr/bin/env python3
"""Build the morning report for a nightly forge run.

Everything except the executive summary is derived mechanically from artifacts the
pipeline already wrote — the handoff payloads in each run directory (read through the
driver's own parser, `handoff_json.mjs`), the `events.jsonl` decision trail, and the plan.
Nothing in the tables is generated prose, so nothing in them can be hallucinated.

    report.py --date 2026-08-07 --repo /home/pazsitz/repo/Raz-pAI

Writes:
    docs/nightly/reports/<date>.md              the report
    docs/nightly/reports/<date>/<id>.diff.md    per-story diff, linked from it

The handoff fields come from `scripts/nightly/handoff_json.mjs`, which calls
`scripts/forge/handoff.mjs`. report.py has no handoff regex of its own: the driver accepts
two shapes and a second parser silently reads one of them as empty, which is how a nightly
report once showed a stage completing with no fields at all.

"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ADAPTER = HERE / "handoff_json.mjs"

STAGES = ["planner", "coder", "qa-reviewer", "test-writer", "docs-writer"]

# Every verdict a record can carry. `.get(…, "?")` below means an unlisted verdict still renders, but a morning
# reader who finds `? parked` cannot tell a stopped story from a broken renderer, so the list stays complete.
# `empty` and `skipped` are the queue's words that an older record may still hold.
VERDICT_MARK = {
    "complete": "✓",
    "empty": "○",
    "failed": "✗",
    "timed-out": "⏱",
    "skipped": "–",
    "dry-run": "·",
    "parked": "⏸",        # stopped to wait for a person or a turn cap — see the story in `parked/`
    "budget": "¤",        # a token or dollar ceiling was reached, by the attempt or the night
    "host-error": "⚠",    # the host never answered; nothing here says what the agent thought
}

# A diff big enough to blow up the side file is a diff you review in git anyway.
MAX_DIFF_LINES = 4000


# ----------------------------------------------------------------- artifacts --

def read_handoffs(run_dir: Path) -> dict:
    """Every stage handoff in `run_dir`, parsed by the driver's own parser.

    One adapter call per run directory rather than one per stage: the driver knows which
    stages wrote files, and a subprocess per stage made the report slow enough to notice.
    A failing adapter is reported as empty, never as a crash — a morning report that
    cannot render is worse than one missing a column.
    """
    try:
        done = subprocess.run(
            ["node", str(ADAPTER), str(run_dir)],
            capture_output=True, text=True, timeout=30, check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        print(f"report.py: handoff adapter failed for {run_dir}: {exc}", file=sys.stderr)
        return {}
    if done.returncode != 0 or not done.stdout.strip():
        return {}
    try:
        return json.loads(done.stdout)
    except json.JSONDecodeError as exc:
        print(f"report.py: handoff adapter returned unreadable JSON for {run_dir}: {exc}",
              file=sys.stderr)
        return {}


def read_events(run_dir: Path) -> list[dict]:
    """`events.jsonl` — the driver's decision trail, one JSON object per line.

    Malformed lines are skipped. The trail is written by the driver and is append-only;
    this function reads it and decides nothing.
    """
    log = run_dir / "events.jsonl"
    if not log.is_file():
        return []
    events = []
    for line in log.read_text(encoding="utf-8", errors="replace").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            events.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return events


def gate_rows(events: list[dict]) -> list[dict]:
    """One row per gate the trail records: what was asked, how it was answered, by whom.

    `by` separates a person's answer from the unattended policy's — the distinction the
    morning reader needs, because a policy answer repeats all night and a human answer
    does not.
    """
    rows = []
    for e in events:
        if not e.get("gate"):
            continue
        policy = e.get("policy") or ""
        rows.append({
            "gate": e["gate"],
            "answer": e.get("answer") or "",
            # An abstention has no answer to show, so the `by` column carries the fact instead: a
            # blank answer alone cannot tell "nobody chose" from "the record lost the value".
            "by": (
                "auto — abstained"
                if e.get("abstained")
                else "auto" if policy.startswith("auto") else ("human" if e.get("answer") else "—")
            ),
            # The policy's own words, from the trail. This column used to read a `policy` string of
            # the shape "auto:reason", which nothing emits — the reason lives in `interpretation` —
            # so every decided gate rendered as "—" and the morning reader, human or summariser, saw
            # `Skip` with no explanation attached (F-23).
            "reason": (e.get("interpretation")
                       or (policy.split(":", 1)[1] if ":" in policy else "")),
            "override": bool(e.get("override")),
            "rework": e.get("rework") or "",
        })
    return rows


def policy_of(events: list[dict]) -> str:
    """The policy the run was started under, from the first event that says."""
    for e in events:
        if e.get("policy"):
            return str(e["policy"]).split(":", 1)[0]
    return ""



def section(text: str, name: str) -> str:
    """Body of a `## <name>` section, up to the next `## ` heading."""
    pattern = rf"^##\s+{re.escape(name)}\s*$(.*?)(?=^##\s|\Z)"
    match = re.search(pattern, text, re.MULTILINE | re.DOTALL | re.IGNORECASE)
    return match.group(1).strip() if match else ""


def collect(result: dict, repo: Path) -> dict:
    """Enrich a runner result record with everything the run directory knows."""
    run_dir = repo / result["run_dir"] if result.get("run_dir") else None
    result["stages"] = []
    result["handoffs"] = {}
    result["gates"] = []
    result["policy"] = ""
    result["overrides"] = []
    result["defects"] = []
    result["blocking"] = []
    result["docs_pending"] = []
    result["docs_skipped"] = []
    result["test_result"] = ""
    result["files_touched"] = []

    if not run_dir or not run_dir.is_dir():
        return result

    result["handoffs"] = read_handoffs(run_dir)
    result["stages"] = [s for s in STAGES if s in result["handoffs"]]

    events = read_events(run_dir)
    result["gates"] = gate_rows(events)
    result["policy"] = policy_of(events)
    result["overrides"] = [
        f'{e.get("gate", "")} → {e.get("answer", "")}' for e in events if e.get("override")
    ]
    # A handoff that parsed but broke its field rules: the run continued (the driver
    # handled it), and the morning reader should still see that it happened.
    for stage, payload in result["handoffs"].items():
        for defect in payload.get("_defects", []) or []:
            result["defects"].append(f"{stage}: {defect}")
        if payload.get("_error"):
            result["defects"].append(f"{stage}: {payload['_error']}")

    plan = run_dir / "plan.md"
    if plan.is_file():
        plan_text = plan.read_text(encoding="utf-8", errors="replace")
        result["blocking"] = [
            ln.strip() for ln in plan_text.splitlines() if "[BLOCKING]" in ln
        ]

    tw = result["handoffs"].get("test-writer", {})
    result["test_result"] = tw.get("test_result", "")

    coder = result["handoffs"].get("coder", {})
    touched = coder.get("files_touched", [])
    result["files_touched"] = touched if isinstance(touched, list) else []

    docs = result["handoffs"].get("docs-writer", {})
    for key, field in (("docs_pending", "docs_pending"), ("docs_skipped", "docs_skipped")):
        value = docs.get(key, [])
        result[field] = value if isinstance(value, list) else []

    return result


# ------------------------------------------------------------------- render --

def diff_page(story: dict, results_dir: Path, out_dir: Path) -> str | None:
    # F-22: the diff beside this header is produced from the pinned nightly base, which is rarely
    # `master`. Naming the wrong ref here hands the reviewer a command that bills base history to the
    # story, which is the confusion the diff was supposed to remove.
    base = story.get("base") or "master"
    src = results_dir / f"{story['id']}.diff"
    if not src.is_file() or src.stat().st_size == 0:
        return None

    lines = src.read_text(encoding="utf-8", errors="replace").splitlines()
    truncated = len(lines) > MAX_DIFF_LINES
    shown = lines[:MAX_DIFF_LINES]

    out = out_dir / f"{story['id']}.diff.md"
    parts = [
        f"# {story['id']} — full diff",
        "",
        f"Branch `{story['branch']}` against `{base}`. "
        f"{story.get('diffstat') or 'no changes'}.",
        "",
    ]
    if truncated:
        parts += [
            f"> Truncated to the first {MAX_DIFF_LINES} of {len(lines)} lines. "
            f"Full diff: `git diff {base}...{story['branch']}`.",
            "",
        ]
    parts += ["```diff", *shown, "```", ""]
    out.write_text("\n".join(parts), encoding="utf-8")
    return out.name


def summary_table(stories: list[dict], date: str) -> list[str]:
    rows = [
        "| Story | Branch | Verdict | Policy | Stages | Tests | Δ | Gates | Time | Cost |",
        "|---|---|---|---|---|---|---|---|---|---|",
    ]
    for s in stories:
        mark = VERDICT_MARK.get(s["verdict"], "?")
        cost = f"${s['cost_usd']:.2f}" if isinstance(s.get("cost_usd"), (int, float)) else "—"
        mins = f"{s.get('duration_s', 0) // 60}m"
        delta = (s.get("diffstat") or "—").replace("|", "/").strip()
        gates = len(s["gates"]) or "—"
        rows.append(
            f"| [{s['id']}](#{s['id']}) | `{s['branch']}` | {mark} {s['verdict']} "
            f"| {s.get('policy') or '—'} | {len(s['stages'])}/5 | {s['test_result'] or '—'} "
            f"| {delta} | {gates} | {mins} | {cost} |"
        )
    return rows


def attention_section(stories: list[dict]) -> list[str]:
    """What a human should look at first: overrides, policy gaps, contract defects.

    These are the three ways an unattended night goes quietly wrong — the policy stepped
    around a rule, or an agent handoff was unreadable and the run carried on regardless.
    """
    overrides = [(s, o) for s in stories for o in s["overrides"]]
    defects = [(s, d) for s in stories for d in s["defects"]]
    skipped_docs = [(s, d) for s in stories for d in s.get("docs_skipped", [])]

    if not overrides and not defects and not skipped_docs:
        total = sum(len(s["gates"]) for s in stories)
        if not total:
            return ["No gate decisions were recorded — either nothing was ever at a gate, "
                    "or the run directories carry no `events.jsonl`. Check the per-story "
                    "verdicts below before reading that as a clean run."]
        return [f"All {total} gate decision(s) came from the run's policy or a recorded "
                "answer, with no override and no malformed handoff. Nothing here needs a "
                "second opinion."]

    out = []
    if overrides:
        out += [
            f"{len(overrides)} decision(s) went past a budget or a rule the pipeline would "
            "otherwise have enforced. Check these first — they are the parts of the night "
            "that were not machine-gated.",
            "",
            "| Story | Gate | Answer |",
            "|---|---|---|",
        ]
        out += [f"| {s['id']} | {g} | `{a}` |" for s, row in overrides
                for g, a in [row.split(" → ", 1)]]
        out.append("")
    if defects:
        out += [
            f"{len(defects)} handoff(s) arrived unreadable or outside their contract. The "
            "run continued — the driver handles that — but the stage's conclusions were "
            "carried on the narrative, not the fields.",
            "",
            "| Story | Defect |",
            "|---|---|",
        ]
        out += [f"| {s['id']} | {d} |" for s, d in defects]
        out.append("")
    if skipped_docs:
        out += [
            f"{len(skipped_docs)} document(s) were left unsynced by policy. Each one is a "
            "claim the code and the docs now disagree about.",
            "",
            "| Story | Document |",
            "|---|---|",
        ]
        out += [f"| {s['id']} | {d} |" for s, d in skipped_docs]
        out.append("")
    return out


def story_section(s: dict, diff_link: str | None, date: str) -> list[str]:
    out = [f"### {s['id']}", "", f"**{s['title']}** — `{s['branch']}` — "
           f"{VERDICT_MARK.get(s['verdict'], '?')} {s['verdict']}", ""]

    if s.get("reason"):
        out += [f"> {s['reason']}", ""]

    facts = [
        f"- Stages: {' → '.join(s['stages']) if s['stages'] else 'none completed'}",
        f"- Policy: {s.get('policy') or 'not recorded'}",
        f"- Tests: {s['test_result'] or 'not run'}",
        f"- Changes: {s.get('diffstat') or 'none'}",
    ]
    if s.get("run_dir"):
        facts.append(f"- Run log: `{s['run_dir']}/`")
    if diff_link:
        facts.append(f"- **[Full diff]({date}/{diff_link})**")
    out += facts + [""]

    if s.get("commits"):
        out += ["**Commits**", "", *[f"- `{c}`" for c in s["commits"]], ""]

    if s["gates"]:
        out += [
            "**Gate decisions**", "",
            "| Gate | Answer | By | Why |",
            "|---|---|---|---|",
        ]
        out += [
            f"| {g['gate']} | `{g['answer'] or '—'}` | {g['by']} | {g['reason'] or '—'} |"
            for g in s["gates"]
        ]
        out.append("")

    if s["blocking"]:
        out += ["**Blocking items**", "", *[f"- {b}" for b in s["blocking"]], ""]

    if s["docs_pending"]:
        out += ["**Docs left pending**", "",
                *[f"- {p}" for p in s["docs_pending"]], ""]

    return out


# ------------------------------------------------------------ exec summary --

def host_summary_argv(host: str, host_bin: str, host_model: str, prompt: str,
                     budget_usd: str = "") -> list[str]:
    """The unattended argv for one headless summariser call, per host.

    Mirrors `host_argv()` in nightly-forge.sh: same binaries, same unattended flags. Kept
    here rather than passed in as one string because a list cannot silently split wrong.
    """
    if host in ("claude", "claude-api"):
        argv = [host_bin, "-p", prompt, "--permission-mode", "dontAsk",
                "--allowedTools", ""]
        if host == "claude-api":
            # The subscription path has no per-call dollar figure to exceed; a metered one does,
            # and a report is not worth an unbounded call at 07:00.
            if host_model:
                argv += ["--model", host_model]
            argv += ["--max-budget-usd", budget_usd or "1"]
        return argv + ["--output-format", "json"]
    if host == "pi":
        argv = [host_bin, "-p", "--no-session"]
        if host_model:
            argv += ["--model", host_model]
        return argv + ["--", prompt]
    raise ValueError(f"unsupported host: {host}")


def host_summary_text(host: str, done) -> str:
    """Pull the prose out of a host response. Claude wraps it in a JSON envelope; pi prints it."""
    if host in ("claude", "claude-api"):
        return json.loads(done.stdout).get("result", "").strip()
    return done.stdout.strip()


def summary_digest(stories: list[dict]) -> str:
    """The machine record, as the summariser receives it.

    Gate decisions belong here. Without them the model sees `docs_pending: [6 files]` and no reason,
    and fills the gap itself: on the 2026-11-28 night it wrote that the repo "is now internally
    inconsistent" and made that "the thing to look at first", when the pending list was the `auto`
    policy handing living docs over exactly as designed (F-23).
    """
    return json.dumps([
        {
            "id": s["id"], "title": s["title"], "verdict": s["verdict"],
            "reason": s.get("reason", ""), "stages": s["stages"],
            "tests": s["test_result"], "diffstat": s.get("diffstat", ""),
            "commits": s.get("commits", []),
            "blocking": s["blocking"], "defects": s["defects"],
            "overrides": s["overrides"], "policy": s.get("policy", ""),
            "gates": [{"gate": g["gate"], "answer": g["answer"], "by": g["by"],
                       "reason": g["reason"]} for g in s["gates"]],
            "docs_pending": s["docs_pending"], "docs_skipped": s["docs_skipped"],
        }
        for s in stories
    ], indent=1)


# Sent with the digest. The summariser is asked for the most likely cause of anything odd, so it
# needs to know which oddities are the design working.
READING_NOTES = (
    "How to read the record:\n"
    "- `gates[].by` says who decided. Under the `auto` policy nobody was asked: an answer is a rule, "
    "and `gates[].reason` quotes that rule's own words.\n"
    "- `docs_sync` answered `Skip` under `auto` is by design. An unattended run neither stops for a "
    "person nor rewrites living docs, so `docs_pending` is the expected hand-off to you. List it as "
    "follow-up work, never as a defect or an inconsistency.\n"
    "- `diffstat` is the whole change. Nothing outside it was touched, so a run cannot have left the "
    "rest of the repo inconsistent.\n"
    "- `cost_usd: null` means the host reports no cost (pi does this), not that the run was free.\n\n"
)


def summary_prompt(stories: list[dict]) -> str:
    """The triage brief: instructions, reading notes, then the record."""
    return (
        "You are writing the opening of a nightly automation report for the "
        "engineer who will review these branches this morning. Below is the "
        "machine-generated record of an unattended run.\n\n"
        "Write 3-6 sentences of plain prose. Cover: what got done, what needs "
        "attention first and why, and anything that looks risky or wrong. Be "
        "specific and name stories by id. Do not use headings, bullet points, "
        "or a preamble. Do not repeat the numbers verbatim — the tables below "
        "already carry them. If a story failed, say what the most likely cause "
        "is based on the record. If nothing needs attention, say so briefly.\n\n"
        + READING_NOTES
        + f"```json\n{summary_digest(stories)}\n```"
    )


def executive_summary(stories: list[dict], repo: Path, host: str, host_bin: str,
                     host_model: str = "", budget_usd: str = "") -> str:
    """One extra headless call for triage prose. Never blocks the report."""
    prompt = summary_prompt(stories)

    try:
        done = subprocess.run(
            host_summary_argv(host, host_bin, host_model, prompt, budget_usd),
            cwd=repo, capture_output=True, text=True, timeout=300, check=False,
        )
        if done.returncode != 0:
            return f"_Executive summary unavailable — {host} exited {done.returncode}._"
        return host_summary_text(host, done) or \
            "_Executive summary unavailable — empty response._"
    except (OSError, subprocess.TimeoutExpired, json.JSONDecodeError, ValueError) as exc:
        return f"_Executive summary unavailable — {type(exc).__name__}._"


# --------------------------------------------------------------------- main --

def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--date", required=True)
    ap.add_argument("--repo", required=True, type=Path)
    ap.add_argument("--host", default="claude", choices=["claude", "claude-api", "pi"],
                    help="agent CLI the run drove; decides the summariser's flags")
    ap.add_argument("--host-bin", default=None,
                    help="path to the host CLI (default: the host's own name)")
    ap.add_argument("--host-model", default="", help="model pattern, for hosts that take one")
    ap.add_argument("--host-budget", default="", help="dollar cap for the summary call, metered hosts")
    ap.add_argument("--base", default="master",
                    help="the ref stories were branched from; per-record `base` wins where present")
    # Superseded by --host-bin, kept so an older wrapper or timer unit still resolves.
    ap.add_argument("--claude-bin", default=None, help=argparse.SUPPRESS)
    ap.add_argument("--no-summary", action="store_true",
                    help="skip the LLM executive summary")
    args = ap.parse_args()

    repo: Path = args.repo.resolve()
    reports = repo / "docs/nightly/reports"
    results_dir = reports / ".results" / args.date
    out_dir = reports / args.date

    if not results_dir.is_dir():
        print(f"report.py: no results for {args.date} at {results_dir}",
              file=sys.stderr)
        return 1

    stories = []
    for path in sorted(results_dir.glob("*.json")):
        if path.name.endswith(".claude.json"):
            continue
        try:
            story = collect(json.loads(path.read_text()), repo)
            # Records written before F-22 carry no base, and reading an old results directory has to
            # keep working; those were branched from master, which is the default either way.
            story.setdefault("base", args.base)
            stories.append(story)
        except (json.JSONDecodeError, OSError) as exc:
            print(f"report.py: skipping {path.name}: {exc}", file=sys.stderr)

    if not stories:
        print(f"report.py: no story results in {results_dir}", file=sys.stderr)
        return 1

    out_dir.mkdir(parents=True, exist_ok=True)
    diff_links = {s["id"]: diff_page(s, results_dir, out_dir) for s in stories}

    ok = sum(1 for s in stories if s["verdict"] == "complete")
    total_s = sum(s.get("duration_s", 0) for s in stories)
    total_cost = sum(s["cost_usd"] for s in stories
                     if isinstance(s.get("cost_usd"), (int, float)))

    doc = [
        f"# Nightly forge — {args.date}",
        "",
        f"{len(stories)} story/stories · {ok} complete · "
        f"{len(stories) - ok} not complete · {total_s // 60}m · "
        f"${total_cost:.2f}",
        "",
        "## Summary",
        "",
    ]

    if args.no_summary:
        doc.append("_Executive summary skipped._")
    else:
        host_bin = args.host_bin or args.claude_bin or args.host
        doc.append(executive_summary(stories, repo, args.host, host_bin, args.host_model,
                                     args.host_budget))
    doc += ["", "_Written by an LLM from the record below; the tables are "
            "generated mechanically._", "", "## At a glance", ""]

    doc += summary_table(stories, args.date)
    doc += ["", "## Decisions needing your attention", ""]
    doc += attention_section(stories)
    doc += ["", "## Stories", ""]
    for s in stories:
        doc += story_section(s, diff_links.get(s["id"]), args.date)

    doc += [
        "---",
        "",
        "Branches are local and unpushed. Review with "
        f"`git diff {args.base}...<branch>`, merge with `git merge --no-ff <branch>`, "
        "or drop with `git branch -D <branch>`.",
        "",
    ]

    report_path = reports / f"{args.date}.md"
    report_path.write_text("\n".join(doc), encoding="utf-8")
    print(f"report.py: wrote {report_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
