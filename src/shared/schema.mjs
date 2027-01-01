import { createHash } from 'node:crypto';
import YAML from 'yaml';

const ID = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/;

export function invalid(where, message) {
  throw new Error(where + ': ' + message);
}

export function mapping(value, at) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(at, 'expected a mapping');
}

export function fields(value, at, allowed) {
  mapping(value, at);
  for (const name of Object.keys(value)) {
    if (!allowed.includes(name)) invalid(at + '.' + name, 'unknown field');
  }
}

export function text(value, at) {
  if (typeof value !== 'string' || !value.trim()) invalid(at, 'expected non-empty text');
  return value;
}

export function id(value, at) {
  if (typeof value !== 'string' || !ID.test(value)) invalid(at, 'invalid id');
  return value;
}

export function list(value, at) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) invalid(at, 'expected a list');
  return value;
}

export function unique(seen, key, at) {
  if (seen.has(key)) invalid(at, 'duplicate ' + key);
  seen.add(key);
}

export function names(value, at) {
  const seen = new Set();
  for (const item of list(value, at)) unique(seen, text(item, at), at);
  return [...seen];
}

export function readYaml(source, schema, at) {
  if (typeof source !== 'string' || Buffer.byteLength(source) > 1024 * 1024) invalid(at, 'expected YAML up to 1 MiB');
  const doc = YAML.parseDocument(source, { uniqueKeys: true, version: '1.2' });
  const problem = doc.errors[0] ?? doc.warnings[0];
  if (problem) invalid(at, problem.message);
  YAML.visit(doc, (_, node, parents) => {
    if (parents.length > 48) invalid(at, 'YAML nesting exceeds 48 levels');
    if (YAML.isAlias(node) || node?.anchor || node?.tag) invalid(at, 'unsupported YAML alias, anchor or tag');
    if (YAML.isPair(node) && typeof node.key?.value !== 'string') invalid(at, 'expected string keys');
  });
  const raw = doc.toJS({ maxAliasCount: 0 });
  if (raw?.schema !== schema) invalid('schema', 'expected ' + schema);
  return { raw, revision: createHash('sha256').update(source).digest('hex') };
}
