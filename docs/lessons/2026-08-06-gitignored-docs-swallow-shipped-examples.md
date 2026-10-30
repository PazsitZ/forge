---
name: gitignored-docs-swallow-shipped-examples
date: 2026-08-06
type: observation
---

# Content meant to ship must not live under a gitignored path

**Rule:** before adding an example, template or fixture that other people are supposed to receive,
check `git check-ignore` on its path. In this repo `/docs` is ignored wholesale, so anything placed
under `docs/` is a private working file no matter what a commit message says about it.

**Why:** commit `d9923c9` says "added the example of lessons", and `docs/lessons/` is empty — the
files were written, ignored, and never tracked. Nothing failed loudly. The claim survived in the
changelog while the artifact did not, which is the failure mode that is hardest to notice later.

**How to apply:** distributable examples go in a tracked path (`examples/`), and the live store the
example describes stays private under `docs/`. After writing anything intended for distribution,
confirm it appears in `git status` before reporting it as added.
