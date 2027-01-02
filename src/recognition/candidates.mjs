// Only inspect the resource as loaded by the selected MaaFW runtime. Keep
// candidate identity, rank and flags local to their owner and list.
export function unsupportedRecognition(recognition, lookup, options = {}, stack = new Set()) {
  if (typeof recognition === 'string') {
    if (stack.has(recognition)) return 'cyclic-subrecognition';
    const sub = lookup(recognition);
    if (!sub) return 'missing-subrecognition';
    return unsupportedRecognition(sub.recognition, lookup, options, new Set([...stack, recognition]));
  }
  const { type, param } = recognition ?? {};
  if (!type) return 'unknown-recognition';
  if (options.isolated && typeof param?.roi === 'string' && !options.rois?.has(param.roi)) {
    return 'ROI 依赖节点 ' + param.roi + '，请使用场景回放';
  }
  if (type === 'Custom' && !options.hasCustom?.(param?.custom_recognition)) return 'custom-recognition';
  const parts = type === 'And' ? param?.all_of : type === 'Or' ? param?.any_of : undefined;
  if (Array.isArray(parts)) {
    // And reaches the next part only after a hit. Its box is available on
    // this image by node name or sub_name. Or alternatives have no such guarantee.
    const rois = options.isolated && type === 'And' ? new Set(options.rois) : undefined;
    const scope = rois ? { ...options, rois } : options;
    for (const part of parts) {
      const reason = unsupportedRecognition(part?.recognition ?? part, lookup, scope, stack);
      if (reason) return reason;
      const name = typeof part === 'string' ? part : part?.sub_name;
      if (name) rois?.add(name);
    }
  }
}

export function scanTargets(resource, { owners = [], nodes = [], all = false }) {
  const available = new Set(resource.node_list);
  const cache = new Map();
  function lookup(id) {
    if (!available.has(id)) return;
    if (!cache.has(id)) cache.set(id, resource.get_node_data_parsed(id));
    return cache.get(id);
  }
  const lists = [];
  const selected = new Set(all ? available : nodes);
  for (const id of [...owners, ...nodes]) {
    if (!lookup(id)) throw Error('未知 Pipeline 节点 ' + id);
  }
  for (const owner of all ? [...available].sort() : owners) {
    const data = lookup(owner);
    for (const list of ['next', 'on_error']) {
      const refs = data?.[list] ?? [];
      if (!refs.length) continue;
      const candidates = refs.map((ref, i) => {
        const node = ref.name;
        if (!ref.anchor) selected.add(node);
        return { node, rank: i + 1, jumpBack: !!ref.jump_back, anchor: !!ref.anchor };
      });
      lists.push({ owner, list, candidates, enabled: data.enabled !== false });
    }
  }
  const targets = [], skipped = [];
  for (const node of [...selected].sort()) {
    const data = lookup(node);
    const reason = !data ? 'missing' : data.enabled === false ? 'disabled' :
      data.recognition?.type === 'DirectHit' ? 'direct-hit' :
      unsupportedRecognition(data.recognition, lookup);
    if (reason) skipped.push({ node, reason });
    else targets.push(node);
  }
  return { lists, targets, skipped };
}

export function competitions(lists, recognition) {
  const hits = new Map();
  for (const { frame, node, hit } of recognition) {
    if (hit !== true) continue;
    if (!hits.has(frame)) hits.set(frame, new Set());
    hits.get(frame).add(node);
  }
  const conflicts = [];
  for (const [frame, found] of hits) {
    for (const { owner, list, candidates, enabled } of lists) {
      if (!enabled) continue;
      const matched = candidates.filter(c => !c.anchor && found.has(c.node));
      if (new Set(matched.map(m => m.node)).size > 1) {
        conflicts.push({ frame, owner, list, matched });
      }
    }
  }
  return conflicts;
}
