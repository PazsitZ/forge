# Documentation sync and design-doc closure

> **Unreleased.** The Node-driver pipeline lives on the `forge-v2/*` branches and is not in a
> release. What you install today is the prose pipeline — see the [README](../../README.md).

The docs-writer's two jobs beyond the changelog. Reference detail for
[README § How a run goes](../../README.md); the binding rules live in
[`agents/docs-writer.md`](../../agents/docs-writer.md).

## Living documentation sync

The docs-writer does not stop at the changelog. It builds a keyword set from the plan and the
coder's handoff log, dispatches researchers over `{living-docs-dir}` to find documents the change
affects — `*-documentation*` files, `todo/` backlogs, architecture and usage guides — and grades
each candidate before touching it:

| Grade | Action |
|-------|--------|
| `sure` | Related and demonstrably stale — apply a surgical edit |
| `unsure` | Related but the correct wording or scope is a judgment call — leave it, ask you |
| `dont-know` | Cannot tell if it is related — leave it, ask you |

Append-only history is never touched: `{docs-dir}/changes`, `{workflow-dir}` run directories, dated
archive files, and `{docs-dir}/lessons/`. Todo entries are marked done, never deleted.

Every modification is recorded with file paths and pre-edit line ranges in
`{workflow-dir}/run-{ts}/docs-updates.md` — written on every run, including runs that changed no
documentation.

Under `--policy auto` these updates are skipped and left listed in the run directory for a human to
apply.

## Design-doc closure

When a run started from a design doc (`/forge {docs-dir}/todo/my-feature.md`), the planner records
that path as `source_doc` and the docs-writer closes it out at the end. It checks the document's
decisions, affected files, `[BLOCKING]` and `[VERIFY]` items, and the test result against what the
run actually delivered:

- **All delivered** → frontmatter gets `status: final` and a `completed:` date. If
  `{docs-dir}/archive` exists, the document moves there; if not, it stays put — the directory is
  never created for you.
- **Partly delivered** → nothing is touched. The outstanding items are listed in
  `docs-updates.md`. A large design doc consumed by several runs stays open on purpose.
- **Ambiguous** → surfaced to you at the docs gate rather than decided.

The document body is never rewritten and no frontmatter key other than `status` and `completed` is
changed — a design doc records what was decided, not what was built.
