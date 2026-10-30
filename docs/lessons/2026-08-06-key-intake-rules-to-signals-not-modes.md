# Key intake rules to signals, not modes

**Date:** 2026-08-06

## What happened

Hardening the planner's doc-first mode (Mode B) for design-doc input, I drafted the intake
contract as a property of the *mode*: "in Mode B, check frontmatter `status`, settle `[BLOCKING]`
items, treat §2 Decisions as binding, map §3 to `## Scope`." The user caught it mid-turn — Mode B
also accepts a hand-written plan with no frontmatter and no numbered sections, and it had to keep
working identically for that input.

## The rule

When adding a contract for a structured input format to a path that also accepts unstructured
input, key every rule to **a signal present in the document**, not to the mode or entry point.
State the degradation explicitly: a signal that is absent fires nothing, and the path behaves as
it did before.

The tell is a rule that begins "in mode X, ..." when mode X's input is described as "a document"
rather than "a document in format F". Check what the loosest legal input looks like before
writing the contract — here, `docs/todo/script-version_strict-gating.md`, 25 lines of free-form
notes, was the existing counter-example sitting in the repo.

## Why it matters

Mode-keyed rules turn an accepting path into a validating one without anyone deciding to. The
failure is silent: the agent reads a hand-written plan, finds no §2 Decisions, and either invents
structure to satisfy the contract or escalates on an absence that was never an error.

A conditional rule also needs a regression check aimed at the *absent* case — asserting the
unstructured input still plans cleanly, not just that the structured input gained the new
behavior.
