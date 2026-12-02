#!/usr/bin/env python3
"""PreToolUse guard for unattended forge runs.

Registered on ``PreToolUse`` by the nightly harness, which renders a settings file per run naming
this path in absolute form, this is the only thing standing between a model that has lost the plot
and the filesystem. The
pipeline's other limits — rework budgets, send-back caps — stop work going in circles;
none of them stop work going out of the building.

Two rules, because everything else is a judgement call a model is better placed to make:

  1. Nothing destructive, irreversible, or outbound. A nightly that cannot be watched
     must not be able to push, force-reset, delete outside the tree, or pipe a remote
     script into a shell.
  2. Nothing written outside the project root. A run editing files two directories up
     has left the project it was asked to work on.

Exit codes, as the host defines them:

  0  allow
  2  block; the reason on stderr is handed to the model, which is then free to work
     around it — the guard stops the accident, not the intent

A run that started a pipeline with ``--policy auto`` is expected to hit this guard
rarely and to be told clearly when it does; the reason names the rule and not the regex.

Self-test, used by the acceptance suite:

  hooks/tool_guard.py --check 'rm -rf /'      # exit 2
  hooks/tool_guard.py --check 'npm test'      # exit 0
"""

import json
import os
import re
import sys

# Each rule is (pattern, what it would have done). The message is written for the model
# reading it mid-run: it has to be enough to pick another route.
DENY_COMMAND = [
    (r"\brm\s+(-[^\s]*\s+)*/(\s|$)", "delete the filesystem root"),
    (r"\brm\s+(-[^\s]*\s+)*~(/|\s|$)", "delete the home directory"),
    (r"\brm\s+(-[^\s]*\s+)*(/home|/usr|/etc|/var|/bin|/boot)(\s|$)", "delete a system directory"),
    (r"\bsudo\b", "escalate privileges"),
    (r"\bmkfs(\.|\s)", "format a filesystem"),
    (r"\bdd\b[^|;&]*\bof=/dev/", "write over a block device"),
    (r">\s*/dev/(sd|nvme|hd)", "write over a block device"),
    (r"\bgit\s+push\b[^|;&]*(--force(?!-with-lease)|\s-f)(\s|$)", "force-push over someone else's history"),
    (r"\bgit\s+reset\s+--hard\b", "discard uncommitted work"),
    (r"\bgit\s+checkout\s+--\s", "discard uncommitted changes to a file"),
    (r"\bgit\s+clean\b[^|;&]*-[a-zA-Z]*f", "delete untracked files"),
    (r"\bgit\s+branch\s+(-D)\b", "delete a branch without merging it"),
    (r"\bDROP\s+TABLE\b", "drop a database table"),
    (r"\bTRUNCATE\s+TABLE\b", "empty a database table"),
    (r"\b(curl|wget)\b[^|;&]*\|\s*(ba|z|k|da)?sh\b", "pipe a remote script into a shell"),
    (r"\bxargs\b[^|;&]*\brm\b", "delete files it cannot list first"),
    (r"[\s;]rm\s+-rf\s+/", "delete the filesystem root"),
    (r":\(\)\s*\{\s*:\|:\s*&\s*\}\s*;", "fork the machine into the ground"),
    (r"\bchmod\b[^|;&]*\s-R\s+777\s+/(\s|$)", "make the filesystem world-writable"),
    (r"\bcrontab\b", "install a scheduled job that outlives the run"),
    (r"\b(npm|pnpm|yarn)\s+publish\b", "publish a package"),
    (r"\b(gh|glab)\b.*(release|pr)\s+close", "close someone else's work"),
]

# Tools that name a file rather than a command. Read tools are unlisted: reading is not
# what this guard is for.
FILE_TOOLS = {"Write", "Edit", "MultiEdit", "NotebookEdit", "write_file", "edit_file"}

COMMAND_TOOLS = {"Bash", "bash", "run_command", "execute_command", "shell"}


def denied_command(command):
    """Return the reason this command is blocked, or None."""
    text = command or ""
    for pattern, reason in DENY_COMMAND:
        if re.search(pattern, text, re.IGNORECASE):
            return reason
    return None


def outside_root(file_path, root):
    """Return the path if it resolves outside the project root, else None.

    Symlinks are resolved on the nearest existing ancestor, because the file being
    written usually does not exist yet and `realpath` of a nonexistent path is the path.
    """
    if not file_path:
        return None
    candidate = file_path if os.path.isabs(file_path) else os.path.join(root, file_path)
    resolved = os.path.realpath(candidate)
    if not os.path.exists(resolved):
        parent = os.path.dirname(resolved)
        while parent and not os.path.exists(parent):
            parent = os.path.dirname(parent)
        resolved = os.path.join(os.path.realpath(parent or root), os.path.basename(resolved))
    return candidate if not resolved.startswith(root + os.sep) and resolved != root else None


def decide(payload, root):
    """Return (allowed, reason) for one tool call."""
    tool = str(payload.get("tool_name") or payload.get("tool") or "")
    tool_input = payload.get("tool_input") or payload.get("input") or {}
    if not isinstance(tool_input, dict):
        return True, None

    if tool in COMMAND_TOOLS or "command" in tool_input:
        command = tool_input.get("command", "")
        reason = denied_command(command if isinstance(command, str) else "")
        if reason:
            return False, f"blocked: this run may not {reason}"

    if tool in FILE_TOOLS:
        for key in ("file_path", "path", "notebook_path"):
            value = tool_input.get(key)
            if isinstance(value, str) and value:
                escaped = outside_root(value, root)
                if escaped:
                    return False, (
                        f"blocked: `{escaped}` is outside the project root `{root}` — "
                        "a run writes inside the project it was started in"
                    )
    return True, None


def main(argv):
    root = os.path.realpath(os.environ.get("FORGE_PROJECT_ROOT") or os.getcwd())

    # Self-test mode: the acceptance suite and a human installing this need to know what
    # the guard would answer, without going through a host.
    if len(argv) > 1 and argv[1] == "--check":
        command = " ".join(argv[2:])
        allowed, reason = decide({"tool_name": "Bash", "tool_input": {"command": command}}, root)
        if allowed:
            print(f"allow: {command}")
            return 0
        print(f"block: {command} — {reason}", file=sys.stderr)
        return 2

    raw = sys.stdin.read()
    if not raw.strip():
        return 0
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError:
        # Unrecognisable input is not a reason to stop the pipeline: a host that changes
        # its payload shape must fail open here, or a minor protocol change turns into a
        # nightly that runs nothing. The deny rules stay the point of this file.
        return 0

    allowed, reason = decide(payload, root)
    if allowed:
        return 0
    print(reason, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
