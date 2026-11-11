# A recovery command must be run verbatim, not written

Date: 2026-11-12

The v1-state refusal in `scripts/forge/state.mjs` tells the operator what to do:

> move or delete `<run>/.forge-state.json`, then run
> `node scripts/forge-driver.mjs start "<run dir>"` — resume rebuilds the state from the artifacts
> already in the run directory

Run verbatim, that command answers `{"action":"error","error":"start requires --args \"<value>\""}`.
The form the parser accepts is `start --args "<run dir>" --root <project>`, and it does exactly what
the message promises — `{"verb":"resume","event":"resumed","found":"artifacts","stage":"coder"}`,
gate rebuilt. The advice was right; the command was wrong.

No test could see it. The payload was asserted field by field (`found_version`, `required_version`,
`escape` present) and the resume path was tested through its own scenario — nobody ever *ran* the
string inside the error message.

Rule: **any command string a program emits for a human to run is an interface, and it gets executed
at least once before it ships** — copy-pasted, unedited, into a shell, in the broken state it is
meant to fix. Same applies to `next_command` in `status` output and to command lines in docs and
bootstrap files. Assertions on presence check that a string exists; only execution checks that it
works.

Cheapest form of the test: take the emitted string, run it, assert the action it returns is not an
error about its own arguments.
