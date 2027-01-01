import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fields, id, invalid, mapping, names, readYaml, text } from '../shared/schema.mjs';

export const SAMPLES_SCHEMA = 'maa-samples/1';

function entries(value, at) {
  mapping(value, at);
  const pairs = Object.entries(value);
  if (!pairs.length) invalid(at, 'expected at least one item');
  for (const [key] of pairs) id(key, at);
  return pairs;
}

function area(rect, at) {
  if (!Array.isArray(rect) || rect.length !== 4 ||
      rect.some((v, i) => !Number.isSafeInteger(v) || v < (i < 2 ? 0 : 1))) invalid(at, 'expected [x, y, width, height]');
}

function validate(expect, at) {
  fields(expect, at, ['hit', 'text', 'box', 'action']);
  if (typeof expect.hit !== 'boolean') invalid(at, 'expected boolean hit');
  if (!expect.hit && Object.keys(expect).length > 1) invalid(at, 'a miss must not expect text, box or action');
  if (expect.text !== undefined) text(expect.text, at + '.text');
  if (expect.box !== undefined) area(expect.box, at + '.box');
  const action = expect.action;
  if (action === undefined || action === 'none') return;
  fields(action, at + '.action', ['click', 'swipe']);
  if (Object.keys(action).length !== 1) invalid(at, 'expected one action');
  if (action.click !== undefined) return area(action.click, at + '.click');
  if (!Array.isArray(action.swipe) || action.swipe.length !== 2) invalid(at, 'expected swipe start and end');
  for (const rect of action.swipe) area(rect, at + '.swipe');
}

export function parseSamples(source) {
  const { raw, revision } = readYaml(source, SAMPLES_SCHEMA, 'samples');
  fields(raw, 'samples', ['schema', 'frames', 'checks']);
  const frames = Object.create(null), pairs = [];
  for (const [key, ref] of entries(raw.frames, 'frames')) {
    const item = typeof ref === 'string' ? { file: ref } : ref;
    fields(item, 'frames.' + key, ['file', 'title']);
    const file = text(item.file, key + '.file');
    if (!/\.png$/i.test(file) || /[:\\\0]/.test(file) || file.split('/').some(p => !p || p === '.' || p === '..')) {
      invalid(key, 'expected relative PNG path under the samples directory');
    }
    frames[key] = { file, title: item.title === undefined ? key : text(item.title, key + '.title') };
  }
  for (const [check, group] of entries(raw.checks, 'checks')) {
    fields(group, check, ['node', 'expect']);
    const node = text(group.node, check + '.node');
    for (const [frame, expect] of entries(group.expect, check + '.expect')) {
      if (!Object.hasOwn(frames, frame)) invalid(check, 'unknown frame ' + frame);
      validate(expect, check + '.' + frame);
      pairs.push({ check, frame, node, expect });
    }
  }
  return { revision, frames, pairs };
}

// Never allow a project-supplied catalog to turn a preview into a file server.
export function samplePath(root, file) {
  let path = root;
  for (const part of file.split('/')) {
    path = join(path, part);
    if (lstatSync(path).isSymbolicLink()) invalid(file, 'linked sample path');
  }
  const rel = relative(root, realpathSync(path));
  const stat = lstatSync(path);
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep) ||
      !stat.isFile() || stat.size > 32 * 1024 * 1024) invalid(file, 'invalid local sample');
  return path;
}

export function readSamples(file, { nodes, frames } = {}) {
  if (!lstatSync(file).isFile()) invalid('samples', 'expected a regular file');
  const data = parseSamples(readFileSync(file, 'utf8'));
  const root = realpathSync(dirname(file));
  const wantedNodes = nodes === undefined ? undefined : new Set(names(nodes, 'nodes'));
  const wantedFrames = frames === undefined ? undefined : new Set(names(frames, 'frames'));
  const paths = Object.create(null);
  for (const [name, item] of Object.entries(data.frames)) {
    if (wantedNodes && !data.pairs.some(p => p.frame === name && wantedNodes.has(p.node))) continue;
    if (wantedFrames && !wantedFrames.has(name)) continue;
    paths[name] = samplePath(root, item.file);
  }
  return { ...data, root, paths };
}
