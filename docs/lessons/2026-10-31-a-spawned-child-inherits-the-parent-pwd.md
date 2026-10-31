# A spawned child inherits the parent's `$PWD`, so project root must come from `cwd()`

**Date:** 2026-10-31 · **Context:** `scripts/forge/config.mjs`, `tests/scripts/fake-host.mjs`

## Symptom

Config resolution used `env.PWD || env.FORGE_PROJECT_ROOT || process.cwd()` for the project root, which
reads as defensive. Under the test harness, runs written into a temporary host directory appeared in the
repository's own `docs/workflow/` instead — and `detectMode` then reported "no such file" for a story that
existed, because it resolved the path from the wrong tree.

## Cause

`child_process.spawnSync(cmd, args, { cwd: tmp })` changes the child's working directory but does not
rewrite `PWD`. The child still inherits the parent's environment, so `PWD` names the directory the test
runner started in while `process.cwd()` correctly names `tmp`. Preferring `PWD` therefore made every
spawned driver resolve project-side config — `docsDir`, `workflowDir` — against the caller, not the
project being run.

The variable is a shell convenience, not a contract: only an interactive shell keeps it in step, and any
harness, daemon or systemd unit can leave it stale.

## Rule

Derive the project root from `process.cwd()` (Python: `Path.cwd()`), never from `env.PWD`, and give the
override its own named variable (`FORGE_PROJECT_ROOT`) rather than borrowing `PWD`. Anything that turns a
relative path from user input into an absolute path resolves against that same root — here `detectMode`
needed the root passed in, since a story path and a run path are both relative to the project, not to
wherever the driver happened to be invoked from.

Related: a module that locates *its own* files must use `import.meta.url`, not `cwd()` either — that is the
same confusion pointed at the install instead of the project.
