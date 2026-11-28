# pi port

`sync.py` turns the generic pipeline in this repo (`agents/`, `commands/forge.md`, `skills/`) into
a pi installation, and keeps the two in sync. The generic tree stays the source of truth — never
edit `~/.pi/agent/agents/*.md` by hand, edit here and reinstall.

## Commands

```bash
python3 scripts/pi-port/sync.py build                 # write build/pi/ (gitignored)
python3 scripts/pi-port/sync.py check                 # exit 1 if installed copies drifted
python3 scripts/pi-port/sync.py install               # -> ~/.pi/agent/{agents,prompts,skills}
python3 scripts/pi-port/sync.py install-project DIR   # -> DIR/.pi + DIR/.agents/skills
python3 scripts/pi-port/sync.py retire-project DIR    # move DIR's shadow copies aside
```

`install` keeps a timestamped backup of every file it replaces under
`~/.pi/agent/.forge-port-backup/<stamp>/`. `retire-project` moves `.pi/agents`, `.pi/prompts` and
any of the four skills to `DIR/.forge-retired-<stamp>/`.

## Where pi looks

| kind    | user level                    | project level            | winner |
|---------|-------------------------------|--------------------------|--------|
| agents  | `~/.pi/agent/agents/*.md`     | `.pi/agents/*.md`        | project |
| prompts | `~/.pi/agent/prompts/*.md`    | `.pi/prompts/*.md`       | project |
| skills  | `~/.pi/agent/skills/*/SKILL.md`, `~/.agents/skills/*/SKILL.md` | `.agents/skills/*/SKILL.md` | first match |

Install at user level once; use `install-project` only where a repo genuinely needs a different
agent, and `retire-project` wherever a stale copy would otherwise shadow the canonical one. A file
whose name does not end in `.md` is never loaded — the `.dir` archives scattered across repos are inert.

## Transformations

| generic | pi |
|---|---|
| `Task` / `Glob` / `Grep` / `Skill` tools | `subagent` / `find` / `grep` / `/skill:<name>` |
| `AskUserQuestion`, `ask_questions` tiers | `ask_user_question`; the Copilot tier in approval gates is dropped, plain text stays as fallback |
| `model: opus\|sonnet\|haiku` | `#model: llama-swap/<id>` — written, commented out, so agents inherit the session model |
| `{workflow-dir}` `{docs-dir}` `{living-docs-dir}` `{config-module}` | unchanged tokens, resolved per project from the `## forge pipeline` block in `AGENTS.md` (defaults `docs/workflow`, `docs`, `docs`, none) |

Every generated agent carries a `pi host note` with the dispatch call shape
(`{ agent, task, agentScope: "both" }`), and `prompts/forge.md` gains a Step 0 that resolves the
path tokens before any stage runs.

Model ids come from `~/.pi/agent/models.json` (check with `pi --list-models`). llama-swap serves
role aliases (`coder`, `planner`, `deep-gemma`) that pi does not offer — they are unusable until an
entry with that id exists in `models.json`.

## Pi-only sources

`overrides/agents/` and `commands/bughunt.md` hold what has no generic counterpart:

- `hypothesis-generator`, `hunter`, `judge` — the `/bughunt` pipeline (upstream ships it under
  `.claude/commands/` only). `hunter` replaces upstream's inline hunter text, which pi cannot
  express: a `subagent` call always names a registered agent.
- `qa-reviewer.append.md` — code-smell catalogue appended to the generated reviewer. Keeps the
  generic `agents/qa-reviewer.md` unchanged for Claude users.

These files are ported through the same rules, so write them generically (`model: sonnet`,
`{workflow-dir}`, no host-specific tool names).
