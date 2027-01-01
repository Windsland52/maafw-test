import { postTask } from '../runtime/native.mjs';
import { matchedText } from '../recognition/probes.mjs';

// Keep the main task's milestones and decisions separate from all actions,
// including those run by agents via context.run_task / context.run_action.
export async function replay({ tasker, screen, entry, onEvent, stopAfter, lookup, check, customActions }) {
  const attempts = [];
  const attempted = new Map();
  let attemptCount = 0;
  const decisions = new Map();
  const actions = new Map();
  const unsupported = new Set();
  function recordAction(name, action) {
    const custom = action?.param?.custom_action;
    if (action?.type === 'Shell' || (action?.type === 'Custom' && !customActions?.has(custom))) {
      unsupported.add(name + ':' + action.type + (custom ? '(' + custom + ')' : ''));
    }
  }

  function onContext(msg, recognitionDetail) {
    const nodeId = String(msg.node_id);
    switch (msg.msg) {
      case 'PipelineNode.Starting':
        // JumpBack can resume an earlier owner.
        decisions.set(nodeId, { from: msg.name });
        break;
      case 'NextList.Succeeded': {
        const decision = decisions.get(nodeId);
        if (decision && (msg.list_type === 'next' || msg.list_type === 'on_error')) {
          decision.list = msg.list_type;
        }
        break;
      }
      case 'Action.Starting': {
        const action = msg.pipeline?.action ?? lookup(msg.name)?.action;
        recordAction(msg.name, action);
        actions.set(msg.action_id, {
          taskId: String(msg.task_id), actionId: String(msg.action_id),
          nodeId: msg.parent?.kind === 'node' ? String(msg.parent.id) : undefined,
          node: msg.name, action: action?.type, completed: false,
        });
        break;
      }
      case 'Action.Succeeded': {
        const action = actions.get(msg.action_id);
        if (action) action.completed = true;
        break;
      }
      case 'Recognition.Starting': {
        // Agent overrides may change a recognizer between visits to the same node.
        // Store every distinct effective config, even beyond the diagnostic cap.
        const recognition = msg.pipeline?.recognition ?? lookup(msg.name)?.recognition;
        if (!recognition) break;
        if (!attempted.has(msg.name)) attempted.set(msg.name, new Map());
        attempted.get(msg.name).set(JSON.stringify(recognition), recognition);
        break;
      }
      case 'Recognition.Succeeded':
      case 'Recognition.Failed': {
        if (++attemptCount > 100) break;
        const detail = recognitionDetail();
        attempts.push({ node: msg.name, hit: detail?.hit ?? null, box: detail?.box,
          matchingFrames: screen.identify?.(detail?.raw) });
        break;
      }
    }
  }

  const override = Object.fromEntries(stopAfter.map(name => [name, { next: [] }]));
  const task = await postTask(tasker, { entry, override, onEvent, onContext });
  const detail = tasker.task_detail(task.id);
  if (!detail) throw new Error('missing task detail');
  const nodes = [], transitions = [];
  for (const [i, id] of detail.nodes.entries()) {
    const node = tasker.node_detail(id);
    if (!node?.name) continue;
    nodes.push(node.name);
    const decision = decisions.get(String(id));
    // The entry lookup is not a self-loop.
    if (i > 0 && decision) transitions.push({ ...decision, to: node.name, completed: node.completed,
      action: node.action?.action, box: node.reco?.box, text: matchedText(node.reco),
      matchingFrames: screen.identify?.(node.reco?.raw) });
  }
  const executions = [...actions.values()];
  const unavailable = [];
  for (const [node, configs] of attempted) {
    const reasons = new Set();
    for (const recognition of configs.values()) {
      const reason = check(node, { recognition });
      if (reason) reasons.add(reason);
    }
    for (const reason of reasons) unavailable.push({ node, reason });
  }
  const result = { engineOk: task.succeeded, rawStatus: Number(detail.status), taskId: String(task.id),
    nodes, executions, transitions, unavailable, unsupportedActions: [...unsupported], attempts, attemptCount };
  if (screen.local) return { ...result, final: screen.local.screen(), operations: screen.local.ops(),
    history: screen.local.state() };
  if (!screen.current) return result; // Remote device state belongs to the host.
  const { operations, captures } = screen;
  return { ...result, clicks: operations.filter(op => op.op === 'click'), operations, captures, final: screen.current() };
}
