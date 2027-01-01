import { fields, id, invalid, list, mapping, names, readYaml, text } from '../shared/schema.mjs';

export const CASES_SCHEMA = 'maa-scenarios/1';

export function validateCase(item, at) {
  fields(item, at, ['start', 'clicks', 'stopAfter', 'expect']);
  id(item.start, at + '.start');
  names(item.stopAfter, at + '.stopAfter');
  const edges = list(item.clicks, at + '.clicks');
  const targets = new Map();
  for (const [i, edge] of edges.entries()) {
    const key = at + '.clicks[' + i + ']';
    fields(edge, key, ['from', 'area', 'to']);
    id(edge.from, key + '.from');
    id(edge.to, key + '.to');
    if (!targets.has(edge.from)) targets.set(edge.from, []);
    targets.get(edge.from).push(edge.to);
    if (!Array.isArray(edge.area) || edge.area.length !== 4 ||
        edge.area.some((n, j) => !Number.isSafeInteger(n) || n < (j < 2 ? 0 : 1))) {
      invalid(key, 'expected area [x, y, width, height]');
    }
  }
  const { expect } = item;
  fields(expect, at + '.expect', ['final', 'nodes', 'never', 'clicks', 'inputs', 'transitions', 'recognition']);
  for (const op of list(expect.inputs, at + '.expect.inputs')) text(op, at + '.expect.inputs');
  id(expect.final, at + '.expect.final');
  const never = new Set(names(expect.never, at + '.expect.never'));
  for (const name of list(expect.nodes, at + '.expect.nodes')) {
    if (never.has(text(name, at + '.expect.nodes'))) invalid(at, 'required and forbidden node ' + name);
  }
  if (expect.clicks !== undefined && (!Number.isSafeInteger(expect.clicks) || expect.clicks < 0)) {
    invalid(at + '.expect.clicks', 'expected a non-negative integer');
  }
  const reachable = new Set([item.start]);
  for (const from of reachable) for (const target of targets.get(from) ?? []) reachable.add(target);
  if (!reachable.has(expect.final)) invalid(at, 'unreachable final frame ' + expect.final);
  for (const edge of edges) if (!reachable.has(edge.from)) invalid(at, 'unreachable frame ' + edge.from);
  const probes = new Set();
  for (const [i, probe] of list(expect.recognition, at + '.expect.recognition').entries()) {
    const key = at + '.expect.recognition[' + i + ']';
    fields(probe, key, ['frame', 'node', 'hit', 'box']);
    if (!reachable.has(id(probe.frame, key + '.frame'))) invalid(key, 'unreachable frame ' + probe.frame);
    const pair = JSON.stringify([probe.frame, text(probe.node, key + '.node')]);
    if (probes.has(pair)) invalid(key, 'duplicate recognition ' + pair);
    probes.add(pair);
    if (typeof probe.hit !== 'boolean') invalid(key, 'expected boolean hit');
    if (probe.box !== undefined && (!probe.hit || !Array.isArray(probe.box) || probe.box.length !== 4 ||
        probe.box.some((v, j) => !Number.isSafeInteger(v) || v < (j < 2 ? 0 : 1)))) {
      invalid(key, 'expected box [x, y, width, height] for a hit');
    }
  }
  for (const [i, step] of list(expect.transitions, at + '.expect.transitions').entries()) {
    const key = at + '.expect.transitions[' + i + ']';
    fields(step, key, ['from', 'to', 'frame', 'first', 'list']);
    if (step.list !== undefined && !['next', 'on_error'].includes(step.list)) invalid(key + '.list', 'expected next or on_error');
    if (step.first !== undefined && typeof step.first !== 'boolean') invalid(key, 'expected boolean first');
    for (const side of ['from', 'to']) {
      const name = text(step[side], key + '.' + side);
      if (never.has(name)) invalid(key, 'required and forbidden node ' + name);
    }
    if (step.frame !== undefined && !reachable.has(id(step.frame, key + '.frame'))) {
      invalid(key, 'unreachable frame ' + step.frame);
    }
  }
}

export function scenarioNodes({ stopAfter = [], expect }) {
  return [...stopAfter, ...(expect.nodes ?? []), ...(expect.never ?? []),
    ...(expect.recognition ?? []).map(probe => probe.node),
    ...(expect.transitions ?? []).flatMap(step => [step.from, step.to])];
}

export function parseCases(source) {
  const { raw, revision } = readYaml(source, CASES_SCHEMA, 'cases');
  fields(raw, 'cases', ['schema', 'cases']);
  mapping(raw.cases, 'cases');
  const cases = Object.create(null);
  for (const [key, item] of Object.entries(raw.cases)) {
    validateCase(item, 'cases.' + id(key, 'cases'));
    cases[key] = item;
  }
  return { cases, revision };
}

export function scenarioFrames(scenario) {
  return [...new Set([scenario.start, ...(scenario.clicks ?? []).map(edge => edge.to)])];
}

/** Project just the environment into MaaFrameworkBench FramesScreen[] in start-first order. */
export function scenarioScreens(scenario, frames) {
  validateCase(scenario, 'scenario');
  mapping(frames, 'frames');
  const screens = new Map();
  for (const name of scenarioFrames(scenario)) {
    if (!Object.hasOwn(frames, name)) invalid('frames', 'missing frame ' + name);
    screens.set(name, { name, path: text(frames[name], 'frames.' + name), transitions: [] });
  }
  for (const { from, area, to } of scenario.clicks ?? []) {
    screens.get(from).transitions.push({ area: [...area], target: to });
  }
  return [...screens.values()];
}
