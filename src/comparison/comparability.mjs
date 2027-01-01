import { isDeepStrictEqual } from 'node:util';
import { scenarioDefinition, scenarioExpectation } from '../scenario/normalize.mjs';
import { isObject } from './report.mjs';

const HEX = /^[a-f0-9]{64}$/;

function hasScenario(report) {
  return isObject(report.scenario) && isObject(report.scenario.expect) && typeof report.scenario.start === 'string';
}

function requiredFrames(scenario) {
  const names = [scenario.start, ...(Array.isArray(scenario.clicks) ? scenario.clicks.map(click => click?.to) : [])];
  return [...new Set(names.filter(name => typeof name === 'string' && name))];
}

function missing(caveats, field, aOk, bOk) {
  caveats.push({ code: 'evidence', field, missing: !aOk && !bOk ? 'both' : !aOk ? 'before' : 'after' });
}

function frameProblem(report) {
  if (!isObject(report.frameHashes)) return { missing: 'all' };
  const entries = Object.entries(report.frameHashes);
  const invalid = entries.filter(([, value]) => typeof value !== 'string' || !HEX.test(value)).map(([key]) => key).sort();
  const missing = [];
  if (hasScenario(report)) {
    for (const name of requiredFrames(report.scenario)) {
      if (!Object.hasOwn(report.frameHashes, name)) missing.push(name);
    }
  } else if (!entries.length) return { missing: 'all' };
  missing.sort();
  if (!entries.length) return { missing: 'all' };
  if (missing.length || invalid.length) {
    return { ...(missing.length && { missing }), ...(invalid.length && { invalid }) };
  }
  return null;
}

function compareFrames(a, b, caveats) {
  const pa = frameProblem(a), pb = frameProblem(b);
  if (pa || pb) {
    if (pa) caveats.push({ code: 'evidence', field: 'frames', side: 'before', ...pa });
    if (pb) caveats.push({ code: 'evidence', field: 'frames', side: 'after', ...pb });
    return;
  }
  const keysA = Object.keys(a.frameHashes), keysB = Object.keys(b.frameHashes);
  for (const frame of keysB) if (!Object.hasOwn(a.frameHashes, frame)) caveats.push({ code: 'frames', frame, change: 'added' });
  for (const frame of keysA) {
    if (!Object.hasOwn(b.frameHashes, frame)) caveats.push({ code: 'frames', frame, change: 'removed' });
    else if (a.frameHashes[frame] !== b.frameHashes[frame]) caveats.push({ code: 'frames', frame, change: 'changed' });
  }
}

/**
 * Check whether the two runs tested the same thing (entry, framework, inputs,
 * expectation, screenshots) and append structured caveats for anything that
 * prevents attributing differences to the pipeline.
 */
export function buildComparability(a, b, caveats) {
  if (typeof a.entry === 'string' && typeof b.entry === 'string') {
    if (a.entry !== b.entry) caveats.push({ code: 'entry', before: a.entry, after: b.entry });
  } else missing(caveats, 'entry', typeof a.entry === 'string', typeof b.entry === 'string');

  if (typeof a.framework === 'string' && typeof b.framework === 'string') {
    if (a.framework !== b.framework) caveats.push({ code: 'framework', before: a.framework, after: b.framework });
  } else missing(caveats, 'framework', typeof a.framework === 'string', typeof b.framework === 'string');

  const scenarioA = hasScenario(a) ? a.scenario : null;
  const scenarioB = hasScenario(b) ? b.scenario : null;
  const optionsA = isObject(a.options) && typeof a.options.allowMissingResources === 'boolean' ? a.options : null;
  const optionsB = isObject(b.options) && typeof b.options.allowMissingResources === 'boolean' ? b.options : null;
  if (!scenarioA || !scenarioB) missing(caveats, 'scenario', !!scenarioA, !!scenarioB);
  if (!optionsA || !optionsB) missing(caveats, 'options', !!optionsA, !!optionsB);

  if (scenarioA && scenarioB) {
    const defA = scenarioDefinition(scenarioA, optionsA ?? {});
    const defB = scenarioDefinition(scenarioB, optionsB ?? {});
    for (const field of ['start', 'clicks', 'stopAfter']) {
      if (!isDeepStrictEqual(defA[field], defB[field])) {
        caveats.push({ code: 'definition', field, before: defA[field], after: defB[field] });
      }
    }
    if (optionsA && optionsB && defA.allowMissingResources !== defB.allowMissingResources) {
      caveats.push({
        code: 'definition', field: 'allowMissingResources',
        before: defA.allowMissingResources, after: defB.allowMissingResources,
      });
    }
    const expectA = scenarioExpectation(scenarioA), expectB = scenarioExpectation(scenarioB);
    for (const field of new Set([...Object.keys(expectA), ...Object.keys(expectB)])) {
      if (!isDeepStrictEqual(expectA[field], expectB[field])) {
        caveats.push({ code: 'expectation', field, before: expectA[field], after: expectB[field] });
      }
    }
  }

  compareFrames(a, b, caveats);
}
