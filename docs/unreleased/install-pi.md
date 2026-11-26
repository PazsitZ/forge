# Install — pi

> **Unreleased.** The Node-driver pipeline lives on the `forge-v2/*` branches and is not in a
> release. What you install today is the prose pipeline — see the [README](../../README.md).

Pi is the host the host-neutrality claim was tested on, and the one with a committed example run
([`examples/workflow/run-20261031-125958/`](../../examples/workflow/run-20261031-125958/)).

Four steps:

1. **Install pi's example subagent extension once, globally** — and read its two files first, they
   spawn subprocesses.

   ```bash
   mkdir -p ~/.pi/agent/extensions/subagent
   cp <pi-install>/examples/extensions/subagent/index.ts \
      <pi-install>/examples/extensions/subagent/agents.ts \
      ~/.pi/agent/extensions/subagent/
   ```

2. **Copy the pipeline** per [`bootstrap.md`](../../bootstrap.md's) install layout, with the host-side
   files in `.pi/`: stage definitions in `.pi/agents/`, `/forge` as a prompt template under
   `.pi/prompts/`. The project must be trusted (`~/.pi/agent/trust.json`) or `.pi/` never loads.

   ```
   .pi/
     agents/            planner.md coder.md qa-reviewer.md test-writer.md
                        docs-writer.md researcher.md
     prompts/           forge.md   ← the /forge thin loader
   scripts/             forge-driver.mjs, forge/, prompts/, forge.json
   skills/              interview-me/ design-doc/ explore-space/
   ```

3. **Set each agent's `model:` to a concrete `provider/model`** your pi can reach — pi resolves no
   aliases (`llama-swap/planner`, not `opus`) — and keep `subagent` in the `tools` of any agent that
   dispatches the researcher.

4. `node scripts/forge-driver.mjs doctor` must answer `status: ok` before the first run.

## Host contract

[`scripts/prompts/executors/pi.md`](../../scripts/prompts/executors/pi.md) is what `/forge` hands the
host: the verbs, every action shape, verbatim dispatch, how a gate is presented, how an answer goes
back, and the exit-code rule.

[`docs/pi-agentic-pipeline-guide.md`](../pi-agentic-pipeline-guide.md) maps every forge concept onto a
pi equivalent and records what a real run taught us — including that pi ships without a built-in
subagent tool on purpose, and that its example extension supports exactly the three dispatch shapes
the pipeline needs (single, parallel fan-out, sequential chain).

Back to [README](../../README.md).
