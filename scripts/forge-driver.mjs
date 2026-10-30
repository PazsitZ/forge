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

import { ACTIONS } from './forge/contract.mjs';
import { doNext, doStart } from './forge/run.mjs';
import { errorAction } from './forge/util.mjs';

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

  let action;
  if (verb === 'start') {
    action = doStart(flags.args);
  } else if (verb === 'next') {
    if (!flags.run) {
      action = errorAction('next requires --run <dir>');
    } else {
      const hasUserResponse = Object.prototype.hasOwnProperty.call(flags, 'user-response');
      action = doNext(flags.run, hasUserResponse, hasUserResponse ? flags['user-response'] : undefined);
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
