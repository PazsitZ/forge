#!/usr/bin/env node
// forge-driver.mjs — entry point: parse argv, dispatch a verb, print one JSON line.
//
// Pipeline logic lives in scripts/forge/: contract.mjs (the vocabulary),
// machine.mjs (the routing), run.mjs (the verbs), state/handoff/gates/templates
// (the mechanics). This file decides nothing.
//
// The host never imports any of it; it runs `node forge-driver.mjs <verb> ...`
// and reads one JSON line from stdout. That keeps driver bugs from taking down
// the session, and keeps this file free of model-loop code.

import fs from 'node:fs';
import { ACTIONS } from './forge/contract.mjs';
import { doNext, doStart } from './forge/run.mjs';
import { errorAction } from './forge/util.mjs';

// R-P1-5: the answer arrives as bytes on stdin, not as an argv element.
//
// `--user-response "Fix: rename to count"` puts the user's words through the
// host's quote removal before the driver sees them, and those rules differ per
// host. stdin has no such problem, so it wins when both are present; the flag
// stays for hand invocation and for hosts that cannot pipe.
//
// A TTY means nobody piped anything — reading would block on the terminal, and
// a hang is worse than a missing answer.
function readStdinAnswer() {
  if (process.stdin.isTTY) return null;
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return null;
  }
}

function parseArgv(argv) {
  const [verb, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = rest[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    }
  }
  return { verb, flags };
}

function main() {
  const { verb, flags } = parseArgv(process.argv.slice(2));

  // Whitespace-only stdin is "nothing was piped", not "the user answered with a
  // space": AC-P1-14 lists a whitespace answer as a slip to survive.
  const piped = readStdinAnswer();
  // A flag with no value arrives from parseArgv as the boolean `true` — "the
  // host asked for the flag and handed nothing over", which is a missing answer,
  // not an answer that spells "true". parseArgv itself is untouched: this is the
  // R-P1-5 boundary, not the argv grammar.
  const flagged = typeof flags['user-response'] === 'string' ? flags['user-response'] : undefined;
  const answer = piped !== null && String(piped).trim() !== '' ? piped : flagged;

  let action;
  if (verb === 'start') {
    action = doStart(flags.args, answer);
  } else if (verb === 'next') {
    if (!flags.run) {
      action = errorAction('next requires --run <dir>');
    } else {
      const hasAnswer = answer !== undefined && answer !== null && String(answer).trim() !== '';
      action = doNext(flags.run, hasAnswer, hasAnswer ? answer : undefined);
    }
  } else {
    action = errorAction(`unknown verb "${verb}"; expected "start" or "next"`);
  }
  process.stdout.write(JSON.stringify(action) + '\n');
  process.exit(action.action === ACTIONS.ERROR ? 1 : 0);
}

try {
  main();
} catch (e) {
  // One JSON line, never a stack: the host reads this and decides. `run_dir` is
  // carried when the thrower knew it, so a state failure names the run (R-P1-8).
  const payload = { action: ACTIONS.ERROR, error: e.message || String(e) };
  if (e && e.run_dir) payload.run_dir = e.run_dir;
  process.stdout.write(JSON.stringify(payload) + '\n');
  process.exit(1);
}
