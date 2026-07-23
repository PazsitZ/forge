[commands/forge.md]

Okay, this is an excellent example of an agentic workflow defined primarily as a declarative LLM prompt. Let's break down `forge.md` to identify its strengths as a Markdown-driven prompt and then explore how a JavaScript script can enhance its robustness, cross-platform compatibility, and maintainability.

---

## Analysis of `forge.md`

`forge.md` is designed to be a highly detailed **system prompt** for an LLM that acts as an "Orchestrator." The LLM is expected to parse and execute these instructions internally, invoking "subagents" (which are other LLMs or tools) and interacting with the user based on the prompt's rules.

**Strengths of `forge.md` as a Markdown-Driven Prompt:**

1.  **Readability & Maintainability of Logic:** The entire workflow is laid out in a human-readable, sequential manner. A non-developer or prompt engineer can easily understand and modify the flow, agent tasks, and user interaction text.
2.  **Clear Identity & Constraints:** The "ORCHESTRATOR IDENTITY" and "General rules" sections are brilliant for setting the LLM's role and boundaries ("You route. You never implement."). This is perfect for steering an LLM's core behavior.
3.  **Declarative Agent Tasks:** Each sub-agent's "Task" is clearly defined in natural language. These are effectively self-contained "skill definitions" for the sub-agents.
4.  **Conditional Logic Descriptions:** It *describes* how the LLM should handle different modes (`idea-first`, `doc-first`, `resume`) and dispatcher decisions, using patterns like "first match wins" or "Act on the dispatcher decision."
5.  **User Interaction Instructions:** It outlines how user interaction should occur, including specific tool names (`AskUserQuestion`, `ask_questions`) and a plain-text fallback.
6.  **Variable Placeholders:** Uses `{ts}`, `{workflow-dir}`, `$ARGUMENTS` for dynamic injection, making the prompt reusable.
7.  **Explicit Handoffs & State Management:** Directs agents to write handoff logs and for the orchestrator to read them, simulating state management.

**Limitations of `forge.md` as a Pure LLM Instruction Set:**

1.  **Non-Deterministic Execution:** Relying solely on the LLM to "follow instructions" for complex control flow (`if/else`, loops, stage transitions) can be fragile. LLMs can hallucinate, misinterpret, or deviate, leading to unpredictable behavior or infinite loops.
2.  **Lack of True I/O and External Tool Invocation:** The LLM cannot *actually* create directories, read/write files, or make API calls to sub-agents/tools. It can only *output text indicating it wants to do so*. An external system must intercept these outputs and perform the actual actions.
3.  **Error Handling:** While there's a "Maximum 3 escalation loops" rule, robust error handling (e.g., network retries, specific API error handling, fallback mechanisms) is beyond an LLM's direct capability.
4.  **Cross-Platform Tool Abstraction:** The `Claude Code` vs. `Copilot` distinction for user interaction tools is handled by the LLM's internal "decision." A script can *programmatically detect* the environment and invoke the *correct native API*.
5.  **Performance:** Passing the entire `forge.md` (which is quite long) repeatedly to the LLM for every step can be costly and slow due to context window usage.

---

## Hybrid Approach: Script-Driven Orchestrator with MD-Defined Skills

The best way to improve this is to separate the **execution logic (script)** from the **declarative content (Markdown prompts/skills)**.

### 1. Script-Driven Orchestrator (e.g., JavaScript/TypeScript)

This script would be the *actual executor* of the workflow. It would:

*   **Manage Programmatic Control Flow:**
    *   Implement `if/else` for mode determination (`/run-`, `.md` path, `idea-first`).
    *   Use `switch` statements or an array-based sequence for stage transitions (Stage 1 -> Stage 2 -> etc.).
    *   Implement `for` loops or recursive calls for escalation logic, with proper counters.
*   **Perform File System Operations:**
    *   `fs.mkdir`, `fs.readFile`, `fs.writeFile` to create directories, read plan documents, write handoff logs, etc. This ensures deterministic and secure file access.
*   **Invoke LLM APIs (as "subagents" or "dispatcher"):**
    *   This is the core of "invoking an agent." The script makes actual API calls to Claude (Anthropic API) or a Microsoft model/service for Copilot.
    *   It passes a *dynamically constructed prompt* (loaded from an MD file) to the LLM.
    *   It parses the LLM's *structured output* (e.g., JSON front-matter in handoff logs) to drive its own control flow.
*   **Abstract User Interaction (Cross-Platform):**
    *   It detects the current environment (e.g., if running as a VS Code extension, a CLI tool, or directly talking to a Claude tool).
    *   It uses platform-specific APIs to ask questions and collect user input (e.g., VS Code's `window.showInputBox` or `window.showQuickPick`, a CLI's `readline` module, or a dedicated Claude tool like `AskUserQuestion`).
    *   This is crucial for "Claude Code" vs. "Copilot" tool compatibility.
*   **Manage State:**
    *   Variables in the script would precisely track `run_dir`, `ts`, current stage, escalation counts, and other necessary runtime data.
*   **Provide Robust Error Handling:**
    *   Implement `try/catch` blocks, retry mechanisms with backoff, and more sophisticated logging.

### 2. MD-Defined Instructions / Skills (Kept in `.md` files)

These would be individual `.md` files, external to the main script. The script would **load and interpret** them.

*   **`orchestrator_identity.md`:** Contains the "ORCHESTRATOR IDENTITY" and "General rules." This would be loaded once by the script and used as a **system prompt** for the orchestrator LLM (if you still want an LLM acting as the orchestrator *within* the script, or as part of every sub-agent's prompt for general guidance).
*   **`agent_prompts/planner_idea_first.md`:** The "Task" prompt for the planner in idea-first mode.
*   **`agent_prompts/planner_doc_first.md`:** The "Task" prompt for the planner in doc-first mode.
*   **`agent_prompts/dispatcher.md`:** The "Task" prompt for the dispatcher.
*   **`agent_prompts/coder.md`:** The "Task" prompt for the coder.
*   **`user_interaction/plan_approval_question.md`:** The text for "Plan ready for review..."
*   **`final_summary_template.md`:** The final output template.

**How the Script Enhances the `forge.md`:**

| `forge.md` (LLM-driven)                                             | Script-Driven (JS) Enhancement                                                                                                                                              |
| :------------------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **"You route. You never implement."**                               | The script *is* the router. It *implements* the routing logic.                                                                                                              |
| **"Invoke the planner subagent."**                                  | The script makes an API call to the LLM, passing the `planner_idea_first.md` (loaded from file) as the specific task prompt.                                                |
| **"Create the run directory path..."**                              | `fs.mkdirSync(runDir, { recursive: true });` ensures this happens reliably.                                                                                                 |
| **"Read the planner handoff log at..."**                            | `fs.readFileSync(logPath, 'utf-8');` to get the content deterministically.                                                                                                 |
| **"Act on the dispatcher decision..."** (`action: proceed`, `ask_user`) | A `switch` or `if/else` statement in the script handles the parsed JSON from the dispatcher's response, making the execution flow deterministic.                           |
| **"Use whichever tool is available..."** (`Claude Code` vs `Copilot`) | The script has an `LLMProvider` interface. It instantiates `AnthropicClaudeAdapter` or `CopilotIDEAdapter` based on detected environment, then calls `provider.askUser()`.   |
| **"Maximum 3 escalation loops..."**                                 | The script uses a counter variable and a `for` loop or `while` loop with a break condition.                                                                                 |
| **"The log uses JSON front-matter — parse the JSON block..."**      | The script uses `JSON.parse()` on the extracted JSON block, making it reliable.                                                                                            |

---

## Cross-Platform Compatibility (Claude and Copilot CLI/IDE Extension)

This is where the script truly shines.

**Core Idea: Abstraction Layers (Adapters)**

Your JavaScript script would define abstract interfaces for `LLMProvider` and `UserInteractionProvider`. Then, it would have concrete implementations for each platform.

```javascript
// Example: interfaces (conceptual, in TypeScript these would be actual interfaces)
// interface LLMProvider {
//   call(systemPrompt: string, userPrompt: string, tools?: any[]): Promise<LLMResponse>;
// }
// interface UserInteractionProvider {
//   ask(question: string, options?: string[], header?: string): Promise<string>;
//   log(message: string): void;
// }
```

### 1. Claude (Anthropic API / Claude Code)

*   **`AnthropicLLMAdapter.js`:**
    *   **LLM Invocation:** Uses `@anthropic-ai/sdk` to call the Claude API (`messages` endpoint). It would send the loaded MD prompt as the `user_message` and the `orchestrator_identity.md` as the `system_message`.
    *   **Tool Use (for user interaction):** If the environment explicitly supports Claude's tool use (like "Claude Code"), the adapter can declare a tool (e.g., `AskUserQuestion`) and the script would then parse the LLM's tool call request and respond to it.
*   **`AnthropicUserInteractionAdapter.js`:** (If `AskUserQuestion` is a separate tool the script needs to "implement")
    *   If running in a special Claude environment, this adapter would interact with a host environment's API that exposes `AskUserQuestion`. For a general CLI, it would fall back to `readline` for input.

### 2. Copilot CLI / IDE Extension

This is the trickiest part as "Copilot" encompasses many things.

*   **If Copilot CLI (`github copilot explain`):**
    *   **LLM Invocation:** You wouldn't typically call Copilot CLI as a general LLM. You'd invoke *specific commands* of Copilot CLI using `child_process.spawn` or `exec` in Node.js, and then parse its `stdout`. This is more about shell scripting within your JS script.
    *   **User Interaction:** Copilot CLI would use standard `stdin`/`stdout`. Your script would use `readline` to interact.
*   **If GitHub Copilot Chat (VS Code Extension):**
    *   **LLM Invocation:** Inside a VS Code Extension, you might use VS Code's `ChatAgentRequest` API if your extension can act as a chat participant. Or you might orchestrate prompts to it using `vscode.commands.executeCommand('github.copilot.chat.send', ...)` and parse the response in the editor.
    *   **User Interaction:** For `ask_questions`, you'd use VS Code's rich UI APIs like `vscode.window.showInputBox` for text input or `vscode.window.showQuickPick` for options.
*   **If Microsoft Copilot Studio / Azure AI Agent:**
    *   **LLM Invocation:** You'd make HTTP requests to the deployed agent's REST API endpoint.
    *   **User Interaction:** This would be part of the agent's response, or you'd use a separate SDK/API for a chat-like interface.
*   **`CopilotIDEAdapter.js` (for VS Code Extension example):**
    *   **LLM Invocation:** (Assuming you have access to an underlying LLM service through MSFT APIs if `github.copilot.chat` isn't suitable, or directly using VS Code Chat API if it is).
    *   **User Interaction:**
        ```javascript
        import * as vscode from 'vscode'; // Only available in VS Code extensions

        class CopilotIDEAdapter {
            async ask(question, options = [], header = "") {
                if (options.length > 0) {
                    const selected = await vscode.window.showQuickPick(options, { placeHolder: question, title: header });
                    return selected;
                } else {
                    const input = await vscode.window.showInputBox({ prompt: question, placeHolder: header });
                    return input;
                }
            }
            // ... other methods like logging
        }
        ```

### Where to find documentation:

1.  **Anthropic Claude API:**
    *   **Official Docs:** `docs.anthropic.com`
    *   Look for: `Messages API`, `Tool Use`, `Node.js SDK`.
    *   This is the primary source for how your JS script will interact with Claude directly.

2.  **Microsoft Copilot Ecosystem (Specifics Matter):**
    *   **GitHub Copilot (CLI/VS Code):**
        *   **CLI:** `docs.github.com/en/copilot/github-copilot-cli` (for invocation and parsing stdout).
        *   **VS Code Extension API:** `code.visualstudio.com/api` (for `window.showInputBox`, `showQuickPick`, `ChatAgentRequest`, `commands.executeCommand`). You'd need to develop a VS Code extension to leverage these.
        *   **Copilot Chat:** Specifics for integrating *directly* with Copilot Chat's LLM via an API are less common for general external use; usually, you use the `vscode.commands` or `ChatAgent` APIs within VS Code.
    *   **Microsoft Copilot Studio:** `docs.microsoft.com/en-us/microsoft-copilot-studio/` (for building bots, exposing APIs, and connecting through connectors).
    *   **Azure AI Services (for underlying models):** `docs.microsoft.com/en-us/azure/ai-services/openai/` (if you're using Azure OpenAI Service models as "Copilot" backends).

---

## Conclusion

The `forge.md` is a highly effective *blueprint* for an agentic workflow. By moving the operational logic into a JavaScript script and treating the Markdown file's content as **dynamic prompt templates/skill definitions**, you gain:

*   **Deterministic Execution:** The script enforces the workflow rules reliably.
*   **Robustness:** Proper error handling, retries, and state management.
*   **True Cross-Platform Tooling:** The script can *detect* the environment and call the *native APIs* for Claude, Copilot (specific flavor), or other tools, rather than asking an LLM to guess.
*   **Separation of Concerns:** Prompt engineers can focus on refining the agent's "mind" (MD files), while developers ensure the "body" (script) functions flawlessly.

This hybrid model is a common and powerful pattern for building sophisticated AI-driven applications.