## Code smells

Beyond contract compliance, flag these on changed lines. Cite the rule that fired;
if you find yourself wanting to cite one that is not on this list, stop and say
what is wrong in plain terms instead.

### Dead code, duplication, readability

- `unused`: imports, variables, functions, branches, config keys nothing references
  (`grep` for the symbol before claiming it).
- `duplication`: a logic pattern repeated where a shared helper or existing project
  utility already exists; name the existing helper.
- `readability`: nested conditionals three or more deep, unclear or misleading names,
  a comment explaining *what* the code does instead of *why*.
- `dead-commented-code`: commented-out blocks left in the diff. Delete rather than leave.
- `missing-docstring`: a new public function, method, or class with no docstring stating
  its purpose and contract.
- `type-annotations`: new signatures without type hints where the surrounding module annotates.
- `magic-numbers`: bare numeric or string literals encoding meaning; extract to a named constant.
- `stringly-typed`: modes or states passed as bare strings where the codebase has enums.

### Structure

- `layer-violation`: UI importing service internals, services importing UI types,
  orchestration logic buried in a handler, route or endpoint, or a low-level module
  importing a higher-level one.
- `god-component`: a component or function mixing data fetching, transformation, and
  presentation.
- `missing-abstraction`: copy-paste blocks that differ by one identifier — extract a parameter.
- `breaking-change`: changed function signature, API contract, or data schema without
  updating all callers, tests, and docs.

### Error handling

- `bare-except`: `except:` or `except Exception:` swallowing everything.
- `except-swallow`: `except X: pass` or a bare `return` hiding a failure that callers must see.
- `error-message-accuracy`: an error message naming the wrong condition, wrong file, or
  wrong recovery step.

### Security

- `injection`: SQL, shell, path, or command concatenation of untrusted input instead of
  parameterized queries, allowlists, and exec-by-argv.
- `path-traversal`: file access built from user input without allowlist or canonicalization.
- `secret-in-source`: hardcoded credentials, tokens, keys, or passwords.
- `debug-leftovers`: debug print statements, hooks, commented-out code, or temporary flags
  in production paths.

### Performance

- `n-plus-one`: per-item queries or calls inside a loop where a batch call exists.
- `memory`: unbounded collections, loading a whole file or dataset into memory,
  holding references past their useful life.
