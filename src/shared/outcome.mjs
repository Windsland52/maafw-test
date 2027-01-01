// A missing observation cannot establish a business failure or a recovery.
export function verdict(failures, untestable = false) {
  const status = untestable ? 'untestable' : failures.length ? 'failed' : 'passed';
  return { status, passed: status === 'passed', failures };
}

export function summarize(results) {
  const states = new Set(results.map(r => r.status));
  const status = ['error', 'untestable', 'failed'].find(s => states.has(s)) ?? 'passed';
  return { status, passed: status === 'passed' };
}

export function exitCode(status) {
  return status === 'passed' ? 0 : status === 'failed' ? 1 : 2;
}
