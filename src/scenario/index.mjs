import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { invalid, list, text } from '../shared/schema.mjs';
import { execute } from '../execution/subprocess.mjs';
import { scenarioNodes, scenarioScreens } from './cases.mjs';
import { evaluateScenario } from './evaluate.mjs';

export { CASES_SCHEMA, parseCases, scenarioFrames, scenarioNodes, scenarioScreens } from './cases.mjs';
export { evaluateScenario };
export { compareScenarios } from '../comparison/scenario.mjs';
// Keep the original scenario API for consumers that also run standalone probes.
export { probeSamples, recognizeFrames } from '../recognition/frames.mjs';

/** Runs from explicit local inputs. No plan, UI, live device or project agent required. */
export async function runScenario({ entry, bundles, frames, scenario: inputScenario, runtime, timeoutMs = 30000, allowMissingResources = false, agents = [] }) {
  // The report owns a snapshot. Callers may reuse and edit their scenario object
  // for the next run without rewriting the scenario recorded in the earlier one.
  const scenario = structuredClone(inputScenario);
  text(entry, 'entry');
  const screens = scenarioScreens(scenario, frames);
  if (!list(bundles, 'bundles').length) invalid('bundles', 'no resource bundles');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) invalid('timeoutMs', 'invalid timeout');
  if (!Array.isArray(agents)) invalid('agents', 'expected a list');
  for (const screen of screens) screen.path = realpathSync(screen.path);
  const actual = await execute({
    runtime, probes: scenario.expect.recognition, allowMissingResources, agents,
    entry, bundles: bundles.map(dir => realpathSync(dir)), screens, stopAfter: scenario.stopAfter, required: scenarioNodes(scenario),
  }, timeoutMs);
  const revision = createHash('sha256').update(JSON.stringify(scenario)).digest('hex');
  const options = { allowMissingResources: !!allowMissingResources };
  return { schema: 'maa-scenario-result/1', entry, revision, scenario, options,
    ...actual, ...evaluateScenario(scenario, actual) };
}
