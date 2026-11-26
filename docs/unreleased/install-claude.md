# Install — Claude Code

> **Unreleased.** The Node-driver pipeline lives on the `forge-v2/*` branches and is not in a
> release. What you install today is the prose pipeline — see the [README](../../README.md).

Files go under `.claude/` in your project.

```
.claude/
  agents/
    coder.md
    docs-writer.md
    planner.md
    qa-reviewer.md
    researcher.md
    test-writer.md
  commands/
   forge.md
  scripts/
    forge-driver.mjs
    forge.json
    forge/
      contract.mjs machine.mjs run.mjs policy-human.mjs policy-auto.mjs
      config.mjs doctor.mjs ledger.mjs log.mjs validators.mjs gates.mjs
      state.mjs handoff.mjs interpret.mjs render.mjs paths.mjs util.mjs
    prompts/
      planner-idea-first.md
      planner-doc-first.md
      planner-escalation.md
      planner-revise.md
      coder-implement.md
      coder-clarify.md
      coder-fix-review.md
      coder-fix-user.md
      coder-fix-testbug.md
      qa-reviewer.md
      test-writer.md
      docs-writer.md
      executors/
        claude.md
  skills/
   interview-me/
    SKILL.md
   design-doc/
    SKILL.md
   explore-space/
    SKILL.md
   curate-learnings/
    SKILL.md
    references/
    scripts/
  bootstrap.md          ← fill this in first
```

Or, from a checkout of this repository:

```bash
cp -R <source>/scripts/forge-driver.mjs <source>/scripts/forge \
      <source>/scripts/prompts <source>/scripts/forge.json .claude/scripts/
cp -R <source>/hooks .claude/hooks          # unattended runs only
cp -R <source>/agents <source>/commands <source>/skills .claude/
```

Copy every file in `scripts/forge/` — the driver loads all of them at start, so a partial copy
fails before it can report anything. The directory shape must be preserved: the modules import each
other by relative path.

Then:

1. Open `bootstrap.md` with your LLM and fill in the five project-level placeholders. The guide
   walks through each one and says what to remove if a concept does not apply.
2. Check the `model:` in each agent's frontmatter against what your provider offers. Follow the
   grades:

   | Agent | Model grade |
   |-------|-------------|
   | planner | deep thinking model |
   | coder, qa-reviewer, test-writer, docs-writer | smart model |
   | researcher | fast / cheap model |

3. `node scripts/forge-driver.mjs doctor` must answer `status: ok`.
4. Run `/forge` inside Claude Code.

Back to [README](../../README.md).
