#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKFLOW_DIR = '{workflow-dir}';
const STATE_FILENAME = '.forge-state.json';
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
  return { action: 'error', error: message };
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
  const why = extractSection(narrativeText, 'why-handover');
  if (why) return why;
  const issues = extractField(narrativeText, 'open-issues');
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

const GATE_HANDOFF_STAGE = {
  plan_approval: 'planner',
  coder_unsure: 'coder',
  review_approval: 'qa-reviewer',
  testwriter_unsure: 'test-writer',
};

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
    case 'plan_approval': {
      let question = 'Plan ready for review — how would you like to proceed?';
      if (handoff.certainty !== 'sure') {
        question += ` Note: planner flagged certainty=${handoff.certainty} — ${concern}`;
      }
      return question;
    }
    case 'coder_unsure':
      return `The coder finished with certainty=${handoff.certainty}. ${concern} How would you like to proceed?`;
    case 'review_approval': {
      let question = 'Review findings ready — how would you like to proceed?';
      if (handoff.certainty !== 'sure') {
        question += ` Note: qa-reviewer flagged a high-risk concern (certainty=${handoff.certainty}) — ${concern}`;
      }
      return question;
    }
    case 'testwriter_unsure':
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
  state.awaiting = 'agent_handoff';
  state.expected_handoff = `${agent}.md`;
  state.gate = null;
  state.pending_template = templateName;
  state.pending_vars = vars;
  return { action: 'invoke_agent', agent, task_prompt: rendered, run_dir: state.run_dir };
}

function askUser(state, gateName, question) {
  const gate = GATES[gateName];
  if (!gate) throw new DriverError(`unknown gate "${gateName}"`);
  state.awaiting = 'user_response';
  state.gate = gateName;
  state.expected_handoff = null;
  const action = { action: 'ask_user', header: gate.header, question: question || gate.genericQuestion, options: gate.options };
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

const GATES = {
  plan_approval: {
    header: 'Plan review',
    options: ['Approve', 'Revise', 'Abort'],
    followUp: 'What corrections should the planner make?',
    genericQuestion: 'Plan ready for review — how would you like to proceed?',
    handle(state, option, followUp) {
      if (option === 'Approve') return invokeAgent(state, 'coder', 'coder-implement.md', {});
      if (option === 'Revise') {
        state.escalations.planner += 1;
        if (state.escalations.planner < 3) {
          state.after_planner = 'gate';
          return invokeAgent(state, 'planner', 'planner-revise.md', { correction: followUp || '' });
        }
        return askUser(state, 'plan_revise_cap');
      }
      return { action: 'abort', reason: 'pipeline aborted at plan approval.' };
    },
  },
  plan_revise_cap: {
    header: 'Plan revision limit reached',
    options: ['Proceed anyway', 'Abort'],
    genericQuestion: 'The plan revision limit (3) has been reached. How would you like to proceed?',
    handle(state, option) {
      if (option === 'Proceed anyway') return invokeAgent(state, 'coder', 'coder-implement.md', {});
      return { action: 'abort', reason: 'pipeline aborted at plan approval (revision cap reached).' };
    },
  },
  planner_escalation_cap: {
    header: 'Escalation limit reached',
    options: ['Proceed anyway', 'Abort'],
    genericQuestion: 'The planner escalation limit (3) has been reached. How would you like to proceed?',
    handle(state, option) {
      if (option === 'Proceed anyway') return invokeAgent(state, 'qa-reviewer', 'qa-reviewer.md', {});
      return { action: 'abort', reason: 'pipeline aborted (planner escalation cap reached).' };
    },
  },
  coder_unsure: {
    header: 'Coder uncertain',
    options: ['Go back to planner', 'Proceed anyway', 'Clarify'],
    followUp: 'What clarification should the coder receive?',
    genericQuestion: 'The coder finished without full certainty. How would you like to proceed?',
    handle(state, option, followUp) {
      if (option === 'Go back to planner') {
        state.escalations.planner += 1;
        if (state.escalations.planner < 3) {
          state.after_planner = 'coder';
          const reason = deriveConcernFromHandoff(state.run_dir, 'coder');
          return invokeAgent(state, 'planner', 'planner-escalation.md', { escalate_reason: reason });
        }
        return askUser(state, 'planner_escalation_cap');
      }
      if (option === 'Proceed anyway') return invokeAgent(state, 'qa-reviewer', 'qa-reviewer.md', {});
      state.escalations.coder += 1;
      if (state.escalations.coder < 3) {
        return invokeAgent(state, 'coder', 'coder-clarify.md', { clarification: followUp || '' });
      }
      return askUser(state, 'coder_clarify_cap');
    },
  },
  coder_clarify_cap: {
    header: 'Clarify limit reached',
    options: ['Proceed anyway', 'Abort'],
    genericQuestion: 'The coder clarify limit (3) has been reached. How would you like to proceed?',
    handle(state, option) {
      if (option === 'Proceed anyway') return invokeAgent(state, 'qa-reviewer', 'qa-reviewer.md', {});
      return { action: 'abort', reason: 'pipeline aborted (coder clarify cap reached).' };
    },
  },
  review_approval: {
    header: 'Review approval',
    options: ['Approve', 'Fix', 'Abort'],
    followUp: 'What fix instruction should the coder apply?',
    genericQuestion: 'Review findings ready — how would you like to proceed?',
    handle(state, option, followUp) {
      if (option === 'Approve') return invokeAgent(state, 'test-writer', 'test-writer.md', {});
      if (option === 'Fix') {
        state.escalations.coder += 1;
        if (state.escalations.coder < 3) {
          return invokeAgent(state, 'coder', 'coder-fix-user.md', { instruction: followUp || '' });
        }
        return askUser(state, 'coder_fix_cap');
      }
      return { action: 'abort', reason: 'pipeline aborted at review approval.' };
    },
  },
  coder_fix_cap: {
    header: 'Fix limit reached',
    options: ['Proceed anyway', 'Abort'],
    genericQuestion: 'The coder fix limit (3) has been reached. How would you like to proceed?',
    handle(state, option) {
      if (option === 'Proceed anyway') return invokeAgent(state, 'test-writer', 'test-writer.md', {});
      return { action: 'abort', reason: 'pipeline aborted (coder fix cap reached).' };
    },
  },
  testwriter_cap: {
    header: 'Fix limit reached',
    options: ['Proceed anyway', 'Abort'],
    genericQuestion: 'The test-writer fix limit (3) has been reached. How would you like to proceed?',
    handle(state, option) {
      if (option === 'Proceed anyway') return invokeAgent(state, 'docs-writer', 'docs-writer.md', {});
      return { action: 'abort', reason: 'pipeline aborted (test-writer fix cap reached).' };
    },
  },
  testwriter_unsure: {
    header: 'Test-writer uncertain',
    options: ['Proceed anyway', 'Fix issue', 'Abort'],
    genericQuestion: 'The test-writer finished without full certainty. How would you like to proceed?',
    handle(state, option) {
      if (option === 'Proceed anyway') return invokeAgent(state, 'docs-writer', 'docs-writer.md', {});
      if (option === 'Fix issue') {
        state.escalations.coder += 1;
        if (state.escalations.coder < 3) {
          const reason = deriveConcernFromHandoff(state.run_dir, 'test-writer');
          return invokeAgent(state, 'coder', 'coder-fix-testbug.md', { escalate_reason: reason });
        }
        return askUser(state, 'testwriter_cap');
      }
      return { action: 'abort', reason: 'pipeline aborted at test review.' };
    },
  },
};

function processAfterPlanner(state, handoff) {
  if (state.after_planner === 'coder') {
    state.after_planner = 'gate';
    return invokeAgent(state, 'coder', 'coder-implement.md', {});
  }
  let question = 'Plan ready for review — how would you like to proceed?';
  if (handoff.certainty !== 'sure') {
    question += ` Note: planner flagged certainty=${handoff.certainty} — ${deriveConcernFromHandoff(state.run_dir, 'planner')}`;
  }
  return askUser(state, 'plan_approval', question);
}

function processAfterCoder(state, handoff) {
  if (handoff.status === 'escalate' && handoff.escalate_to === 'planner') {
    state.escalations.planner += 1;
    if (state.escalations.planner < 3) {
      state.after_planner = 'coder';
      return invokeAgent(state, 'planner', 'planner-escalation.md', { escalate_reason: handoff.escalate_reason || '' });
    }
    return askUser(
      state,
      'planner_escalation_cap',
      `The coder has escalated to the planner ${state.escalations.planner} times over: ${handoff.escalate_reason || 'unspecified'}. How would you like to proceed?`
    );
  }
  if (handoff.certainty !== 'sure') {
    const concern = deriveConcernFromHandoff(state.run_dir, 'coder');
    return askUser(state, 'coder_unsure', `The coder finished with certainty=${handoff.certainty}. ${concern} How would you like to proceed?`);
  }
  return invokeAgent(state, 'qa-reviewer', 'qa-reviewer.md', {});
}

function processAfterQaReviewer(state, handoff) {
  if (handoff.status === 'escalate' && handoff.escalate_to === 'coder') {
    state.escalations.coder += 1;
    if (state.escalations.coder < 3) {
      return invokeAgent(state, 'coder', 'coder-fix-review.md', {});
    }
    return askUser(
      state,
      'coder_fix_cap',
      `The qa-reviewer has sent this back to the coder ${state.escalations.coder} times over: ${handoff.escalate_reason || 'unspecified'}. How would you like to proceed?`
    );
  }
  let question = 'Review findings ready — how would you like to proceed?';
  if (handoff.certainty !== 'sure') {
    question += ` Note: qa-reviewer flagged a high-risk concern (certainty=${handoff.certainty}) — ${deriveConcernFromHandoff(state.run_dir, 'qa-reviewer')}`;
  }
  return askUser(state, 'review_approval', question);
}

function processAfterTestWriter(state, handoff) {
  if (handoff.status === 'escalate' || handoff.test_result === 'fail') {
    state.escalations.coder += 1;
    if (state.escalations.coder < 3) {
      const reason = handoff.escalate_reason || deriveConcernFromHandoff(state.run_dir, 'test-writer');
      return invokeAgent(state, 'coder', 'coder-fix-testbug.md', { escalate_reason: reason });
    }
    return askUser(state, 'testwriter_cap', `The test-writer has sent this back to the coder ${state.escalations.coder} times. How would you like to proceed?`);
  }
  if (handoff.certainty !== 'sure') {
    const concern = deriveConcernFromHandoff(state.run_dir, 'test-writer');
    return askUser(state, 'testwriter_unsure', `The test-writer finished with certainty=${handoff.certainty}. ${concern} How would you like to proceed?`);
  }
  return invokeAgent(state, 'docs-writer', 'docs-writer.md', {});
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
    case 'planner':
      return processAfterPlanner(state, handoff);
    case 'coder':
      return processAfterCoder(state, handoff);
    case 'qa-reviewer':
      return processAfterQaReviewer(state, handoff);
    case 'test-writer':
      return processAfterTestWriter(state, handoff);
    case 'docs-writer':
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
    filesTouched = readHandoffJson(path.join(runDir, 'coder.md')).files_touched || [];
  } catch {
    /* no coder handoff */
  }
  try {
    const t = readHandoffJson(path.join(runDir, 'test-writer.md'));
    testFiles = t.test_files || [];
    testResult = t.test_result || 'unknown';
  } catch {
    /* no test-writer handoff */
  }
  try {
    changelog = readHandoffJson(path.join(runDir, 'docs-writer.md')).changelog || '';
  } catch {
    /* no docs-writer handoff */
  }

  const lines = [];
  lines.push('## pipeline complete', '');
  lines.push(`run: ${runDir}/`);
  lines.push('stages: planner -> coder -> qa-reviewer -> test-writer -> docs', '');
  lines.push('files written:');
  for (const f of [...filesTouched, ...testFiles]) lines.push(`- ${f}`);
  lines.push('');
  lines.push(`test result: ${testResult}`);
  lines.push(`changelog: ${changelog}`);
  lines.push('');
  lines.push('logs:');
  for (const f of ['planner.md', 'coder.md', 'qa-reviewer.md', 'review-findings.md', 'test-writer.md', 'docs-writer.md']) {
    if (fs.existsSync(path.join(runDir, f))) lines.push(`- ${path.join(runDir, f)}`);
  }
  return lines.join('\n');
}

function reRenderPendingInvoke(state) {
  const template = loadTemplate(state.pending_template);
  const renderVars = { run_dir: state.run_dir, ts: state.ts, args: state.args, ...(state.pending_vars || {}) };
  const rendered = renderTemplate(template, renderVars);
  return { action: 'invoke_agent', agent: state.current_stage, task_prompt: rendered, run_dir: state.run_dir };
}

function seedState(ts, runDir, mode, args, currentStage, expectedHandoff) {
  return {
    ts,
    run_dir: runDir,
    created: nowIso(),
    mode,
    args,
    current_stage: currentStage,
    awaiting: 'agent_handoff',
    expected_handoff: expectedHandoff,
    escalations: { planner: 0, coder: 0, 'qa-reviewer': 0, 'test-writer': 0 },
    gate: null,
    after_planner: 'gate',
    pending_template: null,
    pending_vars: {},
    history: [],
  };
}

function doStart(argsRaw) {
  if (argsRaw === undefined) return errorAction('start requires --args "<value>"');

  let mode;
  if (argsRaw.includes('/run-')) mode = 'resume';
  else if (argsRaw.endsWith('.md') || argsRaw.startsWith('/')) mode = 'doc-first';
  else mode = 'idea-first';

  if (mode === 'resume') return doResume(argsRaw);

  const ts = nowTs();
  const runDir = `${WORKFLOW_DIR}/run-${ts}`;
  fs.mkdirSync(runDir, { recursive: true });

  const state = seedState(ts, runDir, mode, argsRaw, 'planner', 'planner.md');
  const templateName = mode === 'idea-first' ? 'planner-idea-first.md' : 'planner-doc-first.md';
  const action = invokeAgent(state, 'planner', templateName, {});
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
    if (state.awaiting === 'agent_handoff') {
      const handoffPath = path.join(runDir, state.expected_handoff);
      if (fs.existsSync(handoffPath)) {
        action = doNext(runDir, false, undefined);
      } else {
        action = reRenderPendingInvoke(state);
      }
    } else if (state.awaiting === 'user_response') {
      const question = resumeGateQuestion(runDir, state.gate);
      action = askUser(state, state.gate, question);
      saveState(runDir, state);
    } else {
      return errorAction(`state at ${runDir} has unexpected awaiting value: ${state.awaiting}`);
    }
    if (action.action !== 'error') {
      action.run_dir = runDir;
      action.ts = state.ts || ts;
    }
    return action;
  }

  const scanOrder = ['test-writer', 'qa-reviewer', 'coder', 'planner'];
  let foundStage = null;
  for (const stage of scanOrder) {
    if (fs.existsSync(path.join(runDir, `${stage}.md`))) {
      foundStage = stage;
      break;
    }
  }
  if (!foundStage) {
    return { action: 'abort', reason: `no completed steps found in ${runDir}` };
  }

  state = seedState(ts, runDir, 'resume', argsRaw, foundStage, `${foundStage}.md`);

  let handoff;
  try {
    handoff = readHandoffJson(path.join(runDir, `${foundStage}.md`));
  } catch (e) {
    return errorAction(`could not read/parse handoff at ${path.join(runDir, `${foundStage}.md`)}: ${e.message}`);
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

  if (state.awaiting === 'agent_handoff') {
    const handoffPath = path.join(runDir, state.expected_handoff);
    let handoff;
    try {
      handoff = readHandoffJson(handoffPath);
    } catch (e) {
      return errorAction(`could not read/parse handoff at ${handoffPath}: ${e.message}`);
    }
    const stage = state.current_stage;
    action = routeAfterStage(state, stage, handoff);
    historyEntry = { stage, result: handoff.status || 'done', at: nowIso() };
  } else if (state.awaiting === 'user_response') {
    if (!hasUserResponse) return errorAction('--user-response is required while awaiting a user response');
    const gateName = state.gate;
    const gate = GATES[gateName];
    if (!gate) return errorAction(`unknown gate "${gateName}" in state`);
    const { matched, followUp } = matchOption(userResponse, gate.options);
    if (!matched) {
      return errorAction(`unrecognized response "${userResponse}" for gate ${gateName}; expected one of: ${gate.options.join(', ')}`);
    }
    action = gate.handle(state, matched, followUp);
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
  process.exit(action.action === 'error' ? 1 : 0);
}

try {
  main();
} catch (e) {
  process.stdout.write(JSON.stringify({ action: 'error', error: e.message || String(e) }) + '\n');
  process.exit(1);
}
