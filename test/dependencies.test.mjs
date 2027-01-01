import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { dependencyIssue } from '../src/recognition/dependencies.mjs';

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'maa-dependencies-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }));
  return dir;
}

function touch(file) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '1');
}

test('template, OCR and model assets can be supplied by any loaded resource layer', t => {
  const root = scratch(t);
  const a = join(root, 'a'), b = join(root, 'b');
  touch(join(b, 'image', 'found.png'));
  touch(join(a, 'model', 'ocr', 'rec.onnx'));
  touch(join(a, 'model', 'ocr', 'keys.txt'));
  touch(join(b, 'model', 'ocr', 'det.onnx'));
  touch(join(b, 'model', 'classify', 'kind.onnx'));
  const bundled = [a, b];
  const template = (name, bundle = bundled) => dependencyIssue(
    { type: 'TemplateMatch', param: { template: [name] } }, () => undefined, bundle);
  assert.equal(template('found.png'), undefined);
  assert.match(template('missing.png'), /缺少模板图片 missing\.png/);
  assert.match(template('found.png', [a]), /缺少模板图片 found\.png/);

  const ocr = (param, bundle = bundled) => dependencyIssue({ type: 'OCR', param }, () => undefined, bundle);
  assert.equal(ocr({ only_rec: true }), undefined);
  assert.equal(ocr({ only_rec: false }), undefined);
  assert.match(ocr({ only_rec: false }, [a]), /缺少 OCR 检测模型/);
  assert.match(ocr({ only_rec: true }, [b]), /缺少 OCR 模型/);

  const classify = (bundle = bundled) => dependencyIssue(
    { type: 'NeuralNetworkClassify', param: { model: 'kind.onnx' } }, () => undefined, bundle);
  assert.equal(classify(), undefined);
  assert.match(classify([a]), /缺少 NeuralNetworkClassify 模型 kind\.onnx/);
});

test('a separate OCR directory resolves nested and named models', t => {
  const ocrModelDir = scratch(t);
  for (const file of ['det.onnx', 'rec.onnx', 'keys.txt']) touch(join(ocrModelDir, 'numbers', file));
  const lookup = () => ({ recognition: { type: 'OCR', param: { model: 'numbers' } } });
  const composite = { type: 'And', param: { all_of: ['ReadCount'] } };
  assert.match(dependencyIssue(composite, lookup, []), /OCR/);
  assert.equal(dependencyIssue(composite, lookup, [], { ocrModelDir }), undefined);
});

test('template directories count and composite recognitions recurse through node references', t => {
  const root = scratch(t);
  touch(join(root, 'image', 'folder', 'one.png'));
  const nodes = {
    Good: { recognition: { type: 'TemplateMatch', param: { template: ['folder'] } } },
    Missing: { recognition: { type: 'TemplateMatch', param: { template: ['gone.png'] } } },
    Inline: { recognition: { type: 'Or', param: { any_of: [
      { recognition: { type: 'ColorMatch', param: {} } }, 'Missing'] } } },
    Named: { recognition: { type: 'And', param: { all_of: ['Good', 'Missing'] } } },
    Fine: { recognition: { type: 'And', param: { all_of: ['Good'] } } },
  };
  const lookup = name => nodes[name];
  assert.equal(dependencyIssue(nodes.Good.recognition, lookup, [root]), undefined);
  assert.match(dependencyIssue(nodes.Inline.recognition, lookup, [root]), /缺少模板图片 gone\.png/);
  assert.match(dependencyIssue(nodes.Named.recognition, lookup, [root]), /缺少模板图片 gone\.png/);
  assert.equal(dependencyIssue(nodes.Fine.recognition, lookup, [root]), undefined);
  // Cycles are unsupportedRecognition's concern and must not loop here.
  nodes.Cycle = { recognition: 'Cycle' };
  assert.equal(dependencyIssue('Cycle', lookup, [root]), undefined);
});

test('the effective template file must decode; a later broken file shadows an earlier good one', t => {
  const root = scratch(t);
  const good = join(root, 'good'), later = join(root, 'later');
  touch(join(good, 'image', 'same.png'));
  touch(join(later, 'image', 'same.png'));
  const rec = { type: 'TemplateMatch', param: { template: ['same.png'] } };
  const decode = path => path.startsWith(later) ? '图片无法解码' : undefined;
  assert.equal(dependencyIssue(rec, () => undefined, [good, later], { canDecode: () => undefined }), undefined);
  assert.match(dependencyIssue(rec, () => undefined, [good, later], { canDecode: decode }),
    /模板图片无法解码.*same\.png.*图片无法解码/);
  assert.equal(dependencyIssue(rec, () => undefined, [later, good], { canDecode: decode }), undefined);
  writeFileSync(join(later, 'image', 'same.png'), '');
  assert.match(dependencyIssue(rec, () => undefined, [good, later], { canDecode: decode }), /模板图片为空文件.*same\.png/);
});

test('directory templates merge across layers and every effective image must decode', t => {
  const root = scratch(t);
  const a = join(root, 'a'), b = join(root, 'b'), repaired = join(root, 'c');
  touch(join(a, 'image', 'folder', 'a.png'));
  touch(join(a, 'image', 'folder', 'shared.png'));
  touch(join(a, 'image', 'folder', 'notes.txt'));
  touch(join(b, 'image', 'folder', 'b.png'));
  const rec = { type: 'TemplateMatch', param: { template: ['folder'] } };
  const badB = path => path.startsWith(b) && path.endsWith('b.png') ? '图片无法解码' : undefined;
  // One corrupt image among several still makes the merged directory incomplete,
  // even though MaaFW keeps matching with the remaining valid images.
  assert.match(dependencyIssue(rec, () => undefined, [a, b], { canDecode: badB }),
    /模板图片无法解码.*b\.png.*图片无法解码/);
  // Non-template files and other non-image junk are not template problems.
  const badNotes = path => path.endsWith('notes.txt') ? '图片无法解码' : undefined;
  assert.equal(dependencyIssue(rec, () => undefined, [a, b], { canDecode: badNotes }), undefined);
  // A later file overrides only the same relative path: the earlier shared.png
  // is shadowed and must not be evaluated.
  touch(join(b, 'image', 'folder', 'shared.png'));
  const badOld = path => path.startsWith(a) && path.endsWith('shared.png') ? '图片无法解码' : undefined;
  assert.equal(dependencyIssue(rec, () => undefined, [a, b], { canDecode: badOld }), undefined);
  // Overriding the bad relative path with a valid copy repairs the directory.
  touch(join(repaired, 'image', 'folder', 'b.png'));
  assert.equal(dependencyIssue(rec, () => undefined, [a, b, repaired], { canDecode: badB }), undefined);
});
