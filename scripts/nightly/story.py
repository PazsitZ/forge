#!/usr/bin/env python3
"""Front-matter access for nightly story files.

Keeps YAML handling out of nightly-forge.sh, which has no business parsing it,
and avoids a PyYAML dependency: the story schema is flat `key: value` lines, so
a hand-rolled reader is both sufficient and one less thing to install on the Pi.

    story.py list  <dir>                     TSV of pending stories, run order
    story.py get   <file> <key>              one front-matter value
    story.py stamp <file> key=value [...]    rewrite front-matter in place
"""

from __future__ import annotations

import sys
from pathlib import Path

DELIM = "---"

# Order matters: this is the order fields are written back in a stamped file.
FIELD_ORDER = [
    "id", "title", "priority", "status",
    "branch", "run", "verdict", "started", "finished",
]


def split_front_matter(text: str) -> tuple[list[str], str]:
    """Return (front-matter lines, body). Empty front matter if absent."""
    lines = text.splitlines()
    if not lines or lines[0].strip() != DELIM:
        return [], text
    for i in range(1, len(lines)):
        if lines[i].strip() == DELIM:
            return lines[1:i], "\n".join(lines[i + 1:])
    return [], text


def parse(fm_lines: list[str]) -> dict[str, str]:
    out: dict[str, str] = {}
    for raw in fm_lines:
        line = raw.strip()
        if not line or line.startswith("#") or ":" not in line:
            continue
        key, _, value = line.partition(":")
        # Strip trailing `# comment`, which the template uses to annotate fields.
        value = value.split("#", 1)[0].strip() if "#" in value else value.strip()
        out[key.strip()] = value.strip().strip("'\"")
    return out


def read(path: Path) -> dict[str, str]:
    fm, _ = split_front_matter(path.read_text(encoding="utf-8"))
    return parse(fm)


def stamp(path: Path, updates: dict[str, str]) -> None:
    text = path.read_text(encoding="utf-8")
    fm_lines, body = split_front_matter(text)
    fields = parse(fm_lines)
    fields.update(updates)

    ordered = [k for k in FIELD_ORDER if k in fields]
    ordered += [k for k in fields if k not in FIELD_ORDER]
    width = max((len(k) for k in ordered), default=0) + 1

    rendered = [f"{(k + ':').ljust(width)} {fields[k]}".rstrip() for k in ordered]
    path.write_text(
        f"{DELIM}\n" + "\n".join(rendered) + f"\n{DELIM}\n" + body,
        encoding="utf-8",
    )


def pending(directory: Path) -> list[tuple[int, str, Path, str, str]]:
    """Pending stories as (priority, filename, path, id, title), in run order."""
    rows = []
    for path in sorted(directory.glob("*.md")):
        if path.name.startswith(("_", ".")):
            continue
        try:
            fields = read(path)
        except OSError as exc:
            print(f"story.py: cannot read {path}: {exc}", file=sys.stderr)
            continue

        # A story is defined by its front-matter, not by living in this folder:
        # README.md and any other prose here must not be mistaken for work.
        if "id" not in fields:
            continue

        if fields.get("status", "pending") != "pending":
            continue

        story_id = fields["id"]
        if story_id != path.stem:
            print(
                f"story.py: {path.name}: id '{story_id}' does not match filename "
                f"stem '{path.stem}' — using the filename",
                file=sys.stderr,
            )
            story_id = path.stem

        try:
            priority = int(fields.get("priority", "999"))
        except ValueError:
            priority = 999

        rows.append((priority, path.name, path, story_id, fields.get("title", "")))

    rows.sort(key=lambda r: (r[0], r[1]))
    return rows


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print(__doc__, file=sys.stderr)
        return 2

    cmd, args = argv[1], argv[2:]

    if cmd == "list":
        for _prio, _name, path, story_id, title in pending(Path(args[0])):
            print(f"{path}\t{story_id}\t{title}")
        return 0

    if cmd == "get":
        print(read(Path(args[0])).get(args[1], ""))
        return 0

    if cmd == "stamp":
        updates = dict(kv.split("=", 1) for kv in args[1:] if "=" in kv)
        stamp(Path(args[0]), updates)
        return 0

    print(f"story.py: unknown command '{cmd}'", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
