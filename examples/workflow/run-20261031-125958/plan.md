# Plan: Add summarize() to wordcount

## Context

`wordcount.py` answers "how big is this text" (`count_words`, `count_chars`,
`most_common_word`) but nothing answers "what is the gist of it". The report generator
needs a one-line preview and will call the new helper directly — no new module, no
configuration. Source document: `docs/todo/summarize-design.md` (`status: ready for
/forge`; no `[BLOCKING]` items, no open forks — intake clean).

## Scope

- files to create: none
- files to modify:
  - `wordcount.py` — add `summarize(text, limit=20)` after `most_common_word` (file ends at line 21)
  - `tests/test_wordcount.py` — add `SummarizeTests` class; extend line 3 import with `summarize`
- files to read for context: `docs/todo/summarize-design.md`

## Reachability

Verified by repo-wide grep (`wordcount|count_words|count_chars|most_common_word|summarize`); no hits outside `wordcount.py` and `tests/test_wordcount.py`:

| Symbol | Read / called at | In scope? |
|---|---|---|
| `summarize` (new) | `tests/test_wordcount.py` (new `SummarizeTests`, added by this plan) | yes |
| `count_words` | `tests/test_wordcount.py:3` (import) | yes — file in scope; symbol itself unmodified, import line extended in step 2 |
| `count_chars` | `tests/test_wordcount.py:3` (import) | yes — file in scope; symbol itself unmodified, import line extended in step 2 |
| `most_common_word` | `tests/test_wordcount.py:3` (import) | yes — file in scope; symbol itself unmodified, import line extended in step 2 |

The report generator named in the source document's Context does not exist in this
repo (grep found no importer of `wordcount` outside `tests/test_wordcount.py:3`). It
consumes `summarize` in a separate codebase/task; deliberately left out — see
`Out of scope`.

## Hazards

none

## Requirements

1. `summarize(text, limit=20)` exists in `wordcount.py` as a module-level function.
2. Whitespace runs (spaces, tabs, newlines) collapse: tokenization uses `str.split()`,
   output joins with single spaces.
3. When the text has more than `limit` words, return the first `limit` words joined by
   single spaces with `…` (U+2026) appended directly (no space before the ellipsis).
4. When the text has `limit` or fewer words, return the whole text with no ellipsis and
   no trailing space. Requirement 2 still applies: `summarize("a  b\nc") == "a b c"`.
5. Empty or whitespace-only input returns `""` (matches `most_common_word`'s
   empty-input answer, `wordcount.py:19-20`).
6. No CLI, no argparse, no clamp on `limit`, no rewrite of existing helpers.
7. `python3 -m unittest discover -s tests` passes, including the three cases in
   `docs/todo/summarize-design.md` `## Validation`.

## Implementation steps

1. `wordcount.py`: append after `most_common_word` (end of file):

   ```python
   def summarize(text, limit=20):
       """First `limit` words, whitespace-collapsed; ellipsis-marked when truncated."""
       words = text.split()
       if len(words) <= limit:
           return " ".join(words)
       return " ".join(words[:limit]) + "…"
   ```

   Behavior check against Requirements: `text.split()` collapses whitespace (Req 2);
   `len(words) <= limit` path returns joined words with no ellipsis and no trailing
   space (Req 4); empty input → `words == []` → `""` (Req 5); truncation path appends
   `…` directly after the last word (Req 3).

2. `tests/test_wordcount.py:3`: extend import to
   `from wordcount import count_chars, count_words, most_common_word, summarize`.

3. `tests/test_wordcount.py`: add new class after `WordcountTests` (before
   `if __name__ == "__main__":`):

   ```python
   class SummarizeTests(unittest.TestCase):
       def test_summarize_on_empty_text(self):
           self.assertEqual(summarize(""), "")

       def test_summarize_collapses_whitespace(self):
           self.assertEqual(summarize("a  b\nc"), "a b c")

       def test_summarize_truncates_with_ellipsis(self):
           text = " ".join(f"w{i}" for i in range(25))
           result = summarize(text, limit=20)
           self.assertEqual(result, " ".join(f"w{i}" for i in range(20)) + "…")
   ```

4. Run `python3 -m unittest discover -s tests`; all tests pass (Req 7).

## Existing patterns to reuse

- `wordcount.py:16` `most_common_word` — same one-line imperative docstring style
  (`"""The word appearing most often; ties resolved by first appearance."""`), same
  tokenization via `str.split()`, same empty-input answer `""`
  (`wordcount.py:19-20`). `summarize` mirrors all three; no regex.
- `tests/test_wordcount.py:6` `WordcountTests` — plain `unittest.TestCase`, one assert
  per test, descriptive `test_<behavior>_on_<condition>` naming
  (`test_most_common_word_on_empty_text`, line 16). `SummarizeTests` follows the same shape.

## Out of scope

- Report generator or any caller outside `tests/` — it lives outside this repo
  (grep confirmed no other importer of `wordcount`).
- CLI / argparse wiring in `wordcount.py`.
- Clamp or validation on `limit` (negative, zero, non-int) — source document forbids a
  max-length clamp; behavior for `limit <= 0` is simply `"…"`.
- Any change to `count_words`, `count_chars`, `most_common_word`, or existing tests.
- Regex rewrite of existing helpers.

## Open questions

none
