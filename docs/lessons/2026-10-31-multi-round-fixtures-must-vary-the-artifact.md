# A multi-round test fixture must vary the artifact each round

**Date:** 2026-10-31 · **Context:** `tests/scripts/acceptance/phase-3.test.mjs`, ledger budgets

## Symptom

A test that drives two rounds of the same loop failed on the second round with an unrelated-looking
rejection:

```
qa-reviewer.md is unchanged since the previous round — it is the artifact the last invocation already consumed
```

The assertion being tested was a ledger counter, so the failure read like the budget logic was broken.
It wasn't: the driver refused the handoff before routing.

## Cause

The driver rejects a handoff whose content is byte-identical to the one it already consumed, because
in production that means the agent was re-run and wrote nothing new (a stale file from the previous
round would otherwise be routed as fresh work). A test helper that writes the same fixture text twice
in a row hits exactly that protection.

The rejection is correct behavior. The fixture was the bug — and it reports as a routing failure, one
step away from where the mistake is.

## Rule

When a test drives the same stage more than once, make each round's artifact content distinct — a
`why`/reason field carrying the round label is enough, since the fingerprint covers handoff body text.
Same for any fixture exercising a change-detection guard: the guard fires on the fixture before it
ever reaches the behavior under test.

Diagnostic shortcut: if a multi-round test fails on round two with a complaint about *unchanged*
input, suspect the fixture's second copy, not the loop logic.
