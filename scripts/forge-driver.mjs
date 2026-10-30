#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ACTIONS,
  AFTER_PLANNER,
  AWAITING,
  CERTAINTY,
  ESCALATION_STAGES,
  GATE_HANDOFF_STAGE,
  GATE_ID,
  GATES,
  HANDOFF_FILE,
  MODE,
  NARRATIVE_FIELDS,
  SECTIONS,
  OPTION,
  RESUME_SCAN_ORDER,
  RUN_FILES,
  STAGES,
  STATUS,
  SUMMARY_LOG_FILES,
  SUMMARY_STAGES_LINE,
  TEMPLATES,
  TEST_RESULT,
} from './forge/contract.mjs';

const WORKFLOW_DIR = '{workflow-dir}';
const STATE_FILENAME = RUN_FILES.STATE;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROMPTS_DIR = path.join(__dirname, 'prompts');

class DriverError extends Error {}

function nowTs() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function nowIso() {
  return new Date().toISOString();
}

function stripTrailingSlash(p) {
  return p.endsWith('/') ? p.slice(0, -1) : p;
}

function errorAction(message) {
  return { action: ACTIONS.ERROR, error: message };
}

function loadTemplate(name) {
  const p = path.join(PROMPTS_DIR, name);
  try {
    return fs.readFileSync(p, 'utf8');
  } catch (e) {
    throw new DriverError(`could not load prompt template ${p}: ${e.message}`);
  }
}

function renderTemplate(text, vars) {
  let out = text;
  for (const [k, v] of Object.entries(vars)) {
    out = out.split(`{${k}}`).join(v === undefined || v === null ? '' : String(v));
  }
  return out;
}

function statePath(runDir) {
  return path.join(runDir, STATE_FILENAME);
}

function loadState(runDir) {
  const p = statePath(runDir);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    throw new DriverError(`could not parse state file ${p}: ${e.message}`);
  }
}

function saveState(runDir, state) {
  fs.writeFileSync(statePath(runDir), JSON.stringify(state, null, 2) + '\n', 'utf8');
}

function readHandoffJson(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  const match = text.match(/```json\s*([\s\S]*?)```/);
  if (!match) throw new DriverError(`no JSON front-matter block found in ${filePath}`);
  return JSON.parse(match[1]);
}

function extractSection(text, heading) {
  const lines = text.split('\n');
  const startIdx = lines.findIndex((l) => l.trim().toLowerCase() === `## ${heading}`.toLowerCase());
  if (startIdx === -1) return '';
  const body = [];
  for (let i = startIdx + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i])) break;
    body.push(lines[i]);
  }
  return body.join('\n').trim();
}

function extractField(text, field) {
  const re = new RegExp(`^-\\s*${field}\\s*:\\s*(.*)$`, 'mi');
  const m = text.match(re);
  return m ? m[1].trim() : '';
}

function deriveConcern(narrativeText) {
  const why = extractSection(narrativeText, SECTIONS.WHY_HANDOVER);
  if (why) return why;
  const issues = extractField(narrativeText, NARRATIVE_FIELDS.OPEN_ISSUES);
  if (issues && issues.toLowerCase() !== 'none') return issues;
  return 'no further detail provided';
}

function deriveConcernFromHandoff(runDir, stage) {
  try {
    const text = fs.readFileSync(path.join(runDir, `${stage}.md`), 'utf8');
    return deriveConcern(text);
  } catch {
    return 'no further detail available';
  }
}

function resumeGateQuestion(runDir, gateName) {
  const stage = GATE_HANDOFF_STAGE[gateName];
  if (!stage) return undefined;
  let handoff;
  try {
    handoff = readHandoffJson(path.join(runDir, `${stage}.md`));
  } catch {
    return undefined;
  }
  const concern = deriveConcernFromHandoff(runDir, stage);
  switch (gateName) {
    case GATE_ID.plan_approval: {
      let question = GATES[GATE_ID.plan_approval].genericQuestion;
      if (handoff.certainty !== CERTAINTY.SURE) {
        question += ` Note: planner flagged certainty=${handoff.certainty} — ${concern}`;
      }
      return question;
    }
    case GATE_ID.coder_unsure:
      return `The coder finished with certainty=${handoff.certainty}. ${concern} How would you like to proceed?`;
    case GATE_ID.review_approval: {
      let question = GATES[GATE_ID.review_approval].genericQuestion;
      if (handoff.certainty !== CERTAINTY.SURE) {
        question += ` Note: qa-reviewer flagged a high-risk concern (certainty=${handoff.certainty}) — ${concern}`;
      }
      return question;
    }
    case GATE_ID.testwriter_unsure:
      return `The test-writer finished with certainty=${handoff.certainty}. ${concern} How would you like to proceed?`;
    default:
      return undefined;
  }
}

function invokeAgent(state, agent, templateName, vars) {
  const template = loadTemplate(templateName);
  const renderVars = { run_dir: state.run_dir, ts: state.ts, args: state.args, ...vars };
  const rendered = renderTemplate(template, renderVars);
  state.current_stage = agent;
  state.awaiting = AWAITING.AGENT_HANDOFF;
  state.expected_handoff = HANDOFF_FILE[agent];
  state.gate = null;
  state.pending_template = templateName;
  state.pending_vars = vars;
  return { action: ACTIONS.INVOKE_AGENT, agent, task_prompt: rendered, run_dir: state.run_dir };
}

function askUser(state, gateName, question) {
  const gate = GATES[gateName];
  if (!gate) throw new DriverError(`unknown gate "${gateName}"`);
  if (!GATE_HANDLERS[gateName]) throw new DriverError(`gate "${gateName}" has no handler`);
  state.awaiting = AWAITING.USER_RESPONSE;
  state.gate = gateName;
  state.expected_handoff = null;
  const action = { action: ACTIONS.ASK_USER, header: gate.header, question: question || gate.genericQuestion, options: gate.options };
  if (gate.followUp) action.follow_up = gate.followUp;
  return action;
}

function matchOption(response, options) {
  if (!response) return { matched: null, followUp: '' };
  const trimmed = response.trim();
  const sorted = [...options].sort((a, b) => b.length - a.length);
  for (const opt of sorted) {
    if (trimmed.toLowerCase().startsWith(opt.toLowerCase())) {
      let rest = trimmed.slice(opt.length);
      rest = rest.replace(/^[:.\-\s]+/, '').trim();
      return { matched: opt, followUp: rest };
    }
  }
  return { matched: null, followUp: '' };
}

// Gate DATA (header, options, questions, artifact) lives in contract.mjs. What
// stays here is the routing each option produces — behavior, not vocabulary.
const GATE_HANDLERS = {
  [GATE_ID.plan_approval](state, option, followUp) {
    if (option === OPTION.APPROVE) return invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_IMPLEMENT, {});
    if (option === OPTION.REVISE) {
      state.escalations[STAGES.PLANNER] += 1;
      if (state.escalations[STAGES.PLANNER] < 3) {
        state.after_planner = AFTER_PLANNER.GATE;
        return invokeAgent(state, STAGES.PLANNER, TEMPLATES.PLANNER_REVISE, { correction: followUp || '' });
      }
      return askUser(state, GATE_ID.plan_revise_cap);
    }
    return { action: ACTIONS.ABORT, reason: 'pipeline aborted at plan approval.' };
  },
  [GATE_ID.plan_revise_cap](state, option) {
    if (option === OPTION.PROCEED_ANYWAY) return invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_IMPLEMENT, {});
    return { action: ACTIONS.ABORT, reason: 'pipeline aborted at plan approval (revision cap reached).' };
  },
  [GATE_ID.planner_escalation_cap](state, option) {
    if (option === OPTION.PROCEED_ANYWAY) return invokeAgent(state, STAGES.QA_REVIEWER, TEMPLATES.QA_REVIEWER, {});
    return { action: ACTIONS.ABORT, reason: 'pipeline aborted (planner escalation cap reached).' };
  },
  [GATE_ID.coder_unsure](state, option, followUp) {
    if (option === OPTION.GO_BACK_TO_PLANNER) {
      state.escalations[STAGES.PLANNER] += 1;
      if (state.escalations[STAGES.PLANNER] < 3) {
        state.after_planner = AFTER_PLANNER.CODER;
        const reason = deriveConcernFromHandoff(state.run_dir, STAGES.CODER);
        return invokeAgent(state, STAGES.PLANNER, TEMPLATES.PLANNER_ESCALATION, { escalate_reason: reason });
      }
      return askUser(state, GATE_ID.planner_escalation_cap);
    }
    if (option === OPTION.PROCEED_ANYWAY) return invokeAgent(state, STAGES.QA_REVIEWER, TEMPLATES.QA_REVIEWER, {});
    state.escalations[STAGES.CODER] += 1;
    if (state.escalations[STAGES.CODER] < 3) {
      return invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_CLARIFY, { clarification: followUp || '' });
    }
    return askUser(state, GATE_ID.coder_clarify_cap);
  },
  [GATE_ID.coder_clarify_cap](state, option) {
    if (option === OPTION.PROCEED_ANYWAY) return invokeAgent(state, STAGES.QA_REVIEWER, TEMPLATES.QA_REVIEWER, {});
    return { action: ACTIONS.ABORT, reason: 'pipeline aborted (coder clarify cap reached).' };
  },
  [GATE_ID.review_approval](state, option, followUp) {
    if (option === OPTION.APPROVE) return invokeAgent(state, STAGES.TEST_WRITER, TEMPLATES.TEST_WRITER, {});
    if (option === OPTION.FIX) {
      state.escalations[STAGES.CODER] += 1;
      if (state.escalations[STAGES.CODER] < 3) {
        return invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_FIX_USER, { instruction: followUp || '' });
      }
      return askUser(state, GATE_ID.coder_fix_cap);
    }
    return { action: ACTIONS.ABORT, reason: 'pipeline aborted at review approval.' };
  },
  [GATE_ID.coder_fix_cap](state, option) {
    if (option === OPTION.PROCEED_ANYWAY) return invokeAgent(state, STAGES.TEST_WRITER, TEMPLATES.TEST_WRITER, {});
    return { action: ACTIONS.ABORT, reason: 'pipeline aborted (coder fix cap reached).' };
  },
  [GATE_ID.testwriter_cap](state, option) {
    if (option === OPTION.PROCEED_ANYWAY) return invokeAgent(state, STAGES.DOCS_WRITER, TEMPLATES.DOCS_WRITER, {});
    return { action: ACTIONS.ABORT, reason: 'pipeline aborted (test-writer fix cap reached).' };
  },
  [GATE_ID.testwriter_unsure](state, option) {
    if (option === OPTION.PROCEED_ANYWAY) return invokeAgent(state, STAGES.DOCS_WRITER, TEMPLATES.DOCS_WRITER, {});
    if (option === OPTION.FIX_ISSUE) {
      state.escalations[STAGES.CODER] += 1;
      if (state.escalations[STAGES.CODER] < 3) {
        const reason = deriveConcernFromHandoff(state.run_dir, STAGES.TEST_WRITER);
        return invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_FIX_TESTBUG, { escalate_reason: reason });
      }
      return askUser(state, GATE_ID.testwriter_cap);
    }
    return { action: ACTIONS.ABORT, reason: 'pipeline aborted at test review.' };
  },
};

function processAfterPlanner(state, handoff) {
  if (state.after_planner === AFTER_PLANNER.CODER) {
    state.after_planner = AFTER_PLANNER.GATE;
    return invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_IMPLEMENT, {});
  }
  let question = GATES[GATE_ID.plan_approval].genericQuestion;
  if (handoff.certainty !== CERTAINTY.SURE) {
    question += ` Note: planner flagged certainty=${handoff.certainty} — ${deriveConcernFromHandoff(state.run_dir, STAGES.PLANNER)}`;
  }
  return askUser(state, GATE_ID.plan_approval, question);
}

function processAfterCoder(state, handoff) {
  if (handoff.status === STATUS.ESCALATE && handoff.escalate_to === STAGES.PLANNER) {
    state.escalations[STAGES.PLANNER] += 1;
    if (state.escalations[STAGES.PLANNER] < 3) {
      state.after_planner = AFTER_PLANNER.CODER;
      return invokeAgent(state, STAGES.PLANNER, TEMPLATES.PLANNER_ESCALATION, { escalate_reason: handoff.escalate_reason || '' });
    }
    return askUser(
      state,
      GATE_ID.planner_escalation_cap,
      `The coder has escalated to the planner ${state.escalations[STAGES.PLANNER]} times over: ${handoff.escalate_reason || 'unspecified'}. How would you like to proceed?`
    );
  }
  if (handoff.certainty !== CERTAINTY.SURE) {
    const concern = deriveConcernFromHandoff(state.run_dir, STAGES.CODER);
    return askUser(state, GATE_ID.coder_unsure, `The coder finished with certainty=${handoff.certainty}. ${concern} How would you like to proceed?`);
  }
  return invokeAgent(state, STAGES.QA_REVIEWER, TEMPLATES.QA_REVIEWER, {});
}

function processAfterQaReviewer(state, handoff) {
  if (handoff.status === STATUS.ESCALATE && handoff.escalate_to === STAGES.CODER) {
    state.escalations[STAGES.CODER] += 1;
    if (state.escalations[STAGES.CODER] < 3) {
      return invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_FIX_REVIEW, {});
    }
    return askUser(
      state,
      GATE_ID.coder_fix_cap,
      `The qa-reviewer has sent this back to the coder ${state.escalations[STAGES.CODER]} times over: ${handoff.escalate_reason || 'unspecified'}. How would you like to proceed?`
    );
  }
  let question = GATES[GATE_ID.review_approval].genericQuestion;
  if (handoff.certainty !== CERTAINTY.SURE) {
    question += ` Note: qa-reviewer flagged a high-risk concern (certainty=${handoff.certainty}) — ${deriveConcernFromHandoff(state.run_dir, STAGES.QA_REVIEWER)}`;
  }
  return askUser(state, GATE_ID.review_approval, question);
}

function processAfterTestWriter(state, handoff) {
  if (handoff.status === STATUS.ESCALATE || handoff.test_result === TEST_RESULT.FAIL) {
    state.escalations[STAGES.CODER] += 1;
    if (state.escalations[STAGES.CODER] < 3) {
      const reason = handoff.escalate_reason || deriveConcernFromHandoff(state.run_dir, STAGES.TEST_WRITER);
      return invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_FIX_TESTBUG, { escalate_reason: reason });
    }
    return askUser(state, GATE_ID.testwriter_cap, `The test-writer has sent this back to the coder ${state.escalations[STAGES.CODER]} times. How would you like to proceed?`);
  }
  if (handoff.certainty !== CERTAINTY.SURE) {
    const concern = deriveConcernFromHandoff(state.run_dir, STAGES.TEST_WRITER);
    return askUser(state, GATE_ID.testwriter_unsure, `The test-writer finished with certainty=${handoff.certainty}. ${concern} How would you like to proceed?`);
  }
  return invokeAgent(state, STAGES.DOCS_WRITER, TEMPLATES.DOCS_WRITER, {});
}

function processAfterDocsWriter(state) {
  const summary = composeSummary(state);
  state.awaiting = null;
  state.expected_handoff = null;
  state.gate = null;
  return { action: 'done', summary };
}

function routeAfterStage(state, stage, handoff) {
  switch (stage) {
    case STAGES.PLANNER:
      return processAfterPlanner(state, handoff);
    case STAGES.CODER:
      return processAfterCoder(state, handoff);
    case STAGES.QA_REVIEWER:
      return processAfterQaReviewer(state, handoff);
    case STAGES.TEST_WRITER:
      return processAfterTestWriter(state, handoff);
    case STAGES.DOCS_WRITER:
      return processAfterDocsWriter(state, handoff);
    default:
      throw new DriverError(`unknown stage "${stage}"`);
  }
}

function composeSummary(state) {
  const runDir = state.run_dir;
  let filesTouched = [];
  let testFiles = [];
  let testResult = 'unknown';
  let changelog = '';

  try {
    filesTouched = readHandoffJson(path.join(runDir, HANDOFF_FILE[STAGES.CODER])).files_touched || [];
  } catch {
    /* no coder handoff */
  }
  try {
    const t = readHandoffJson(path.join(runDir, HANDOFF_FILE[STAGES.TEST_WRITER]));
    testFiles = t.test_files || [];
    testResult = t.test_result || 'unknown';
  } catch {
    /* no test-writer handoff */
  }
  try {
    changelog = readHandoffJson(path.join(runDir, HANDOFF_FILE[STAGES.DOCS_WRITER])).changelog || '';
  } catch {
    /* no docs-writer handoff */
  }

  const lines = [];
  lines.push('## pipeline complete', '');
  lines.push(`run: ${runDir}/`);
  lines.push(SUMMARY_STAGES_LINE, '');
  lines.push('files written:');
  for (const f of [...filesTouched, ...testFiles]) lines.push(`- ${f}`);
  lines.push('');
  lines.push(`test result: ${testResult}`);
  lines.push(`changelog: ${changelog}`);
  lines.push('');
  lines.push('logs:');
  for (const f of SUMMARY_LOG_FILES) {
    if (fs.existsSync(path.join(runDir, f))) lines.push(`- ${path.join(runDir, f)}`);
  }
  return lines.join('\n');
}

function reRenderPendingInvoke(state) {
  const template = loadTemplate(state.pending_template);
  const renderVars = { run_dir: state.run_dir, ts: state.ts, args: state.args, ...(state.pending_vars || {}) };
  const rendered = renderTemplate(template, renderVars);
  return { action: ACTIONS.INVOKE_AGENT, agent: state.current_stage, task_prompt: rendered, run_dir: state.run_dir };
}

function seedState(ts, runDir, mode, args, currentStage, expectedHandoff) {
  return {
    ts,
    run_dir: runDir,
    created: nowIso(),
    mode,
    args,
    current_stage: currentStage,
    awaiting: AWAITING.AGENT_HANDOFF,
    expected_handoff: expectedHandoff,
    escalations: Object.fromEntries(ESCALATION_STAGES.map((s) => [s, 0])),
    gate: null,
    after_planner: AFTER_PLANNER.GATE,
    pending_template: null,
    pending_vars: {},
    history: [],
  };
}

function doStart(argsRaw) {
  if (argsRaw === undefined) return errorAction('start requires --args "<value>"');

  let mode;
  if (argsRaw.includes('/run-')) mode = MODE.RESUME;
  else if (argsRaw.endsWith('.md') || argsRaw.startsWith('/')) mode = MODE.DOC_FIRST;
  else mode = MODE.IDEA_FIRST;

  if (mode === MODE.RESUME) return doResume(argsRaw);

  const ts = nowTs();
  const runDir = `${WORKFLOW_DIR}/run-${ts}`;
  fs.mkdirSync(runDir, { recursive: true });

  const state = seedState(ts, runDir, mode, argsRaw, STAGES.PLANNER, HANDOFF_FILE[STAGES.PLANNER]);
  const templateName = mode === MODE.IDEA_FIRST ? TEMPLATES.PLANNER_IDEA_FIRST : TEMPLATES.PLANNER_DOC_FIRST;
  const action = invokeAgent(state, STAGES.PLANNER, templateName, {});
  saveState(runDir, state);

  action.run_dir = runDir;
  action.ts = ts;
  return action;
}

function doResume(argsRaw) {
  const runDir = stripTrailingSlash(argsRaw);
  const tsMatch = runDir.match(/run-(\d{8}-\d{6})/);
  const ts = tsMatch ? tsMatch[1] : '';

  let state = loadState(runDir);
  if (state) {
    state.run_dir = runDir;
    let action;
    if (state.awaiting === AWAITING.AGENT_HANDOFF) {
      const handoffPath = path.join(runDir, state.expected_handoff);
      if (fs.existsSync(handoffPath)) {
        action = doNext(runDir, false, undefined);
      } else {
        action = reRenderPendingInvoke(state);
      }
    } else if (state.awaiting === AWAITING.USER_RESPONSE) {
      const question = resumeGateQuestion(runDir, state.gate);
      action = askUser(state, state.gate, question);
      saveState(runDir, state);
    } else {
      return errorAction(`state at ${runDir} has unexpected awaiting value: ${state.awaiting}`);
    }
    if (action.action !== ACTIONS.ERROR) {
      action.run_dir = runDir;
      action.ts = state.ts || ts;
    }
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

  state = seedState(ts, runDir, MODE.RESUME, argsRaw, foundStage, HANDOFF_FILE[foundStage]);

  let handoff;
  try {
    handoff = readHandoffJson(path.join(runDir, HANDOFF_FILE[foundStage]));
  } catch (e) {
    return errorAction(`could not read/parse handoff at ${path.join(runDir, HANDOFF_FILE[foundStage])}: ${e.message}`);
  }
  const action = routeAfterStage(state, foundStage, handoff);
  state.history.push({ stage: foundStage, result: handoff.status || 'done', at: nowIso() });
  saveState(runDir, state);

  action.run_dir = runDir;
  action.ts = ts;
  return action;
}

function doNext(runDirRaw, hasUserResponse, userResponse) {
  const runDir = stripTrailingSlash(runDirRaw);
  const state = loadState(runDir);
  if (!state) return errorAction(`no state file found at ${statePath(runDir)}; run start first`);
  state.run_dir = runDir;

  let action;
  let historyEntry;

  if (state.awaiting === AWAITING.AGENT_HANDOFF) {
    const handoffPath = path.join(runDir, state.expected_handoff);
    let handoff;
    try {
      handoff = readHandoffJson(handoffPath);
    } catch (e) {
      return errorAction(`could not read/parse handoff at ${handoffPath}: ${e.message}`);
    }
    const stage = state.current_stage;
    action = routeAfterStage(state, stage, handoff);
    historyEntry = { stage, result: handoff.status || STATUS.DONE, at: nowIso() };
  } else if (state.awaiting === AWAITING.USER_RESPONSE) {
    if (!hasUserResponse) return errorAction('--user-response is required while awaiting a user response');
    const gateName = state.gate;
    const gate = GATES[gateName];
    if (!gate) return errorAction(`unknown gate "${gateName}" in state`);
    const { matched, followUp } = matchOption(userResponse, gate.options);
    if (!matched) {
      return errorAction(`unrecognized response "${userResponse}" for gate ${gateName}; expected one of: ${gate.options.join(', ')}`);
    }
    action = GATE_HANDLERS[gateName](state, matched, followUp);
    historyEntry = { stage: state.current_stage, result: `user:${matched}`, at: nowIso() };
  } else {
    return errorAction(`state at ${runDir} has unexpected awaiting value: ${state.awaiting}`);
  }

  state.history.push(historyEntry);
  saveState(runDir, state);
  return action;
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
  process.stdout.write(JSON.stringify({ action: ACTIONS.ERROR, error: e.message || String(e) }) + '\n');
  process.exit(1);
}
