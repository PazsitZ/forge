#!/usr/bin/env node
// forge-driver.mjs — entry point: parse argv, dispatch a verb, print one JSON line.
//
// Pipeline logic lives in scripts/forge/: contract.mjs (the vocabulary),
// machine.mjs (the routing), run.mjs (the verbs), state/handoff/gates/validators
// (the mechanics). This file decides nothing.
//
// It also prints nothing directly: `log.emit()` is the one door an action goes
// through, because the same call writes the run's decision trail (R-P3-4). A verb
// added here without going through `emit` would answer the host and leave no record
// of having done so.
//
// The host never imports any of it; it runs `node forge-driver.mjs <verb> ...`
// and reads one JSON line from stdout. That keeps driver bugs from taking down
// the session, and keeps this file free of model-loop code.

import fs from 'node:fs';
import { ACTIONS, CALLABLE_VERBS, DOCTOR_STATUS, VERB } from './forge/contract.mjs';
import { emit } from './forge/log.mjs';
import { doDoctor, doNext, doStart, doStatus } from './forge/run.mjs';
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

  // R-P4-1: `--policy` is read here and recorded in state by `start`. The other
  // verbs take no policy flag on purpose — a run answers its gates the way it
  // started, and a nightly script that forgets the flag on the second call does not
  // spend the night asking questions.
  // `--root` says which project the run works in; config resolves its relative paths
  // against it. Default is the cwd, which is why ordinary use needs neither flag.
  const options = { policy: flags.policy, root: flags.root };

  let action;
  // `status` is a read, not a decision: it prints and writes no trail line, so a
  // host watching a long run can ask "where is it?" as often as it likes without
  // filling events.jsonl with questions (R-P3-7, R-P3-9).
  let trail = true;
  if (verb === VERB.START) {
    action = doStart(flags.args, answer, options);
  } else if (verb === VERB.NEXT) {
    if (!flags.run) {
      action = errorAction('next requires --run <dir>');
    } else {
      const hasAnswer = answer !== undefined && answer !== null && String(answer).trim() !== '';
      action = doNext(flags.run, hasAnswer, hasAnswer ? answer : undefined);
    }
  } else if (verb === VERB.DOCTOR) {
    // R-P4-8: an install health report, and the same checks `start` refuses on. It takes
    // no run directory because it is a statement about the install, not about a run.
    action = doDoctor(options);
  } else if (verb === VERB.STATUS) {
    if (!flags.run) {
      action = errorAction(`${VERB.STATUS} requires --run <dir>`);
    } else {
      action = doStatus(flags.run);
      trail = false;
    }
  } else {
    // R-P5-1: the list comes from the contract, because both executor templates document
    // exactly these verbs. A verb added to the CLI and not to CALLABLE_VERBS would be
    // callable on one host and invisible on the other.
    action = errorAction(`unknown verb "${verb}"; expected ${CALLABLE_VERBS.map((v) => `"${v}"`).join(', ')}`);
  }
  emit(action, { trail });
  // Non-zero only for a refusal. A recoverable action — a gate, a wait, a rejected
  // handoff — is the pipeline working, and a host that treated it as a failure
  // would stop a run that had nothing wrong with it (AC-P1-14, R-P3-6).
  // R-P3-11 holds for the pipeline: a gate, a wait or a refusal exits 0. `doctor` is the
  // one exception R-P4-8 asks for, because a preflight has to be able to fail a build
  // step — an install that fails its checks must stop something, not print JSON and pass.
  const brokenInstall = action.action === ACTIONS.DOCTOR && action.status === DOCTOR_STATUS.FAIL;
  process.exit(action.action === ACTIONS.ERROR || brokenInstall ? 1 : 0);
}

try {
  main();
} catch (e) {
  // One JSON line, never a stack: the host reads this and decides. `run_dir` is
  // carried when the thrower knew it, so a state failure names the run (R-P1-8).
  const payload = { action: ACTIONS.ERROR, error: e.message || String(e) };
  if (e && e.run_dir) payload.run_dir = e.run_dir;
  emit(payload);
  process.exit(1);
}
