// Parsing and validation of saved scenario reports. Kept free of execution,
// filesystem and native dependencies so comparison stays a pure function.
import { validateCase } from '../scenario/cases.mjs';

const STATUSES = new Set(['passed', 'failed', 'untestable', 'error']);

export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function invalid(side, message) {
  throw new Error(side + ': ' + message);
}

export function statusOf(report, side) {
  if (typeof report.status !== 'string') invalid(side, 'result needs a status');
  if (!STATUSES.has(report.status)) invalid(side, 'unknown result status ' + report.status);
  return report.status;
}

function arrayEntries(report, side, field, valid, description) {
  if (report[field] === undefined) return;
  if (!Array.isArray(report[field])) invalid(side, field + ' must be a list');
  for (const [index, item] of report[field].entries()) {
    if (!valid(item)) invalid(side, field + '[' + index + '] must be ' + description);
  }
}

// Validate only the shapes the comparer actually reads. A missing optional
// field becomes an evidence caveat later; a present but malformed one is a
// broken report and must fail before a baseline is compared.
function validateResultShapes(report, side) {
  arrayEntries(report, side, 'nodes', item => typeof item === 'string', 'a node name');
  arrayEntries(report, side, 'operations', item => {
    if (!isObject(item) || typeof item.op !== 'string') return false;
    if (item.op !== 'click' && item.op !== 'swipe') return true;
    if (!Object.hasOwn(item, 'region')) return false;
    if (item.region !== null && (!Number.isSafeInteger(item.region) || item.region < 0)) return false;
    if (typeof item.matched !== 'boolean' || typeof item.moved !== 'boolean') return false;
    // A hit names the region it landed in; a miss cannot name one.
    return item.matched ? Number.isSafeInteger(item.region) : item.region === null;
  }, 'an operation with a region consistent with matched');
  arrayEntries(report, side, 'transitions', item => isObject(item) &&
    typeof item.from === 'string' && typeof item.to === 'string' && typeof item.completed === 'boolean',
  'a transition with from, to and completed');
  arrayEntries(report, side, 'executions', item => isObject(item) && typeof item.node === 'string' &&
    typeof item.completed === 'boolean', 'an execution with node and completed');
  arrayEntries(report, side, 'recognition', item => isObject(item) &&
    typeof item.frame === 'string' && typeof item.node === 'string', 'a recognition with frame and node');
  arrayEntries(report, side, 'unavailable', item => isObject(item) && typeof item.node === 'string', 'an unavailable node');
  arrayEntries(report, side, 'unsupportedActions', item => typeof item === 'string', 'an unsupported action');
  arrayEntries(report, side, 'issues', item => isObject(item), 'an issue object');

  if (Array.isArray(report.executions) && report.executions.length) {
    const isId = value => (typeof value === 'string' && value.length > 0) || Number.isSafeInteger(value);
    if (!isId(report.taskId)) invalid(side, 'executions need a top-level taskId');
    for (const [index, execution] of report.executions.entries()) {
      if (!isId(execution.taskId)) invalid(side, 'executions[' + index + '] needs a taskId');
    }
  }

  // The snapshot is the comparison's definition evidence; reuse the same
  // case grammar as the scenario reader rather than maintaining a second one.
  if (report.scenario !== undefined && report.scenario !== null) {
    try {
      validateCase(report.scenario, 'scenario');
    } catch (error) {
      invalid(side, error.message);
    }
  }
}

// Error text and missing-dependency reasons can contain temporary paths or
// coordinates. Normalize those before comparing; structured issues already
// omit pointer coordinates.
export function normalizeText(value) {
  if (typeof value !== 'string') return value;
  const shorten = path => '<path>/' + (path.split(/[\\/]/).filter(Boolean).at(-1) ?? '');
  return value
    .replace(/\(\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*\)/g, '(<x>, <y>)')
    .replace(/[A-Za-z]:[\\/][^\r\n，。；：、（）()"'<>|*?]+/g, shorten)
    .replace(/(^|[\s：:（("'，。；、])((?:\/[^\s\/:*?"<>|，。；：、（）()]+)+\/?)/g,
      (_, prefix, path) => prefix + shorten(path))
    .replace(/maafw-test-agent-\d+-\d+\.log/g, 'maafw-test-agent-<pid>-<n>.log');
}

export function issueView(issue) {
  if (!isObject(issue)) return issue;
  const copy = { ...issue };
  if (typeof copy.reason === 'string') copy.reason = normalizeText(copy.reason);
  if (typeof copy.error === 'string') copy.error = normalizeText(copy.error);
  return copy;
}

function parseScope(scope, side) {
  if (!isObject(scope) || !Array.isArray(scope.catalog) || !Array.isArray(scope.selected)) {
    invalid(side, 'scope needs catalog and selected case lists');
  }
  for (const value of [...scope.catalog, ...scope.selected]) {
    if (typeof value !== 'string' || !value) invalid(side, 'scope case ids must be non-empty strings');
  }
  const catalog = new Set(scope.catalog), selected = new Set(scope.selected);
  if (catalog.size !== scope.catalog.length || selected.size !== scope.selected.length) invalid(side, 'duplicate case id in scope');
  for (const id of selected) if (!catalog.has(id)) invalid(side, 'selected case is not in catalog: ' + id);
  return { catalog: [...scope.catalog], selected: [...scope.selected] };
}

export function loadReport(report, side) {
  if (!isObject(report)) invalid(side, 'expected a scenario report object');
  if (Array.isArray(report.results)) {
    if (report.schema !== 'maa-scenario-run/1') invalid(side, 'unsupported report schema');
    if (!report.results.length) invalid(side, 'report has no results');
    if (report.scope === undefined) invalid(side, 'batch report needs a scope');
    const scope = parseScope(report.scope, side);
    const cases = new Map(), order = [];
    for (const [index, result] of report.results.entries()) {
      if (!isObject(result)) invalid(side, 'results[' + index + '] is not an object');
      if (typeof result.id !== 'string' || !result.id) invalid(side, 'results[' + index + '] needs an id');
      if (cases.has(result.id)) invalid(side, 'duplicate case ' + result.id);
      const resultSide = side + ' results[' + index + ']';
      statusOf(result, resultSide);
      validateResultShapes(result, resultSide);
      cases.set(result.id, result);
      order.push(result.id);
    }
    // A selected case without a result is a damaged report, not an unexecuted
    // case. Unrun cases are only those absent from `selected` but in catalog.
    for (const id of scope.selected) {
      if (!cases.has(id)) invalid(side, 'selected case has no result: ' + id);
    }
    const selected = new Set(scope.selected);
    for (const id of cases.keys()) {
      if (!selected.has(id)) invalid(side, 'result is outside the selected scope: ' + id);
    }
    return { kind: 'collection', cases, order, scope };
  }
  if (report.schema === 'maa-scenario-result/1') {
    const id = report.id === undefined ? null : report.id;
    if (id !== null && (typeof id !== 'string' || !id)) invalid(side, 'invalid case id');
    statusOf(report, side);
    validateResultShapes(report, side);
    return { kind: 'single', cases: new Map([[id, report]]), order: [id], scope: null };
  }
  invalid(side, 'expected a maa-scenario-result/1 result or a run --json report');
}
