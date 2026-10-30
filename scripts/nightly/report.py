#!/usr/bin/env python3
"""Build the morning report for a nightly forge run.

Everything except the executive summary is derived mechanically from artifacts
the agents already wrote — the handoff-payload JSON front-matter in each run
directory, the gate log, and the plan's `## Autopilot decisions` table. Nothing
in the tables is generated prose, so nothing in them can be hallucinated.

    report.py --date 2026-08-07 --repo /home/pazsitz/repo/Raz-pAI

Writes:
    docs/nightly/reports/<date>.md              the report
    docs/nightly/reports/<date>/<id>.diff.md    per-story diff, linked from it
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

STAGES = ["planner", "coder", "qa-reviewer", "test-writer", "docs-writer"]

VERDICT_MARK = {
    "complete": "✓",
    "empty": "○",
    "failed": "✗",
    "timed-out": "⏱",
    "skipped": "–",
    "dry-run": "·",
}

# A diff big enough to blow up the side file is a diff you review in git anyway.
MAX_DIFF_LINES = 4000


# ----------------------------------------------------------------- artifacts --

def read_handoff(path: Path) -> dict:
    """Parse the JSON front-matter block an agent writes at the top of its log."""
    if not path.is_file():
        return {}
    text = path.read_text(encoding="utf-8", errors="replace")
    match = re.search(r"\{.*?\}\s*\n---", text, re.DOTALL)
    if not match:
        return {}
    try:
        return json.loads(match.group(0).rsplit("---", 1)[0].strip())
    except json.JSONDecodeError:
        return {}


def section(text: str, name: str) -> str:
    """Body of a `## <name>` section, up to the next `## ` heading."""
    pattern = rf"^##\s+{re.escape(name)}\s*$(.*?)(?=^##\s|\Z)"
    match = re.search(pattern, text, re.MULTILINE | re.DOTALL | re.IGNORECASE)
    return match.group(1).strip() if match else ""


def parse_decisions(plan: Path) -> list[dict]:
    """Rows of the plan's `## Autopilot decisions` table."""
    if not plan.is_file():
        return []
    body = section(plan.read_text(encoding="utf-8", errors="replace"),
                   "Autopilot decisions")
    rows = []
    for line in body.splitlines():
        line = line.strip()
        if not line.startswith("|") or re.match(r"^\|[\s:\-|]+\|$", line):
            continue
        cells = [c.strip() for c in line.strip("|").split("|")]
        if len(cells) < 5 or cells[0].lower() in ("question", ""):
            continue
        rows.append({
            "question": cells[0],
            "options": cells[1],
            "chosen": cells[2],
            "confidence": cells[3].lower(),
            "source": cells[4],
        })
    return rows


def parse_gates(run_dir: Path) -> list[tuple[str, str]]:
    log = run_dir / ".autopilot-gates.log"
    if not log.is_file():
        return []
    out = []
    for line in log.read_text(encoding="utf-8", errors="replace").splitlines():
        parts = line.split("\t")
        if len(parts) >= 3:
            out.append((parts[1], parts[2]))
    return out


def collect(result: dict, repo: Path) -> dict:
    """Enrich a runner result record with everything the run directory knows."""
    run_dir = repo / result["run_dir"] if result.get("run_dir") else None
    result["stages"] = []
    result["handoffs"] = {}
    result["decisions"] = []
    result["gates"] = []
    result["blocking"] = []
    result["docs_pending"] = []
    result["test_result"] = ""
    result["files_touched"] = []

    if not run_dir or not run_dir.is_dir():
        return result

    for stage in STAGES:
        payload = read_handoff(run_dir / f"{stage}.md")
        if payload:
            result["stages"].append(stage)
            result["handoffs"][stage] = payload

    result["gates"] = parse_gates(run_dir)
    result["decisions"] = parse_decisions(run_dir / "plan.md")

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
    pending = docs.get("docs_pending", [])
    result["docs_pending"] = pending if isinstance(pending, list) else []

    return result


# ------------------------------------------------------------------- render --

def diff_page(story: dict, results_dir: Path, out_dir: Path) -> str | None:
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
        f"Branch `{story['branch']}` against `master`. "
        f"{story.get('diffstat') or 'no changes'}.",
        "",
    ]
    if truncated:
        parts += [
            f"> Truncated to the first {MAX_DIFF_LINES} of {len(lines)} lines. "
            f"Full diff: `git diff master...{story['branch']}`.",
            "",
        ]
    parts += ["```diff", *shown, "```", ""]
    out.write_text("\n".join(parts), encoding="utf-8")
    return out.name


def summary_table(stories: list[dict], date: str) -> list[str]:
    rows = [
        "| Story | Branch | Verdict | Stages | Tests | Δ | Low-conf | Time | Cost |",
        "|---|---|---|---|---|---|---|---|---|",
    ]
    for s in stories:
        mark = VERDICT_MARK.get(s["verdict"], "?")
        low = sum(1 for d in s["decisions"] if d["confidence"] == "low")
        cost = f"${s['cost_usd']:.2f}" if isinstance(s.get("cost_usd"), (int, float)) else "—"
        mins = f"{s.get('duration_s', 0) // 60}m"
        delta = (s.get("diffstat") or "—").replace("|", "/").strip()
        rows.append(
            f"| [{s['id']}](#{s['id']}) | `{s['branch']}` | {mark} {s['verdict']} "
            f"| {len(s['stages'])}/5 | {s['test_result'] or '—'} | {delta} "
            f"| {low or '—'} | {mins} | {cost} |"
        )
    return rows


def attention_section(stories: list[dict]) -> list[str]:
    flagged = [
        (s, d) for s in stories for d in s["decisions"]
        if d["confidence"] in ("low", "medium")
    ]
    if not flagged:
        total = sum(len(s["decisions"]) for s in stories)
        if not total:
            return ["No autopilot decisions were recorded — either the stories "
                    "left nothing open, or no plan reached the point of writing "
                    "an `## Autopilot decisions` table. Check the per-story "
                    "verdicts below before reading that as a clean run."]
        return [f"All {total} autopilot decision(s) were graded `high` against a "
                "cited source. Nothing here needs a second opinion."]

    out = [
        f"{len(flagged)} decision(s) were made without a source that directly "
        "settles them. These are the night's guesses — check these first.",
        "",
        "| Story | Question | Chosen | Conf | Source |",
        "|---|---|---|---|---|",
    ]
    for s, d in sorted(flagged, key=lambda p: p[1]["confidence"]):
        out.append(
            f"| {s['id']} | {d['question']} | {d['chosen']} "
            f"| **{d['confidence']}** | {d['source']} |"
        )
    return out


def story_section(s: dict, diff_link: str | None, date: str) -> list[str]:
    out = [f"### {s['id']}", "", f"**{s['title']}** — `{s['branch']}` — "
           f"{VERDICT_MARK.get(s['verdict'], '?')} {s['verdict']}", ""]

    if s.get("reason"):
        out += [f"> {s['reason']}", ""]

    facts = [
        f"- Stages: {' → '.join(s['stages']) if s['stages'] else 'none completed'}",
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

    if s["decisions"]:
        out += [
            "**Autopilot decisions**", "",
            "| Question | Options | Chosen | Conf | Source |",
            "|---|---|---|---|---|",
        ]
        out += [
            f"| {d['question']} | {d['options']} | {d['chosen']} "
            f"| {d['confidence']} | {d['source']} |"
            for d in s["decisions"]
        ]
        out.append("")

    if s["blocking"]:
        out += ["**Blocking items**", "", *[f"- {b}" for b in s["blocking"]], ""]

    if s["docs_pending"]:
        out += ["**Docs left pending**", "",
                *[f"- {p}" for p in s["docs_pending"]], ""]

    if s["gates"]:
        trail = " → ".join(f"{g}:{v}" for g, v in s["gates"])
        out += [f"**Gate trail** — `{trail}`", ""]

    return out


# ------------------------------------------------------------ exec summary --

def executive_summary(stories: list[dict], repo: Path, claude_bin: str) -> str:
    """One extra headless call for triage prose. Never blocks the report."""
    digest = json.dumps([
        {
            "id": s["id"], "title": s["title"], "verdict": s["verdict"],
            "reason": s.get("reason", ""), "stages": s["stages"],
            "tests": s["test_result"], "diffstat": s.get("diffstat", ""),
            "commits": s.get("commits", []),
            "decisions": s["decisions"], "blocking": s["blocking"],
            "docs_pending": s["docs_pending"],
        }
        for s in stories
    ], indent=1)

    prompt = (
        "You are writing the opening of a nightly automation report for the "
        "engineer who will review these branches this morning. Below is the "
        "machine-generated record of an unattended run.\n\n"
        "Write 3-6 sentences of plain prose. Cover: what got done, what needs "
        "attention first and why, and anything that looks risky or wrong. Be "
        "specific and name stories by id. Do not use headings, bullet points, "
        "or a preamble. Do not repeat the numbers verbatim — the tables below "
        "already carry them. If a story failed, say what the most likely cause "
        "is based on the record. If nothing needs attention, say so briefly.\n\n"
        f"```json\n{digest}\n```"
    )

    try:
        done = subprocess.run(
            [claude_bin, "-p", prompt, "--permission-mode", "dontAsk",
             "--allowedTools", "", "--output-format", "json"],
            cwd=repo, capture_output=True, text=True, timeout=300, check=False,
        )
        if done.returncode != 0:
            return f"_Executive summary unavailable — claude exited {done.returncode}._"
        return json.loads(done.stdout).get("result", "").strip() or \
            "_Executive summary unavailable — empty response._"
    except (OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as exc:
        return f"_Executive summary unavailable — {type(exc).__name__}._"


# --------------------------------------------------------------------- main --

def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--date", required=True)
    ap.add_argument("--repo", required=True, type=Path)
    ap.add_argument("--claude-bin", default="claude")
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
            stories.append(collect(json.loads(path.read_text()), repo))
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
        doc.append(executive_summary(stories, repo, args.claude_bin))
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
        "`git diff master...<branch>`, merge with `git merge --no-ff <branch>`, "
        "or drop with `git branch -D <branch>`.",
        "",
    ]

    report_path = reports / f"{args.date}.md"
    report_path.write_text("\n".join(doc), encoding="utf-8")
    print(f"report.py: wrote {report_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
