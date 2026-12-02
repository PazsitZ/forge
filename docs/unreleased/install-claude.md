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

## Which credential an unattended run uses

`nightly-forge.sh` drives `claude` with whatever login that CLI holds. When the subscription
session expires, every story fails — but the failure is per story, inside a log read the next
morning, so a whole night can be lost before anyone notices:

```console
$ nightly-forge.sh --check-host
14:02:11  ok    host=claude bin=/home/you/.local/bin/claude
14:02:11  FAIL  not authenticated (authMethod=none)
14:02:11        a claude host: run 'claude /login', or switch to FORGE_HOST=claude-api
```

An API key keeps the night alive. It is a different host, `claude-api`, not a flag, because the
difference is not cosmetic: it bills per token, so it carries a spend cap and names its model.

```console
$ install -m 600 /dev/null ~/.config/forge/anthropic-api-key && $EDITOR ~/.config/forge/anthropic-api-key
$ FORGE_HOST=claude-api nightly-forge.sh --check-host
14:03:02  ok    host=claude-api bin=/home/you/.local/bin/claude
14:03:02  ok    key=/home/you/.config/forge/anthropic-api-key (value not printed)
14:03:02  info  cap=$4/story, $10/night
14:03:02  ok    authenticated as api_key
```

The file lives outside the repo, and the nightly exports its contents into the host's environment
rather than passing it as an argument — argv lands in pipeline logs and in `ps`. `.env` is gitignored
for the same reason: a story commits with `git add -A` from a worktree the harness symlinks `.env`
into, and a committed key is a rotated key.

`--max-budget-usd` goes on every session so a stuck story stops spending inside the call, and the
nightly total is checked between stories, so the worst overrun is the story already in flight.
Both hosts get the tool-guard hook from the settings file the nightly harness renders per run, so it
is active on the metered path too: an API key is a way to authenticate, not a licence to run
unguarded.

For a timer unit, add to the service file:

```ini
Environment=FORGE_HOST=claude-api
Environment=FORGE_HOST_MODEL=claude-sonnet-4-5
Environment=NIGHTLY_BUDGET_USD=10
```

Back to [README](../../README.md).
