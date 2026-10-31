# New strings go in `contract.mjs`, not in the module that needs them

**Date:** 2026-10-31 · **Context:** `scripts/forge/log.mjs`, `scripts/forge/run.mjs`, `p0_contract_single_source`

## Symptom

The purity test failed after adding the event trail and the `status` verb:

```
scripts/forge/log.mjs: 'gate'
scripts/forge/log.mjs: 'resume'
scripts/forge/run.mjs: 'state'
```

None of those looked like vocabulary the test meant to police — `'gate'` and `'state'` are field
names, and `'resume'` was `MODE.RESUME`'s value re-appearing in a trail line.

## Cause

The P0 check flags any string literal in `scripts/forge/*.mjs` that duplicates a value exported from
`contract.mjs`, with the entry point's CLI verbs as the only exemption. So the moment contract grows a
value — a gate id, a run-file name, a verb, a field key — every other module that spells it becomes
drift, including in contexts the new code did not think of as "contract vocabulary".

Reusing `MODE.RESUME` for the trail's `verb` field made the collision inevitable: the same string is
now both a mode and a verb, and only one of them had a contract home.

## Rule

When adding a module or a field in `scripts/forge/`, put every literal in `contract.mjs` first and
import it — including event-field keys and CLI verb names. If one string plays two roles, define both
names in contract (`VERB.RESUME`, `MODE.RESUME`) and derive one from the other, rather than letting a
module borrow the other role's value.

Run `node --test tests/scripts/acceptance/phase-0.test.mjs` before the full suite when touching
`scripts/forge/`: `p0_contract_single_source` fails fast on this and names the exact file and string.
