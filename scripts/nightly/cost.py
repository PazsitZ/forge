#!/usr/bin/env python3
"""cost.py — total what one story's agent sessions charged, from the host's own envelopes.

Claude prints one JSON envelope per session on stdout with `total_cost_usd`; the nightly runs
several sessions per story, so the sum has to happen somewhere. It happens here, and the shell
loop that decides to stop spending reads the number. A metered night with no arithmetic is a
metered night that discovers its bill in the morning.

Usage: cost.py <pipeline-log>   →  "1.2345", or "null" when nothing reported a cost.

`null` matters as much as a number: pi reports nothing, and a total of `0` would be read as
"this host is free" by whoever sums a week of results. Absence stays absence.

Anything in the log that is not an envelope is skipped — agent prose, hook noise, tracebacks,
and lines cut off by a timeout. Under-reporting a torn line is right here: the cap is a fuse,
not an invoice.
"""

from __future__ import annotations

import json
import sys


def total_cost(path) -> float | None:
    total, found = 0.0, False
    with open(path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.strip()
            if not line.startswith("{"):
                continue
            try:
                envelope = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(envelope, dict):
                continue
            charge = envelope.get("total_cost_usd")
            if isinstance(charge, (int, float)) and not isinstance(charge, bool):
                total += charge
                found = True
    return total if found else None


def main() -> int:
    if len(sys.argv) != 2:
        print(f"usage: {sys.argv[0]} <pipeline-log>", file=sys.stderr)
        return 2
    try:
        total = total_cost(sys.argv[1])
    except OSError as exc:
        # A missing log means the story never ran, not that it ran for free.
        print(f"cost.py: {exc}", file=sys.stderr)
        return 1
    print("null" if total is None else f"{total:.4f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
