// Stable canonical text for comparing normalized scenario data. Key order is not semantic.
export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key =>
      JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(value) ?? 'null';
}

function dropUndefined(value) {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined));
}

function sortedItems(items) {
  return [...items].sort((left, right) => canonical(left) < canonical(right) ? -1 : canonical(left) > canonical(right) ? 1 : 0);
}

/** Execution inputs, including run options that change what counts as a test. */
export function scenarioDefinition(scenario, options = {}) {
  return {
    start: scenario.start,
    clicks: (scenario.clicks ?? []).map(({ from, area, to }) => ({ from, area, to })),
    stopAfter: [...scenario.stopAfter ?? []],
    allowMissingResources: !!options.allowMissingResources,
  };
}

/**
 * Omitted optional assertion lists mean the same as empty lists. `never`,
 * `transitions` and `recognition` are independent checks, so their array order
 * is not semantic; normalize it. `first: false` is the same as omitting first.
 * `nodes` and `inputs` are ordered and stay as written.
 */
export function scenarioExpectation(scenario) {
  const { nodes, never, transitions, recognition, ...rest } = scenario.expect;
  const steps = (transitions ?? []).map(step => {
    const copy = dropUndefined(step);
    if (copy.first === false) delete copy.first;
    return copy;
  });
  return {
    ...rest,
    nodes: [...nodes ?? []],
    never: sortedItems([...new Set(never ?? [])]),
    transitions: sortedItems(steps),
    recognition: sortedItems((recognition ?? []).map(dropUndefined)),
  };
}
