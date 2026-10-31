# Read what an agent declared, not what looks like a problem

Date: 2026-10-31

A validator treated *any* bullet containing a `file:line` reference in a review as an open finding.
The reviewer's `**notes for test-writer**` block is full of such references in reviews whose
`overall` is `clean`. Result: a clean review reported "3 finding(s) open", the auto policy sent the
work back to the coder, and the coder — forbidden from editing `tests/` — honestly answered
`files_touched: []`, which the coder validator then reported as an empty change. Three correct
components, one wrong premise, and no exception anywhere.

Heuristic scanners written against "what a problem looks like" fire on the surface shape of prose
that is *about* problems. Fix: parse the structure the producer declared (per-file section →
`status:` → bullets inside `**issues**`), and keep the loose heuristic only as a fallback for when
the declared summary contradicts itself — in the direction that over-reports, never the one that
drops findings.

Rule: when grading an artifact written to a format, gate on the fields the format declares. A
heuristic over the text may add a problem, may never be the sole source of one.
