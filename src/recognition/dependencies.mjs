import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

// A false hit may be a real miss or a missing asset. MaaFW returns the same
// `hit: false` for both, so the offline test layer validates the asset side
// against every loaded bundle before trusting a negative expectation.
function stat(path) {
  try { return statSync(path); } catch { return undefined; }
}

function file(path) {
  const info = stat(path);
  return !!info?.isFile() && info.size > 0;
}

function filesIn(dir, prefix = '') {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const files = [];
  for (const entry of entries) {
    const rel = prefix ? prefix + '/' + entry.name : entry.name;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...filesIn(path, rel));
    else if (entry.isFile()) files.push(rel);
  }
  return files;
}

const IMAGE_FILE = /\.(?:png|jpe?g|jpe|jfif|bmp|dib|webp|tiff?|gif|jp2|j2k|pbm|pgm|ppm|pnm|exr|hdr|pic|pxm|sr|ras)$/i;

function templateFileIssue(path, canDecode) {
  const info = stat(path);
  if (!info || info.size === 0) return '模板图片为空文件：' + path;
  const reason = canDecode?.(path);
  if (reason) return '模板图片无法解码：' + path + '（' + reason + '）';
  return undefined;
}

// MaaFW walks image roots from the last loaded bundle backwards. For a regular
// file the first existing path is the effective template: a later empty or
// corrupt file shadows a valid earlier one and is NOT a fallback. Directories
// merge across roots by relative path: a later file overrides only the same
// relative path, and every remaining effective image participates in matching.
// Any of those images failing to decode makes a miss untrustworthy, even when
// other images in the directory still load.
function templateIssue(bundles, name, canDecode) {
  const overridden = new Set();
  const directoryFiles = [];
  let directoryRoot;
  for (let i = bundles.length - 1; i >= 0; i--) {
    const path = join(bundles[i], 'image', name);
    const info = stat(path);
    if (!info) continue;
    if (info.isFile()) {
      if (overridden.size) continue;
      return templateFileIssue(path, canDecode);
    }
    if (info.isDirectory()) {
      directoryRoot ??= path;
      for (const rel of filesIn(path)) {
        if (overridden.has(rel)) continue;
        overridden.add(rel);
        directoryFiles.push(join(path, rel));
      }
    }
  }
  if (overridden.size) {
    const issues = [];
    let usable = 0;
    for (const filePath of directoryFiles) {
      if (IMAGE_FILE.test(filePath)) {
        const issue = templateFileIssue(filePath, canDecode);
        if (issue) { issues.push(issue); continue; }
        usable++;
      } else if (file(filePath) && (!canDecode || canDecode(filePath) === undefined)) {
        // MaaFW tries every regular file; a valid image with an unusual name is
        // still usable, while junk such as README or .gitkeep is not a template.
        usable++;
      }
    }
    if (issues.length) return [...new Set(issues)].join('；');
    if (usable) return undefined;
    return '模板目录中没有可用图片：' + (directoryRoot ?? join(bundles[bundles.length - 1], 'image', name));
  }
  return '缺少模板图片 ' + name;
}

function hasOcrModel(bundles, model, ocrModelDir) {
  let rec = false, det = false;
  const roots = bundles.map(bundle => join(bundle, 'model', 'ocr'));
  if (ocrModelDir) roots.push(ocrModelDir);
  for (const root of roots) {
    const dir = join(root, model);
    if (file(join(dir, 'rec.onnx')) && file(join(dir, 'keys.txt'))) rec = true;
    if (file(join(dir, 'det.onnx'))) det = true;
  }
  return { rec, det };
}

function hasNetworkModel(bundles, kind, model) {
  for (const bundle of bundles) {
    if (stat(join(bundle, 'model', kind, model))) return true;
  }
  return false;
}

/**
 * Explain why a recognition node cannot be trusted as a negative sample.
 * Returns undefined when every dependency it declares is available.
 * `canDecode(path)` may return a reason string when an image cannot be decoded.
 */
export function dependencyIssue(recognition, lookup, bundles, options = {}) {
  const { canDecode, stack = new Set() } = options;
  if (typeof recognition === 'string') {
    if (stack.has(recognition)) return undefined; // unsupportedRecognition owns cycles
    const node = lookup(recognition);
    if (!node) return undefined; // reported as missing-subrecognition elsewhere
    const next = new Set(stack);
    next.add(recognition);
    return dependencyIssue(node.recognition, lookup, bundles, { ...options, stack: next });
  }
  if (!recognition || typeof recognition !== 'object') return undefined;
  const { type, param = {} } = recognition;
  if (type === 'TemplateMatch' || type === 'FeatureMatch') {
    const templates = Array.isArray(param.template) ? param.template : param.template === undefined ? [] : [param.template];
    const issues = templates.map(name => typeof name === 'string'
      ? templateIssue(bundles, name, canDecode) : '缺少模板图片 ' + name).filter(Boolean);
    return issues.length ? [...new Set(issues)].join('；') : undefined;
  }
  if (type === 'OCR') {
    if (param.engine === 'WeChatOCR') return undefined; // configured out of band
    const model = typeof param.model === 'string' ? param.model : '';
    const { rec, det } = hasOcrModel(bundles, model, options.ocrModelDir);
    if (!rec) return '缺少 OCR 模型 ' + (model ? model + ' 的 ' : '') + 'rec.onnx / keys.txt（model/ocr）';
    if (!param.only_rec && !det) return '缺少 OCR 检测模型 det.onnx（model/ocr）';
    return undefined;
  }
  if (type === 'NeuralNetworkClassify' || type === 'NeuralNetworkDetect') {
    const kind = type === 'NeuralNetworkClassify' ? 'classify' : 'detect';
    const model = typeof param.model === 'string' ? param.model : '';
    if (!model || !hasNetworkModel(bundles, kind, model)) {
      return '缺少 ' + type + ' 模型 ' + (model || '（未指定 model）') + '（model/' + kind + '）';
    }
    return undefined;
  }
  if (type === 'And' || type === 'Or') {
    const parts = type === 'And' ? param.all_of : param.any_of;
    if (!Array.isArray(parts)) return undefined;
    const issues = [];
    for (const part of parts) {
      const issue = dependencyIssue(part?.recognition ?? part, lookup, bundles, { ...options, stack });
      if (issue) issues.push(issue);
    }
    return issues.length ? [...new Set(issues)].join('；') : undefined;
  }
  return undefined;
}
