import { isDeepStrictEqual } from 'node:util';
import { buildDifferences } from './behavior.mjs';
import { buildComparability } from './comparability.mjs';
import { loadReport, statusOf } from './report.mjs';

export const DIFF_SCHEMA = 'maa-scenario-diff/2';

function blocked(status) {
  return status === 'untestable' || status === 'error';
}

/** The whole verdict rule, in one place. Added/removed/not-run are set changes, not verdicts. */
function classify(before, after, caveats, hasDifferences) {
  if (!hasDifferences) return 'unchanged';
  if (blocked(before) || blocked(after)) return 'testability-change';
  if (caveats.length > 0) return 'inconclusive';
  if (before === 'passed' && after === 'failed') return 'regression';
  if (before === 'failed' && after === 'passed') return 'fixed';
  return 'behavior-change';
}

function compareMatched(id, a, b) {
  const before = statusOf(a, 'before'), after = statusOf(b, 'after');
  const caveats = [];
  buildComparability(a, b, caveats);
  const differences = buildDifferences(a, b, caveats);
  const hasDifferences = before !== after || Object.keys(differences).length > 0;
  return {
    id,
    verdict: classify(before, after, caveats, hasDifferences),
    status: { before, after },
    caveats,
    differences,
  };
}

function summarize(cases) {
  const summary = {
    compared: cases.length, unchanged: 0, regression: 0, fixed: 0,
    behaviorChange: 0, testabilityChange: 0, inconclusive: 0,
  };
  const keys = {
    unchanged: 'unchanged', regression: 'regression', fixed: 'fixed',
    'behavior-change': 'behaviorChange', 'testability-change': 'testabilityChange',
    inconclusive: 'inconclusive',
  };
  for (const item of cases) summary[keys[item.verdict]]++;
  return summary;
}

function uniqueStrings(values) {
  return [...new Set(values.filter(value => typeof value === 'string'))].sort();
}

/**
 * Compare two scenario reports without executing anything. Accepts single
 * `runScenario` results or a `run --json` collection. Matched cases are in
 * `cases`; added/removed/not-run are listed separately.
 */
export function compareScenarios(before, after, options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw Error('options: expected an object');
  for (const key of Object.keys(options)) if (key !== 'cases') throw Error('options.' + key + ': unknown option');
  const old = loadReport(before, 'before'), current = loadReport(after, 'after');
  if (old.kind !== current.kind) throw Error('before 与 after 的报告类型不一致：请比较同为单条结果或同为 run --json 报告');
  if (old.kind === 'single' && old.order[0] !== current.order[0]) {
    throw Error('单条场景结果的用例 ID 不一致：' + old.order[0] + ' / ' + current.order[0]);
  }
  const ids = [...old.order, ...current.order.filter(id => !old.cases.has(id))];
  let selected;
  if (options.cases !== undefined) {
    if (!Array.isArray(options.cases) || options.cases.some(id => typeof id !== 'string' || !id)) {
      throw Error('options.cases: expected a list of non-empty case ids');
    }
    selected = new Set(options.cases);
    const unknown = [...selected].filter(id => !old.cases.has(id) && !current.cases.has(id));
    if (unknown.length) throw Error('没有匹配的测试用例: ' + unknown.join(', '));
    if (!selected.size) throw Error('没有匹配的测试用例');
  }

  const cases = [], added = [], removed = [], notRun = [];
  for (const id of ids) {
    if (selected && !selected.has(id)) continue;
    const a = old.cases.get(id), b = current.cases.get(id);
    if (a && b) cases.push(compareMatched(id, a, b));
    else if (a) {
      if (current.scope && current.scope.catalog.includes(id)) notRun.push({ id, missing: 'after' });
      else removed.push(id);
    } else if (old.scope && old.scope.catalog.includes(id)) notRun.push({ id, missing: 'before' });
    else added.push(id);
  }

  const summary = summarize(cases);
  const changed = summary.unchanged !== summary.compared || added.length > 0 || removed.length > 0;

  const allBefore = [...old.cases.values()], allAfter = [...current.cases.values()];
  const framework = {
    before: uniqueStrings(allBefore.map(r => r.framework)),
    after: uniqueStrings(allAfter.map(r => r.framework)),
  };
  framework.changed = !isDeepStrictEqual(framework.before, framework.after);
  const resource = {
    before: uniqueStrings(allBefore.map(r => r.resourceHash)),
    after: uniqueStrings(allAfter.map(r => r.resourceHash)),
  };
  resource.changed = !isDeepStrictEqual(resource.before, resource.after);

  const coverage = scope => scope ? {
    selected: scope.selected.length, catalog: scope.catalog.length,
    partial: scope.selected.length < scope.catalog.length,
  } : null;

  return {
    schema: DIFF_SCHEMA,
    changed,
    summary,
    added,
    removed,
    notRun,
    coverage: { before: coverage(old.scope), after: coverage(current.scope) },
    environment: { framework, resource },
    cases,
  };
}
