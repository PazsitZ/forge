# `git add -A <dir>` sweeps the user's untracked files

`git add -A docs/` stages every untracked file under that directory, not just the ones this task
created. Silent, because the commit succeeds and the files simply stop showing as untracked.

## What happened

The checkout held files the user kept untracked on purpose (`docs/nightly/`, `docs/todo.md`,
`docs/pi-agentic-pipeline-guide.md`) alongside task files under the same `docs/` tree. One broad
`git add -A docs/` committed all of them in a commit whose message described only the task work.
Caught later, while checking what a second commit had swept up.

Two details made it easy to miss:

- The `??` lines vanish from `git status` after the add, which reads as "cleaned up" rather than
  "captured something".
- Ignored paths (`/docs/todo/`) error out loudly, so an add that *silently* included real files
  feels safe by contrast.

## Rule

Stage explicit paths, never `-A <dir>` when the directory can contain files this task did not
create. Where a broad add is unavoidable, verify with `git diff --cached --name-status` before
committing, and check what stopped being `??`.

## Fixing it after the fact

For local, unpushed commits: `git reset --soft HEAD~N`, then `git restore --staged <the user's
paths>` — the files return to `??` and stay untouched on disk — then re-commit with explicit paths.
Splitting the original commits cleanly is not worth the risk when they belong to one phase; one
commit that says it supersedes N is honest and simpler.

## Corollary: a pathspec commit cannot undo it

`git commit -- <paths>` reads the **worktree**, not the index. After the sweep, committing the same
paths with an explicit list looks like the way to leave them out — the files are still on disk, so git
finds no change and says `nothing to commit, working tree clean`, while the staged deletions sit there
uncommitted. Undo a sweep with `git rm --cached <paths>` then a commit with **no** pathspec.

Six of the user's notes stayed tracked this way for three commits (`9d889b9`, `85d0ea2`) until a
walkthrough record asked which paths were actually ours. Untracked again in `105cfdd`, content on disk
untouched.
