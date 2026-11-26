# Install — GitHub Copilot

> **Unreleased.** The Node-driver pipeline lives on the `forge-v2/*` branches and is not in a
> release. What you install today is the prose pipeline — see the [README](../../README.md).

Files go under `.github/` in your project. Copilot has no executor template: `commands/forge.md`,
copied in as an agent, carries the whole host contract in its appendix.

```
.github/
  agents/
    coder.md
    docs-writer.md
    forge.md            ← commands/forge.md, copied here as the agent
    planner.md
    qa-reviewer.md
    researcher.md
    test-writer.md
  prompts/
    forge.prompt.md
  skills/
    interview-me/
      SKILL.md
    design-doc/
      SKILL.md
    explore-space/
      SKILL.md
  scripts/
    forge-driver.mjs
    prompts/
      ... (same set as the Claude tree)
  bootstrap.md          ← fill this in first
```

Then:

1. Open `bootstrap.md` with your LLM and fill in the five project-level placeholders. The guide
   walks through each one and says what to remove if a concept does not apply. Replace
   `{driver-script}` with the `.github/scripts/` path, not the checkout path.
2. Check the `model:` in each agent's frontmatter against what your provider offers: planner on a
   deep-thinking model; coder, qa-reviewer, test-writer and docs-writer on a smart model; researcher
   on a fast or cheap one.
3. `node scripts/forge-driver.mjs doctor` must answer `status: ok`.
4. Run `/forge`.

## Limits on this host

- `skills/curate-learnings` is Claude-only: it measures usage from Claude Code session transcripts
  (`~/.claude/projects/<slug>/*.jsonl`). Under Copilot it finds no transcripts, reports "no evidence
  available", and proposes no evictions.
- There is no `Task` tool of the same shape; the host must be able to name and dispatch a subagent.
  If dispatch answers "unknown agent", the install did not copy the definitions — the driver never
  invents a name.

Back to [README](../../README.md).
