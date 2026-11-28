#!/usr/bin/env python3
"""Generic forge -> pi port: build, install, check.

Source of truth is the generic tree (`agents/`, `commands/forge.md`, `skills/`).
This script rewrites it into pi form and installs it. Pi-only additions live in
`overrides/` and `commands/bughunt.md` next to this script, so a rebuild never
loses them.

    python3 scripts/pi-port/sync.py build                 # -> build/pi/
    python3 scripts/pi-port/sync.py check                 # exit 1 on drift
    python3 scripts/pi-port/sync.py install               # -> ~/.pi/agent/{agents,prompts,skills}
    python3 scripts/pi-port/sync.py install-project DIR   # -> DIR/.pi + DIR/.agents/skills
    python3 scripts/pi-port/sync.py retire-project DIR    # move DIR's shadow copies aside

Conventions of the generated port:
  * every agent file starts with a HOST NOTE (dispatch protocol, host files, path tokens)
  * `model:` lines are written with current llama-swap ids but left commented out, so
    agents inherit the session model until you opt into tiering.
"""

from __future__ import annotations

import argparse
import datetime as dt
import filecmp
import re
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
PORT_DIR_NAME = "pi-port"

# --- host paths -------------------------------------------------------------

USER_AGENT_DIR = Path.home() / ".pi" / "agent"
USER_SKILLS_DIR = USER_AGENT_DIR / "skills"

# --- mapping tables ---------------------------------------------------------

TOOL_MAP = {
    "read": "read",
    "write": "write",
    "edit": "edit",
    "bash": "bash",
    "glob": "find",
    "grep": "grep",
    "find": "find",
    "ls": "ls",
    "task": "subagent",
    "subagent": "subagent",
    "skill": None,  # pi loads skills automatically; invoked as /skill:<name>
}

# Generic Claude tier -> current llama-swap id (see ~/.pi/agent/models.json).
MODEL_MAP = {
    "opus": "llama-swap/Qwen3.8-27B",
    "sonnet": "llama-swap/Qwen3-Coder-Next",
    "haiku": "llama-swap/fast",
    "fast": "llama-swap/fast",
    # Role-specific ids that the tier map would flatten; wins over MODEL_MAP.
    "planner": "llama-swap/Qwen3.8-27B",
    "docs-writer": "llama-swap/gemma-4-31B",
    "qa-reviewer": "llama-swap/Qwen3.8-27B",
    "test-writer": "llama-swap/Ornith-1.5-35B-A3B",
    "hypothesis-generator": "llama-swap/Qwen3.8-27B",
}

# Model ids are written but commented: uncomment to pin an agent, otherwise the
# session model applies. Ids must exist in ~/.pi/agent/models.json.

HOST_NOTE = """
> **pi host note.** Dispatch a subagent with the `subagent` tool:
> `{ agent: "<name>", task: "<text verbatim>", agentScope: "both" }` — agents resolve from
> `~/.pi/agent/agents/` and any project `.pi/agents/` (project wins). Project conventions
> live in `CLAUDE.md` or `AGENTS.md`; both are auto-loaded. Path tokens `{workflow-dir}`,
> `{docs-dir}`, `{living-docs-dir}`, `{config-module}` come from the project's
> `AGENTS.md` `## forge pipeline` block — defaults: `docs/workflow`, `docs`, `docs`, none.
"""

PROMPT_PROTOCOL = """
## pi invocation protocol

- Every agent and dispatcher call goes through the `subagent` tool:
  `{ agent: "<name>", task: "<task text below, verbatim>", agentScope: "both" }`.
  Substitute only the run directory and the `{...}` values this document tells you to.
- Parallel calls use `tasks: [{ agent, task }, …]`.
- Every call that needs your answer uses the `ask_user_question` tool — plain text is not
  an acceptable substitute.
- Skills are loaded with `/skill:<name>` (e.g. `/skill:interview-me`).

## Step 0 — resolve project paths (once per run)

Read the project's `AGENTS.md` / `CLAUDE.md` for a `## forge pipeline` block, e.g.:

```markdown
## forge pipeline
workflow-dir: docs/workflow
docs-dir: docs
living-docs-dir: docs
config-module: src/config.py
```

Missing block or key → use the defaults `docs/workflow`, `docs`, `docs`, *none*.
Substitute the resolved values for every `{workflow-dir}`, `{docs-dir}` and
`{living-docs-dir}` token in the task texts below before dispatching.
"""

SKILL_HOST_NOTE = """
> **pi host note.** Dispatch subagents with the `subagent` tool
> (`{ agent: "<name>", task: "<text>", agentScope: "both" }`); ask the user with
> `ask_user_question`. Path tokens `{docs-dir}` / `{workflow-dir}` come from the project's
> `AGENTS.md` `## forge pipeline` block — defaults `docs` and `docs/workflow`.
"""

def tier_of(value: str) -> str:
    """Map a concrete Claude model name onto a tier, then onto the llama-swap id."""
    lowered = value.lower()
    for tier in ("opus", "sonnet", "haiku"):
        if tier in lowered:
            return MODEL_MAP[tier]
    return value


# Body rewrites, applied in order to every ported file.
TEXT_RULES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\bAskUserQuestion\b"), "ask_user_question"),
    (re.compile(r"\bask_questions\b"), "ask_user_question"),
    (re.compile(r" \(or `ask_user_question`\)"), ""),
    (re.compile(r"request approval using whichever tool is available — first match wins:"), "request approval with the `ask_user_question` tool:"),
    (re.compile(r"\bSkill tools?\b"), "skills (`/skill:<name>`)"),
    (re.compile(r"Use the Skill tool \(skill: ([a-z0-9-]+)\)"), r"use the `\1` skill (`/skill:\1`)"),
    (re.compile(r"use the Skill tool \(skill: ([a-z0-9-]+)\)"), r"use the `\1` skill (`/skill:\1`)"),
    (re.compile(r"the Skill tool \(skill: ([a-z0-9-]+)\)"), r"the `\1` skill (`/skill:\1`)"),
    (re.compile(r"`docs/bughunt/run-"), "`{workflow-dir}/bughunt/run-"),
    # Upstream typo in commands/forge.md's user-interaction rule.
    (
        re.compile(
            r"- \*\*USER INTERACTION\*\*:.*?(?=\n\n|\Z)", re.S
        ),
        "- **USER INTERACTION**: whenever you need user input (approval gates, `ask_user` "
        "dispatcher decisions, escalations) you MUST call the `ask_user_question` tool with "
        "structured options — plain-text prompts get skipped or misread.",
    ),
]

# The three "first match wins" approval-gate blocks: keep the interactive tier,
# rename it for pi, drop the Copilot tier, renumber the plain-text fallback.
GATE_RULES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"1\. \*\*Claude Code\*\* — invoke"), "1. **pi** — invoke"),
    (re.compile(r"\n *2\. \*\*Copilot\*\* — invoke[^\n]*\n(?: *\n|   [^\n]*\n)*"), "\n"),
    (re.compile(r"3\. \*\*Plain-text fallback\*\*"), "2. **Plain-text fallback**"),
]

# Skills and prompts we own outright (pi-only), copied through the same rewrites.
PI_ONLY_AGENTS = ["hypothesis-generator", "judge", "hunter"]
SKILLS = ["design-doc", "explore-space", "interview-me", "curate-learnings"]


# --- helpers ----------------------------------------------------------------

def split_frontmatter(text: str) -> tuple[str, str]:
    """Return (frontmatter_block_including_fences, body)."""
    if not text.startswith("---\n"):
        return "", text
    end = text.index("\n---\n", 4)
    return text[: end + 5], text[end + 5 :]


def apply_rules(text: str, rules: list[tuple[re.Pattern[str], str]]) -> str:
    for pattern, repl in rules:
        text = pattern.sub(repl, text)
    return text


def port_frontmatter(fm: str, agent_name: str | None, extra: list[str] | None = None) -> str:
    """Rewrite `model:`/`tools:`; append `extra` keys before the closing fence if absent."""
    out_lines = []
    for line in fm.splitlines():
        m = re.match(r"^model:\s*(.+?)\s*$", line)
        if m:
            value = m.group(1)
            resolved = MODEL_MAP.get(agent_name or "", MODEL_MAP.get(value, tier_of(value)))
            out_lines.append(f"#model: {resolved}  # uncomment to pin; else session model")
            continue
        m = re.match(r"^tools:\s*(.+?)\s*$", line)
        if m:
            names = [t.strip() for t in m.group(1).split(",") if t.strip()]
            mapped: list[str] = []
            for name in names:
                target = TOOL_MAP.get(name.lower())
                if target and target not in mapped:
                    mapped.append(target)
            out_lines.append(f"tools: {', '.join(mapped)}")
            continue
        out_lines.append(line)
    closing = ""
    if out_lines and out_lines[-1].strip() == "---":
        closing = out_lines.pop()
    for entry in extra or []:
        key = entry.split(":", 1)[0]
        if not any(re.match(rf"^{key}:", line) for line in out_lines):
            out_lines.append(entry)
    if closing:
        out_lines.append(closing)
    return "\n".join(out_lines) + "\n"


def port_document(
    text: str,
    *,
    agent_name: str | None = None,
    host_note: str | None = None,
    insert_after: str | None = None,
    insert_text: str | None = None,
    append_text: str | None = None,
    gate_rules: bool = False,
    extra_frontmatter: list[str] | None = None,
) -> str:
    fm, body = split_frontmatter(text)
    fm = port_frontmatter(fm, agent_name, extra_frontmatter) if fm else fm
    body = apply_rules(body, TEXT_RULES)
    if gate_rules:
        body = apply_rules(body, GATE_RULES)
    if insert_text and insert_after:
        if insert_after not in body:
            raise SystemExit(f"anchor not found for insertion: {insert_after!r}")
        body = body.replace(insert_after, insert_after + "\n" + insert_text, 1)
    if host_note:
        body = host_note + body
    if append_text:
        body = body.rstrip("\n") + "\n\n" + append_text
    return (fm if fm else "") + body


# --- builders ---------------------------------------------------------------

def build_agents(out: Path) -> None:
    target = out / "agents"
    target.mkdir(parents=True, exist_ok=True)

    for src in sorted((REPO / "agents").glob("*.md")):
        name = src.stem
        append = HERE / "overrides" / "agents" / f"{name}.append.md"
        text = port_document(
            src.read_text(),
            agent_name=name,
            host_note=HOST_NOTE.lstrip("\n"),
            append_text=append.read_text() if append.exists() else None,
        )
        (target / src.name).write_text(text)

    for name in PI_ONLY_AGENTS:
        src = HERE / "overrides" / "agents" / f"{name}.md"
        if not src.exists():
            raise SystemExit(f"missing pi-only agent source: {src}")
        (target / src.name).write_text(
            port_document(src.read_text(), agent_name=name, host_note=HOST_NOTE.lstrip("\n"))
        )


def build_prompts(out: Path) -> None:
    target = out / "prompts"
    target.mkdir(parents=True, exist_ok=True)

    (target / "forge.md").write_text(
        port_document(
            (REPO / "commands" / "forge.md").read_text(),
            agent_name="forge",
            insert_after="most recently completed stage.",
            insert_text=PROMPT_PROTOCOL.strip("\n"),
            gate_rules=True,
            extra_frontmatter=['argument-hint: "<task description | path/to/plan.md>"'],
        )
    )
    (target / "bughunt.md").write_text(
        port_document(
            (HERE / "commands" / "bughunt.md").read_text(),
            agent_name="bughunt",
            insert_after="You never write code, tests, or patches yourself.",
            insert_text=PROMPT_PROTOCOL.replace("agent and dispatcher call", "agent call").strip(
                "\n"
            ),
        )
    )


def build_skills(out: Path) -> None:
    target = out / "skills"
    target.mkdir(parents=True, exist_ok=True)
    for name in SKILLS:
        src = REPO / "skills" / name
        dst = target / name
        if dst.exists():
            shutil.rmtree(dst)
        shutil.copytree(src, dst)
        skill = dst / "SKILL.md"
        skill.write_text(port_document(skill.read_text(), host_note=SKILL_HOST_NOTE.lstrip("\n")))


# --- install / check --------------------------------------------------------

def layout(root: Path) -> list[tuple[Path, Path]]:
    """(built_dir, install_dir) pairs for an install root."""
    return [
        (USER_AGENT_DIR / "agents", root / "agents"),
        (USER_AGENT_DIR / "prompts", root / "prompts"),
        (USER_SKILLS_DIR, root / "skills"),
    ]


def install(built: Path, dest_root: Path, *, backup: bool = True) -> list[str]:
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    backup_dir = dest_root / ".forge-port-backup" / stamp
    changed: list[str] = []
    for src in (built / "agents", built / "prompts", built / "skills"):
        for item in sorted(src.rglob("*")):
            if item.is_dir():
                continue
            rel = item.relative_to(built)
            target = dest_root / rel
            if target.exists() and not filecmp.cmp(item, target, shallow=False):
                if backup:
                    kept = backup_dir / rel
                    kept.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(target, kept)
                changed.append(str(rel))
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(item, target)
    if changed and backup:
        print(f"backups: {backup_dir}")
    return changed


def check(built: Path, dest_root: Path) -> list[str]:
    drift: list[str] = []
    for item in sorted(built.rglob("*")):
        if item.is_dir():
            continue
        rel = item.relative_to(built)
        target = dest_root / rel
        if not target.exists():
            drift.append(f"missing: {rel}")
        elif not filecmp.cmp(item, target, shallow=False):
            drift.append(f"differs: {rel}")
    return drift


def retire_project(project: Path) -> list[str]:
    """Move a project's shadow copies aside so the user-level install applies."""
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    backup = project / f".forge-retired-{stamp}"
    moved: list[str] = []
    for rel in [".pi/agents", ".pi/prompts"]:
        src = project / rel
        if src.exists():
            dst = backup / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(src), str(dst))
            moved.append(rel)
    for name in SKILLS:
        src = project / ".agents" / "skills" / name
        if src.exists():
            dst = backup / ".agents/skills" / name
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(src), str(dst))
            moved.append(f".agents/skills/{name}")
    if moved:
        print(f"moved aside to {backup}")
    return moved


# --- cli --------------------------------------------------------------------

def main(argv: list[str]) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("command", choices=["build", "check", "install", "install-project", "retire-project"])
    p.add_argument("target", type=Path, nargs="?", help="project dir for *-project commands")
    p.add_argument("--out", type=Path, default=REPO / "build" / "pi", help="build output dir")
    p.add_argument("--dest", type=Path, default=USER_AGENT_DIR, help="install root for install/check")
    p.add_argument("--no-backup", action="store_true")
    args = p.parse_args(argv)

    built = args.out
    built.mkdir(parents=True, exist_ok=True)
    build_agents(built)
    build_prompts(built)
    build_skills(built)
    n = len([f for f in built.rglob("*") if f.is_file()])
    print(f"built {n} files -> {built}")

    if args.command == "build":
        return 0
    if args.command == "check":
        drift = check(built, args.dest)
        for line in drift:
            print(line)
        print(f"{len(drift)} drifted file(s) vs {args.dest}")
        return 1 if drift else 0
    if args.command == "install":
        changed = install(built, args.dest, backup=not args.no_backup)
        print(f"installed to {args.dest} ({len(changed)} updated)")
        for line in changed:
            print(f"  {line}")
        return 0
    if args.target is None:
        p.error(f"{args.command} needs a project dir")
    project = args.target.resolve()
    if not project.is_dir():
        p.error(f"not a directory: {project}")
    if args.command == "install-project":
        changed = install(built, project / ".pi", backup=not args.no_backup)
        skills_dst = project / ".agents" / "skills"
        for item in sorted((built / "skills").iterdir()):
            dst = skills_dst / item.name
            if dst.exists():
                shutil.rmtree(dst)
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copytree(item, dst)
        print(f"installed project override in {project} ({len(changed)} updated)")
        return 0
    moved = retire_project(project)
    print(f"retired {len(moved)} shadow path(s) in {project}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
