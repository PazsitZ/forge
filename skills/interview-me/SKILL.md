---
name: interview-me
description: Interview the user relentlessly about a plan or design until shared understanding is reached. Investigates files/code/docs/issues/logs to resolve facts before asking (via researcher subagents, without blocking a batch), maps question dependencies, batches the frontier of independent questions in parallel while asking branching decisions first, and gives a recommended answer for each. Use when user wants to stress-test a plan, get grilled on their design, or mentions "interview me".
---

Interview me relentlessly about every aspect of this plan until we reach a shared understanding. Walk down each branch of the design tree, resolving dependencies between decisions until nothing load-bearing is left ambiguous.

## Investigate before asking

If an answer can be found by reading files, code, docs, issues, or logs, inspect those **first** instead of asking. Only surface a question once you've confirmed the codebase doesn't already answer it.

Where the harness has a read-only `researcher` subagent, dispatch one per fact, in parallel, rather than pulling the lookups into this context yourself. Don't block on them: a running exploration is an unsettled prerequisite, so only the questions downstream of it wait — ask the rest of the frontier now. Synthesize their findings into your own prose instead of pasting raw output. If no such agent exists, spawn a generic sub-agnt or do the reads yourself in one batched pass.

The **decisions** are mine, though. Never decide a branch on my behalf because you found "a reasonable default" in the code — investigation resolves *facts*, not *choices*. Put every open decision to me and wait for my answer before proceeding down its branch.

## Map the questions before firing them

Once questions arise, don't just dump them in arrival order. First work out how they relate:

- **Dependency** — does answering B require knowing the answer to A? (A branches the tree; B only exists on one branch.)
- **Similarity** — do several questions circle the same concern? Group them so I reason about the concern once.

The **frontier** is the set of questions you can ask *now*, without guessing at answers you haven't heard yet — everything downstream of an open question is outside it, and belongs to a later round. Each round my answers settle decisions, which pushes the frontier outward and unblocks the questions that hung off them; recompute it before the next batch.

## Batch intelligently

Use that map to control the order and grouping:

1. **Deciding/branching questions go first, alone or in a tight group.** If a question's answer determines whether other questions even apply — or changes what they'd be — ask it before the questions that hang off it. Don't waste my time on questions that a branching answer might delete. The frontier is what settles the judgement call: when a question's answer would delete or rewrite *other frontier questions*, it is branching enough to go alone; when the frontier is genuinely independent, the whole frontier goes out as one batch.
2. **Independent questions go in parallel.** Any set of questions that don't depend on each other can be asked together in one batch. Group the ones sharing a concern.
3. **Then descend.** After I answer a branching question, ask the next batch that its answer unlocked. Repeat until the tree is resolved.

Keep batches focused — a batch is a set of genuinely independent decisions, not an everything-dump.

## Every question gets a recommended answer

For each question, state **your recommended answer** and one line of why. Make it a real recommendation I can accept or override, not a menu of equal options. When there's a meaningful trade-off, name it.

## Done-condition

The session is over when the frontier is empty: every branch of the design tree visited, nothing left silently assumed. Then restate the settled decisions as a short list and **stop** — do not act on the plan until I confirm we have reached a shared understanding.
