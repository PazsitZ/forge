---
name: explore-space
description: >
  Widen the option space for a vague or entirely new idea before committing to a
  design. Tree-of-Thoughts-lite: writes an evaluation rubric first, then generates
  approaches through three persona passes (pragmatist, architect, contrarian),
  prunes to a scored top-3, and presents a shortlist for the user to pick, mix,
  or reject. Invoked by design-doc when vagueness triggers fire, or standalone
  for "explore the idea", "what are our options", "think through the space".
  Produces no decision, no implementation.
---

# Explore Space

Turn one vague idea into a wide, genuinely-diverse option space, then narrow it
to a shortlist the user chooses from with evidence. The output feeds
design-doc Step 2 (interview) or a planner options block — it never decides.

**Why this exists:** a single reasoning pass anchors on the first plausible
approach and then compares minor variants of it. Interviewing the user cannot
fix that — they can only pick from what was surfaced. Personas force
approaches from different regions of the solution space.

**Never implements.** Ends at the shortlist + handoff.

## When to run

Run only when at least one vagueness trigger fires — a concrete task never
pays exploration cost:

- task text names no file, symbol, or existing module
- researcher returns `none found` for the feature area (no established pattern)
- new subsystem or new dependency class in scope
- the interview would face 3+ interdependent forks (explore before asking)
- user wording: "thinking about", "maybe", "what if", "explore the idea"

## Input

- The idea, verbatim.
- Researcher findings about the codebase, if available (in design-doc flow,
  Step 1 ran first — reuse that output, do not re-dispatch).

## Step 1 — Rubric before approaches

Write the evaluation rubric **before generating any approach**. Criteria come
from the task and constraints, not from the proposals — this is the part of
ToT's meta-judge that survives without a separate agent.

Write 4–6 criteria. Default set, adapted to the task:

| Criterion | The question it answers |
|---|---|
| Feasibility | Can we build this with what the codebase already has? |
| Fit | Does it follow established patterns here, or fight them? |
| Complexity | What does it cost to build and to keep running? |
| Reversibility | Can we back out later, or does it weld doors shut? |
| Goal coverage | Does it solve the stated problem or an adjacent one? |

Save rubric + one line per criterion explaining why it matters for *this* task
to `{workflow-dir}/explore-{ts}/rubric.md`.

## Step 2 — Three persona passes, 4 approaches each

Generate 12 approaches inline, one persona at a time. Personas replace parallel
explorer agents: contexts are not isolated, so anchoring is the enemy —
follow the order and rules exactly.

| Persona | Sampling role | Instruction core |
|---|---|---|
| **Pragmatist** | high-probability region | Boring options that fit today's codebase; highest confidence it ships |
| **Architect** | structural region | Vary architecture, boundaries, data ownership; assume 10× scale or new consumers |
| **Contrarian** | tail of the distribution | Invert the assumptions the first two passes made; if all say "service X owns it", ask what if nothing does |

Per-pass rules:

1. Re-read the idea verbatim before each pass; the idea is the input, the
   previous passes are not.
2. 4 approaches per pass, each genuinely different — not knob-turns of one idea.
3. The Contrarian pass must explicitly name the assumption it inverts, and
   must not repeat the region of the first 8.
4. No criticism and no selection during generation. Generate all 12 first.

Per-approach shape (compact — one screen max):

```markdown
### {Name}
**summary:** <2–3 sentences>
**key decisions:** <the 2–3 forks this approach takes>
**trade-offs:** <what it buys vs. what it costs>
**probability:** <0.0–1.0 — honest confidence this is the right shape>
**complexity:** low | medium | high
**main risk:** <the most likely way this fails>
```

## Step 3 — Diversity check and prune to top-3

Only now re-read the rubric and start judging.

1. **Merge near-duplicates.** Same core insight + same key decisions = one
   approach; record the merge.
2. **Score every survivor** against each rubric criterion, one evidence line
   per score — a quote from the approach, a researcher finding, or a
   `file:line`. A score with no evidence line is invalid; delete it.
3. **Select top 3** by total score. Prefer breadth across personas over three
   flavors of the Pragmatist region; if all three survivors share one persona,
   say so explicitly and justify.
4. **Reject-all escape:** if nothing survives as viable, write that — with
   why the space is empty — instead of forcing a shortlist.

Save all 12 approaches, merges, scores, and the top-3 rationale to
`{workflow-dir}/explore-{ts}/proposals.md`.

## Step 4 — Present and hand off

Present the top-3 in the standard options block (same shape as design-doc
Step 2), each with rubric total and its single strongest risk:

```
### Option A: {short name}
**approach:** <1 sentence>
**rubric:** <total>/30 · persona: <pragmatist|architect|contrarian>
**pros:** <bullets>
**cons:** <bullets>
**main risk:** <one line>

### Option B / C: <same shape>

**Recommendation:** Option [A|B|C] — <one sentence why>.
Pick one, mix elements, or reject all.
```

Wait for the user. Then hand off:

- **Pick** → the winner enters design-doc Step 2/3 as the settled direction.
- **Mix** → name which elements from which options combine, note the seam
  where they join; that seam becomes an interview question or a `## Decisions`
  entry with its rationale.
- **Reject all** → return to the caller with the rubric and the empty-space
  finding; do not invent a favorite.

Every losing approach carries forward as a `rejected:` line with its
rubric-based reason — the point of the exercise is that the decision record
shows what else was on the table.

Record in the handoff: `{workflow-dir}/explore-{ts}/rubric.md` and
`proposals.md`.

## Constraints

- No banned hedges ("need to check", "TBD", conditionals over unknown facts) —
  a fact the researcher could answer is answered before generating.
- Probability estimates are honest self-assessment, not decoration; a tail
  approach is allowed 0.05 and says so.
- Exploration adds no file paths to any plan or doc that no researcher
  confirmed.
