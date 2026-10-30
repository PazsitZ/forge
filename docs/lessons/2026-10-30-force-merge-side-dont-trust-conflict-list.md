# Force the side you want; auto-merge silently blends the rest

Date: 2026-10-30
Context: `script-drive-orchestrator` rebased onto `master` (step 0 of orchestrator v2)

## What happened

The resolution rule was "master wins `agents/`, branch keeps control flow". After resolving the
reported conflicts, `git diff master -- agents/` was checked — and `agents/planner.md` had
**auto-merged without a conflict**, silently blending the branch's stale 3-month-old planner edit
into master's newer one. Nothing flagged it. Had I trusted the conflict list, the branch would have
shipped a planner matching neither side, and AC-P0-1 (`git diff master -- agents/` empty apart from
the `dispatcher.md` deletion) would have failed later for a reason nobody could name.

## Rule

When a path must match **one side wholesale**, do not resolve it conflict-by-conflict. Take the
side explicitly, then prove it:

```sh
git checkout master -- agents/ .gitignore   # force, whether or not git reported a conflict
git diff --cached master -- agents/         # must show ONLY the intended delta
```

`git status`'s conflict list is a list of what git could not decide — not a list of what changed.

## Related

- Same class as [gitignored docs swallow shipped examples](2026-08-06-gitignored-docs-swallow-shipped-examples.md):
  a silent default produced a wrong tree, and only an explicit diff exposed it.
- Verify a design doc's git claims before acting on them: it said "16 commits on master", actual 18.
