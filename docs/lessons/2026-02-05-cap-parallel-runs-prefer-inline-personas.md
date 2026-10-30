# Cap parallel agent runs; prefer inline personas over subagent fan-out

Date: 2026-02-05

The local model in this environment runs at most **2 agent processes in
parallel**. Workflows designed around wide subagent fan-out (e.g. Tree of
Thoughts with 3 explorers + judge panels) stall or serialize unpredictably
here.

When a methodology needs "independent parallel generators", check the cap
before porting it. If the generation work does not truly need isolated
context, replace fan-out with **sequential persona passes in one context**
(different instruction roles, re-read the source per pass), and keep the
methodology's cheap structural ideas — rubric-before-judging, diversity
sampling — instead of its orchestration machinery.

Applied in `skills/explore-space/SKILL.md`: ToT's 3 parallel explorers +
meta-judge + 3 judges became 3 inline personas + inline rubric + scored
shortlist, with the user as final judge.
