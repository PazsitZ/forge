// run.mjs — the four verbs: start, next, resume, status.
//
// The first three read state, ask machine.mjs what happens next, persist the
// result and return the action. Nothing in here decides routing; that is
// machine.mjs. `status` is the odd one out: it answers "where did this run get
// to?" and changes nothing — not state, not the trail (R-P3-7).
//
// Each verb is wrapped by log.mjs's `verb()` so the trace it and its callees
// collect reaches the event line the entry point writes. The untraced `*Impl`
// functions are what this file calls internally, so `start <dir>` records one
// event under the verb the host actually ran instead of resetting mid-flight.
//
// What this file *does* decide is what a call means when it does not match the
// state — and after D3 the answer is almost never `error`. A misordered call is
// the normal case when a language model is the executor, so a slip re-emits the
// pending action with a `note`, and repeating the same slip returns `wait`
// instead of churning the run.

import fs from 'node:fs';
import path from 'node:path';
import {
  ACTIONS,
  AMBIGUITY_GATE,
  ARTIFACTS,
  AWAITING,
  AWAITING_LABEL,
  CLI_COMMAND,
  DOCTOR_CHECKS,
  DOCTOR_STATUS,
  GATES,
  HANDOFF_FILE,
  MODE,
  OPTION,
  POLICY,
  POLICIES,
  RESUME_SCAN_ORDER,
  RUN_FILES,
  RUN_STATUS,
  VERB,
  STAGES,
  TRAIL_FOUND,
  STATUS,
  TRAIL_EVENT,
  TEMPLATES,
  optionsHelp,
} from './contract.mjs';
import { ConfigError, resolveConfig } from './config.mjs';
import { installProblems, runChecks } from './doctor.mjs';
import { loadStateOrRefusal, saveState, seedState, statePath } from './state.mjs';
import { ledgerSnapshot } from './ledger.mjs';
import { appendEvent, readEvents, trace, verb } from './log.mjs';
import { fingerprint, parseHandoff, validateHandoff } from './handoff.mjs';
import { answer } from './interpret.mjs';
import { resolve as autoResolve } from './policy-auto.mjs';
import {
  GATE_HANDLERS,
  acceptHandoff,
  askUser,
  doneAction,
  terminalAction,
  invokeAgent,
  recordFindings,
  reEmitPending,
  rejectHandoff,
  reRenderPendingInvoke,
  resumeGate,
  routeAfterStage,
} from './machine.mjs';
import { errorAction, nowIso, nowTs, stripTrailingSlash } from './util.mjs';

// R-P1-9: mode comes from the filesystem, not from the shape of the string.
//
// The previous rule — ends in `.md` or starts with `/` → doc-first — turned a
// typo in a path into a full planner run against a nonexistent spec, and could
// not tell a real directory from a task that happened to contain a slash.
// Nothing here creates a directory: an ambiguous argument costs one question.
function detectMode(raw, root = process.cwd()) {
  const p = stripTrailingSlash(String(raw));
  // Relative names are relative to the project the run works in, which `--root` moves
  // (R-P4-7). An absolute name means itself either way.
  const target = path.isAbsolute(p) ? p : path.resolve(root, p);
  if (isDir(target)) return MODE.RESUME;
  if (p.endsWith('.md') && isFile(target)) return MODE.DOC_FIRST;
  if (isFile(target) || looksLikePath(p)) return 'ambiguous';
  return MODE.IDEA_FIRST;
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

// A slash, a Windows separator or a leading dot is how a path announces itself.
// Anything else is a sentence, and a sentence is an idea.
function looksLikePath(p) {
  return p.includes('/') || p.includes('\\') || p.startsWith('.');
}

/**
 * Resolve the install, or return the action that names what is wrong with it.
 *
 * Resolution happens before anything is created. A half-substituted config (a leftover
 * `{workflow-dir}`) or a half-copied install used to produce a directory nobody chose and
 * a run that failed days later; now it produces one line naming the key (H7, R-P4-7).
 */
function configOrError(options) {
  try {
    return { config: resolveConfig({ root: options.root }), problem: null };
  } catch (err) {
    if (err instanceof ConfigError) return { config: null, problem: err.message, key: err.key };
    throw err;
  }
}

/**
 * `doctor` — the install health report (R-P4-8).
 *
 * A config failure is a check result here rather than a crash: the verb exists to say
 * what is wrong, including when what is wrong is the config.
 */
function doctorImpl(options = {}) {
  const { config, problem, key } = configOrError(options);
  if (!config) {
    return {
      action: ACTIONS.DOCTOR,
      status: DOCTOR_STATUS.FAIL,
      checks: [{ name: DOCTOR_CHECKS.CONFIG, ok: false, detail: problem }],
      failures: [problem],
      key: key ?? null,
    };
  }
  return runChecks(config);
}

/**
 * `start` is the only verb that reads `--policy` (R-P4-1). The value is written into
 * state and every later call reads it back, so the flag on `next` cannot change how
 * an existing run answers its gates.
 */
function startImpl(argsRaw, answerText, options = {}) {
  if (argsRaw === undefined) return errorAction('start requires --args "<value>"');

  const { config, problem } = configOrError(options);
  if (!config) return errorAction(problem);
  // AC-P4-9: the same checks `doctor` prints, with the same consequence — nothing is
  // created. A pipeline started against a broken install reports something worse, later,
  // and in a place nobody is looking.
  const unhealthy = installProblems(config);
  if (unhealthy) {
    return errorAction(
      `this install is not ready to run a pipeline: ${unhealthy.join('; ')}\n` +
        'Nothing was created. Run the `doctor` verb for the full list.',
    );
  }

  const policy = options.policy === undefined || options.policy === true ? POLICY.HUMAN : String(options.policy);
  if (!POLICIES.includes(policy)) {
    return errorAction(`--policy must be one of ${POLICIES.map((p) => `"${p}"`).join(', ')}; got "${policy}"`);
  }

  const mode = detectMode(argsRaw, config.root);
  // Internal call, not the exported verb: a `start` that turns into a resume is
  // still a call the host made with the verb `start`, and the trail should say so.
  if (mode === MODE.RESUME) return resumeImpl(argsRaw);

  if (mode === 'ambiguous') {
    // No run directory exists yet, so there is no state to store a gate in and
    // `next` has nothing to point at. The host answers by re-running the same
    // `start` with the choice on stdin; `note` says so.
    //
    // R-P4-2: unattended, there is nobody to answer, and the two candidates differ
    // in kind — resuming a run versus planning an idea. The policy aborts; guessing
    // would either continue a run nobody meant to continue or start a new one.
    if (policy === POLICY.AUTO) {
      const decided = autoResolve({ id: AMBIGUITY_GATE.id, args: argsRaw });
      return {
        action: ACTIONS.ABORT,
        reason: `${AMBIGUITY_GATE.id}: ${decided.reason}. Re-run \`start\` with an existing run directory or an existing \`.md\` document.`,
      };
    }
    const picked = answer(answerText || '', AMBIGUITY_GATE.options, null);
    if (picked.matched === OPTION.ABORT) {
      return { action: ACTIONS.ABORT, reason: `pipeline not started: "${argsRaw}" is not an existing run directory or document, and the user chose to abort.` };
    }
    if (!picked.matched) {
      return {
        action: ACTIONS.ASK_USER,
        gate: AMBIGUITY_GATE.id,
        header: AMBIGUITY_GATE.header,
        question:
          `"${argsRaw}" is not an existing directory and not an existing .md file, so it is neither a run to resume nor a document to plan from. Treat it as an idea, or abort?` +
          (picked.interpretation ? ` (${picked.interpretation})` : ''),
        options: AMBIGUITY_GATE.options,
        // F-11: same shape as every other gate, so a host with a picker tool does not have
        // to describe these two choices any differently from a plan approval.
        option_help: optionsHelp(AMBIGUITY_GATE.options, AMBIGUITY_GATE.help),
        note: 'No run directory was created. To answer, run the same start command again with the choice on stdin.',
      };
    }
    // matched === TREAT_AS_IDEA → fall through, idea-first
  }

  // An answer of "treat it as an idea" *is* the mode decision. Recording
  // "ambiguous" in state, or planning from a document the user just agreed does
  // not exist, would both describe a run the user did not ask for.
  const settled = mode === 'ambiguous' ? MODE.IDEA_FIRST : mode;

  const ts = nowTs();
  const runDir = path.join(config.values.workflowDir, `run-${ts}`);
  fs.mkdirSync(runDir, { recursive: true });

  const state = seedState(ts, runDir, settled, argsRaw, STAGES.PLANNER, HANDOFF_FILE[STAGES.PLANNER], policy);
  // The rework ceiling is config, but a run keeps the number it started with: changing
  // `maxRework` halfway through a run must not move a cap gate under someone mid-loop.
  state.max_rework = config.values.maxRework;
  const templateName = settled === MODE.DOC_FIRST ? TEMPLATES.PLANNER_DOC_FIRST : TEMPLATES.PLANNER_IDEA_FIRST;
  trace({ run_dir: runDir, mode: settled, stage: STAGES.PLANNER, template: templateName });
  const action = invokeAgent(state, STAGES.PLANNER, templateName, {});
  saveState(runDir, state);

  action.run_dir = runDir;
  action.ts = ts;
  return action;
}

function resumeImpl(argsRaw) {
  const runDir = stripTrailingSlash(argsRaw);
  const tsMatch = runDir.match(/run-(\d{8}-\d{6})/);
  const ts = tsMatch ? tsMatch[1] : '';

  const loaded = loadStateOrRefusal(runDir);
  if (loaded.refusal) return loaded.refusal;
  let state = loaded.state;
  if (state) {
    // R-P3-9: resuming is an event, appended before anything else is written, so
    // the trail reads as the sequence of driver visits the run directory went
    // through. Lines already in it are never touched.
    appendEvent(runDir, {
      ts: nowIso(),
      verb: VERB.RESUME,
      event: TRAIL_EVENT.RESUMED,
      found: TRAIL_FOUND.STATE,
      stage: state.current_stage ?? null,
      gate: state.gate ?? null,
      awaiting: AWAITING_LABEL[state.awaiting ?? null] ?? AWAITING_LABEL[null],
    });
    trace({ run_dir: runDir, resume: true, stage: state.current_stage ?? null });
    state.run_dir = runDir;
    let action;
    if (state.awaiting === AWAITING.AGENT_HANDOFF) {
      // A handoff that arrived while the driver was gone is processed, not
      // re-invoked — that was the whole point of resuming.
      const handoffPath = path.join(runDir, state.expected_handoff);
      if (fs.existsSync(handoffPath)) {
        return nextImpl(runDir, false, undefined);
      }
      action = reRenderPendingInvoke(state);
    } else if (state.awaiting === AWAITING.USER_RESPONSE) {
      // R-P2-12: the same builder the live path used, and the stored view while
      // the artifact behind it is unchanged — a resumed gate is the question the
      // human was already shown, not a paraphrase of it.
      action = resumeGate(state, state.gate);
    } else if (state.awaiting === null) {
      // F5: a completed run used to answer "unexpected awaiting value: null".
      // R-P2-6 makes that a real state: `completed`, answered with the summary
      // and no further agent work.
      // doneAction writes the summary into state, so it runs before the save —
      // otherwise a resumed completed run forgets what it finished with.
      // F-8: the same branch must not answer `done` for an aborted run. Clearing
      // `awaiting` is how an abort says "nothing is owed", which is also what a
      // finished run looks like from here.
      action = terminalAction(state);
      saveState(runDir, state);
      return action;
    } else {
      return errorAction(`state at ${runDir} has unexpected awaiting value: ${state.awaiting}`);
    }
    if (action.action !== ACTIONS.ERROR) {
      action.run_dir = runDir;
      action.ts = state.ts || ts;
    }
    saveState(runDir, state);
    return action;
  }

  let foundStage = null;
  for (const stage of RESUME_SCAN_ORDER) {
    if (fs.existsSync(path.join(runDir, HANDOFF_FILE[stage]))) {
      foundStage = stage;
      break;
    }
  }
  if (!foundStage) {
    return { action: ACTIONS.ABORT, reason: `no completed steps found in ${runDir}` };
  }

  appendEvent(runDir, { ts: nowIso(), verb: VERB.RESUME, event: TRAIL_EVENT.RESUMED, found: TRAIL_FOUND.ARTIFACTS, stage: foundStage });
  trace({ run_dir: runDir, resume: true, stage: foundStage });

  // A docs-writer handoff is first in RESUME_SCAN_ORDER (R-P2-7): it may mean the
  // run is over, or it may mean living docs are still owed — routing on the
  // handoff tells the two apart, "the file exists" cannot.
  state = seedState(ts, runDir, MODE.RESUME, argsRaw, foundStage, HANDOFF_FILE[foundStage]);

  const parsed = parseHandoff(path.join(runDir, HANDOFF_FILE[foundStage]));
  if (!parsed.ok) return errorAction(`could not read/parse handoff at ${path.join(runDir, HANDOFF_FILE[foundStage])}: ${parsed.error}`);
  recordFindings(state, foundStage);
  const action = routeAfterStage(state, foundStage, parsed.payload);
  state.history.push({ stage: foundStage, result: parsed.payload.status || STATUS.DONE, at: nowIso() });
  saveState(runDir, state);

  action.run_dir = runDir;
  action.ts = ts;
  return action;
}

function nextImpl(runDirRaw, hasAnswer, answerText) {
  const runDir = stripTrailingSlash(runDirRaw);
  // R-P3-6: a state file this driver cannot read is refused with its path and
  // version, not reinterpreted.
  const loaded = loadStateOrRefusal(runDir);
  if (loaded.refusal) {
    trace({ run_dir: runDir });
    return loaded.refusal;
  }
  const state = loaded.state;
  if (!state) return errorAction(`no state file found at ${statePath(runDir)}; run start first`);
  trace({ run_dir: runDir, stage: state.current_stage ?? null, gate: state.gate ?? null });
  state.run_dir = runDir;

  const received = answerText !== undefined && answerText !== null && String(answerText).trim() !== '';

  let action;
  let historyEntry;

  if (state.awaiting === AWAITING.AGENT_HANDOFF) {
    if (received) {
      // D3: an answer arriving where an agent handoff is expected is a slip,
      // not a verdict. The pending invoke goes back with a note; nothing is
      // routed on the strength of text meant for a different step.
      action = reEmitPending(state, `Received "${String(answerText).trim()}" while waiting for the ${state.current_stage} handoff, not a user answer, so it was not applied. The pending invoke is unchanged.`);
      saveState(runDir, state);
      return action;
    }
    const read = acceptHandoffOrReject(state, runDir);
    if (read.rejected) {
      saveState(runDir, state);
      return read.action;
    }
    const stage = state.current_stage;
    acceptHandoff(state, stage);
    // R-P2-1: the artifact contract runs on what the stage left behind before
    // routing decides anything, so the findings are in state for whichever
    // consumer needs them — gate digest, fix prompt, or failure reason.
    recordFindings(state, stage);
    action = routeAfterStage(state, stage, read.payload);
    historyEntry = { stage, result: read.payload.status || STATUS.DONE, at: nowIso() };
  } else if (state.awaiting === AWAITING.USER_RESPONSE) {
    const gate = GATES[state.gate];
    if (!gate) return errorAction(`unknown gate "${state.gate}" in state`);
    if (!received) {
      action = reEmitPending(state, 'next was called with no answer, so the gate is re-emitted unchanged. Pipe the user answer on stdin.');
      saveState(runDir, state);
      return action;
    }
    const picked = answer(String(answerText), gate.options, gate.free_text || null);
    // R-P3-5: the answer text and how it was read are the two things a later
    // reader cannot reconstruct from state.
    trace({ gate: state.gate, answer: String(answerText).trim(), interpretation: picked.interpretation || null });
    if (!picked.matched) {
      action = reEmitPending(state, `${picked.interpretation} Please answer with one of the listed options.`);
      saveState(runDir, state);
      return action;
    }
    state.repeat_count = 0;
    action = GATE_HANDLERS[state.gate](state, picked.matched, picked.followUp);
    if (picked.interpretation) action.interpretation = picked.interpretation;
    historyEntry = { stage: state.current_stage, result: `user:${picked.matched}`, at: nowIso() };
  } else if (state.awaiting === null) {
    // F-8: nothing owed is not the same as finished. An aborted run answers with the
    // abort that ended it, and the abort reason is the answer, not a summary.
    return terminalAction(state);
  } else {
    return errorAction(`state at ${runDir} has unexpected awaiting value: ${state.awaiting}`);
  }

  state.history.push(historyEntry);
  saveState(runDir, state);
  return action;
}

// ---- status (R-P3-7) -------------------------------------------------------

/**
 * Where a run got to, from the files it left behind, without touching any of them.
 *
 * `next_command` is spelled out because "where did it get to?" is usually followed
 * by "then continue it", and a host should not have to guess whether the next move
 * is an answer on stdin or a bare `next`.
 *
 * Nothing is written: state is not saved and no event line is appended, so `status`
 * can be called repeatedly — by a report, or by a host watching a long agent —
 * without leaving the impression that the run moved.
 */
function statusImpl(runDirRaw) {
  if (!runDirRaw) return errorAction('status requires --run "<dir>"');
  const runDir = stripTrailingSlash(runDirRaw);
  const loaded = loadStateOrRefusal(runDir);
  if (loaded.refusal) {
    trace({ run_dir: runDir });
    return loaded.refusal;
  }

  const artifacts = presentRunFiles(runDir);
  const events = readEvents(runDir);
  const state = loaded.state;
  trace({ run_dir: runDir, stage: state?.current_stage ?? null });

  if (!state) {
    // No state, but the run may still exist: `start <dir>` rebuilds from
    // artifacts, so say that rather than reporting a directory as empty.
    return {
      status: RUN_STATUS.NO_STATE,
      run_dir: runDir,
      stage: null,
      awaiting: AWAITING_LABEL[null],
      // ^ the words a human reads, mapped from `awaiting` in state (R-P3-7).
      gate: null,
      ledger: null,
      policy: null,
      last_action: null,
      last_defect: null,
      artifacts,
      next_command: `${CLI_COMMAND} start "${runDir}"`,
      note: `no ${RUN_FILES.STATE} here — resume can rebuild from the artifacts listed above`,
    };
  }

  const aborted = Boolean(state.aborted);
  const finished = !aborted && (Boolean(state.completed) || state.awaiting === null);
  const report = {
    // F-8: a run someone ended is neither running nor done.
    status: aborted ? RUN_STATUS.ABORTED : (finished ? RUN_STATUS.DONE : RUN_STATUS.RUNNING),
    run_dir: runDir,
    ts: state.ts ?? null,
    mode: state.mode ?? null,
    stage: state.current_stage ?? null,
    awaiting: AWAITING_LABEL[state.awaiting ?? null] ?? AWAITING_LABEL[null],
    gate: gateReport(state, runDir),
    ledger: ledgerSnapshot(state),
    // R-P4-1: which policy answers this run, so a morning reader can tell a gate the
    // rule skipped from a gate a person answered. `send_backs` shows how much looping
    // the policy spent, which is the number R-P4-3 caps.
    policy: state.policy ?? POLICY.HUMAN,
    send_backs: state.auto_sends && Object.keys(state.auto_sends).length ? state.auto_sends : null,
    last_action: lastAction(state, events.events),
    last_defect: lastDefect(state),
    artifacts,
    next_command: nextCommand(state, runDir),
  };
  if (finished) {
    // AC-P3-8: a finished run answers with its result, not just the fact that it ended.
    report.summary = state.summary ?? null;
  }
  if (aborted) {
    // What ended it, from the state file itself: the trail is decoration here, not proof.
    report.abort_reason = state.abort_reason ?? null;
  }
  if (events.events.length) report.last_event = events.events.at(-1);
  if (events.malformed) report.events_malformed = events.malformed;
  if (Array.isArray(state.docs_skipped) && state.docs_skipped.length) report.docs_skipped = state.docs_skipped;
  return report;
}

/** The gate and the file it points at. The stored view is the authority: it is what the human was shown. */
function gateReport(state, runDir) {
  if (state.awaiting !== AWAITING.USER_RESPONSE || !state.gate) return null;
  const stored = state.gate_view?.gate === state.gate ? state.gate_view : null;
  const artifact =
    stored?.present_first?.path || (GATES[state.gate]?.artifact ? path.join(runDir, GATES[state.gate].artifact) : null);
  return { name: state.gate, artifact: artifact || null };
}

/**
 * What the run last did (R-P3-7). The trail is the authority; state is the fallback,
 * because a trail write can fail on a read-only disk while the run itself is healthy.
 */
function lastAction(state, events) {
  const last = events.at(-1);
  if (last) {
    return {
      ts: last.ts ?? null,
      verb: last.verb ?? null,
      action: last.action ?? null,
      gate: last.gate ?? null,
      stage: last.stage ?? null,
    };
  }
  const pending = state.pending_action;
  return pending ? { ts: null, verb: null, action: pending.action ?? null, gate: pending.gate ?? null, stage: state.current_stage ?? null } : null;
}

/** The most recent thing a stage was told to fix, newest source first (R-P3-7). */
function lastDefect(state) {
  const rejected = state.last_defects?.list;
  if (Array.isArray(rejected) && rejected.length) return rejected.at(-1);
  for (const stage of RESUME_SCAN_ORDER) {
    const list = state.findings?.[stage];
    if (Array.isArray(list) && list.length) return `${stage}: ${list.at(-1)}`;
  }
  return null;
}

function nextCommand(state, runDir) {
  if (state.completed || state.aborted || state.awaiting === null) return null;
  if (state.awaiting === AWAITING.USER_RESPONSE) {
    const options = GATES[state.gate]?.options?.join(' | ') || 'the listed option';
    return `printf '%s' "<${options}>" | ${CLI_COMMAND} next --run "${runDir}"`;
  }
  return `${CLI_COMMAND} next --run "${runDir}"`;
}

/**
 * The contract-named files that exist in the run directory. `logs/` is left out on
 * purpose: those names come from agent prose, so listing them would make this field
 * depend on what an agent chose to call a file.
 */
function presentRunFiles(runDir) {
  const names = new Set(Object.values(RUN_FILES));
  for (const list of Object.values(ARTIFACTS)) for (const name of list) names.add(name);
  for (const name of Object.values(HANDOFF_FILE)) names.add(name);
  return [...names].sort().filter((name) => fs.existsSync(path.join(runDir, name)));
}

// The verbs as the entry point sees them: wrapped so the trace a call collects is
// attached to the action it returns, and so to the event line written for it
// (R-P3-4).
export const doStart = verb(VERB.START, startImpl);
export const doDoctor = verb(VERB.DOCTOR, doctorImpl);
export const doNext = verb(VERB.NEXT, nextImpl);
export const doResume = verb(VERB.RESUME, resumeImpl);
export const doStatus = verb(VERB.STATUS, statusImpl);

// Read, place-tolerant parse, contract validation, and the freshness check
// (R-P1-4). Everything here reports into the recovery ladder rather than
// throwing: a handoff the driver cannot use is a conversation with the agent,
// not a dead run.
function acceptHandoffOrReject(state, runDir) {
  const stage = state.current_stage;
  const handoffPath = path.join(runDir, state.expected_handoff || HANDOFF_FILE[stage]);

  if (!fs.existsSync(handoffPath)) {
    return { rejected: true, action: rejectHandoff(state, stage, [`expected handoff file ${state.expected_handoff || HANDOFF_FILE[stage]} was not written`]) };
  }

  // R-P1-4: fingerprinted against what this invocation recorded, never against
  // mtime. An artifact from a previous round is identical to itself.
  const recorded = (state.invocations && state.invocations[stage] && state.invocations[stage].fingerprint) || null;
  const current = fingerprint(handoffPath);
  if (recorded !== null && current === recorded) {
    return { rejected: true, action: rejectHandoff(state, stage, [`${state.expected_handoff} is unchanged since the previous round — it is the artifact the last invocation already consumed`]) };
  }

  const parsed = parseHandoff(handoffPath);
  if (!parsed.ok) {
    return { rejected: true, action: rejectHandoff(state, stage, [parsed.error]) };
  }
  const check = validateHandoff(parsed.payload, stage);
  if (!check.ok) {
    return { rejected: true, action: rejectHandoff(state, stage, check.defects, parsed.payload) };
  }
  return { rejected: false, payload: check.normalized };
}
