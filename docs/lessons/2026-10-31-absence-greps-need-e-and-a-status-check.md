# A multi-pattern grep needs `-e`, and can pass because it never ran

**Date:** 2026-10-31 · **Context:** `AC-P4-10`, `tests/scripts/acceptance/phase-4.test.mjs` — "no live surface references `gate.sh`"

## Symptom

The cleanup check was written as:

```js
const hits = spawnSync('grep', ['-rl', ...banned, dir], { encoding: 'utf8' }).stdout.trim();
```

and it passed. It also passed when `scripts/nightly/nightly-forge.sh` still called the retired script.

## Cause

Three faults stacked, all silent:

- `grep -rl pat1 pat2 dir` reads the second pattern as another **file**, so only `pat1` was ever searched.
  Multi-pattern needs `-e pat1 -e pat2`, or one `-E` alternation.
- An unescaped `.` in `gate.sh` matched `gate_sh`, and matched prose like "gate shown" — so the same test
  could fail for content that was not the file.
- `spawnSync` reports a failed grep in `status`, not in an exception, and the assertion looked only at
  `stdout`. A grep that never matched anything, and a grep that never ran, look identical.

A "nothing references the old name" assertion is the weakest kind: it passes when the search is broken.

## Rule

For any test that asserts **absence** by grepping: build the command with `-e` per pattern (or one escaped
`-E` alternation), assert the command's own status is 0 or 1 rather than assuming it ran, and prove the
check can fail by pointing the same helper at a file where the banned name *does* appear — or keep a paired
`match` assertion for a string that must be there.

Same shape applies to `grep -c`-style "zero results" checks and to `assert.ok(!out.includes(...))` over a
command whose output may be empty because the command died.
