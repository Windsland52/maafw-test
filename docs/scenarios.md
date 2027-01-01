# 场景回放与 Custom Agent

场景的用例格式、候选扫描和项目 Agent 约定如下；报告比较见[场景回归对比](scenario-comparison.md)。

## 从命中表到回归

1. `--images` 接受 PNG 或目录，目录递归收集。简单文件名去掉后缀作为 ID，子目录或中文文件名使用相对路径生成稳定 ID。也可重复传入 `--image ID=路径` 指定别名。同一流转场景使用同一坐标系的截图。
2. `--owner` 分别扫描指定判断节点的直接 next 和 on_error 候选，`--node` 补测指定节点，两者均可重复。用 `--all` 枚举整套资源。大项目建议先限定判断范围。按加载顺序重复传入 `--bundle`，包括所需控制器的附加资源。
3. 同一画面下、同一节点同一列表内至少两个不同目标分别命中时，报告保留候选原序号与 JumpBack。单图探测不执行任务动作。未启用节点、DirectHit、动态锚点及依赖 Custom 的识别单列。未加载 Interface 选项覆盖、运行期补丁或命中历史，不能据此推断某次执行一定会选择谁。
4. 可选的 `--draft` 仅在发现竞争时新建草稿，不覆盖已有文件。按需求填入识别预期、实际应走的出口、点击区域到下一画面的映射和模拟终点。未填完的 null 会阻止回放。草稿会提示先按业务需求判断是否要求首次选择：默认只核对出现过该流转，要求首选时给对应项加 `first: true`，需要约束输入时显式填写 `expect.inputs`。选中一组判断时，注意起点可能早于该判断，错误分支还需要能触发错误的前置条件。
5. `run` 用真实 MaaFW Tasker 和离线控制器执行。把复验过的用例留在项目测试集中，之后可加 `--case ID` 调试单条。测试失败先检查实现，不能用最新输出覆盖业务预期。模拟结束画面只能说明模拟设备到达了该帧。

例如底栏已经展开时，“生产”和“魔精公司”都能识别。项目要求直接进入生产，若多点三次展开后仍到达同一页，也应判失败。下例引用两张图，可独立存为 YAML 运行。

```yaml
schema: maa-scenarios/1
cases:
  product.expanded:
    start: products
    clicks:
      - {from: products, area: [290, 600, 95, 80], to: inside}
    stopAfter: [EnterProduct]
    expect:
      recognition:
        - {frame: products, node: EnterProduct, hit: true}
        - {frame: products, node: ExpandProduct, hit: true}
      transitions:
        - {from: WildernessProductTask, frame: products, to: EnterProduct, list: next}
      never: [ExpandProduct]
      clicks: 1
      final: inside
```

`stopAfter` 清空指定节点的 next，现有 JumpBack 回查仍生效。`expect.nodes` 检查里程碑先后顺序，允许中间插入其他节点。`expect.transitions` 检查具体判断来源、目标和可选的识别帧。不传 `--interface` 时，离线场景不执行项目 Custom（执行的节点记为不支持），Shell 和 Command 也不支持。

流转可选填 `list: next` 或 `list: on_error`，分别要求正常路径或错误恢复路径。省略时接受两种来源。扫描草稿会保留候选列表类型。配合 `first: true` 时，先确定首次选择，再核对来源和目标。指定了 `list` 但框架没有提供来源时，报告无法测试。

`nodes` 和 `transitions` 记录主任务。报告的 `executions` 按动作开始顺序记录主任务及子任务的任务 ID、动作 ID、可用的节点 ID、节点名和完成状态。`expect.never` 也检查 Agent 子任务中实际执行的动作。仅尝试识别一个候选不会触发禁止执行断言。

### 用项目 agent 执行 Custom

`run` 加 `--interface ../M9A/interface.json` 时，会读取 interface.json 顶层 `agent` 声明，按 Interface V2 约定启动 AgentServer 子进程：`child_exec` 和 `child_args` 的相对路径相对 interface.json 所在目录，`{PROJECT_DIR}` 展开，末尾追加实际 identifier；通过 `maa.Client` 绑定同一个 Resource，并按 MSE `setupInst` 的做法向其注册 controller / resource / tasker sink 后执行场景。子进程会拿到 PI v2.5.0 的环境变量（`PI_CLIENT_NAME=maafw-test` 等），不注入描述真实 UI 选择的 `PI_CONTROLLER` / `PI_RESOURCE`。

连接后，实际执行到的 Custom 节点按 agent 的 `custom_action_list` / `custom_recognition_list` 判定：已注册就真实执行；未注册的名字（例如 MaaEnd 里故意不注册的 `ERROR`、`325`）仍记为不支持。`--maa-version` 需要和项目 agent 使用的协议版本一致：M9A 等项目按其实际依赖或自带的运行库版本选择；MaaEnd 的 agent 需要先按项目方式构建，或使用 install 目录下的 interface.json。不要假定 npm 的 `latest` 一定与项目 AgentServer 匹配。agent 启动耗时计入 `--timeout-ms`；启动失败报错会带上日志路径；worker 被超时终止时，父进程按 worker 记录的 pid 文件回收残留的 agent 子进程。

流转预期默认要求出现过指定判断。对顺序敏感的判断可在 `expect.transitions` 某一项加 `first: true`，核对该来源在指定画面的第一次选择。先走错再回查也会失败。若更早的同源选择无法确认画面，检查也无法通过。省略 `frame` 时检查该来源的第一次选择。用 `expect.inputs: []` 表示禁止输入，或用 `[click, click]` 精确约束整条场景的输入类型和次序。未指定时沿用原来的宽松检查。

场景中实际尝试过的候选如果依赖未注册的 Custom 识别器，即使后续兜底节点成功，也会判为无法测试。`--allow-missing-resources` 只允许缺少图片或模型，不能跳过 Custom 注册检查。

`expect.recognition` 在正式回放结束后独立运行。配置了 Agent 时，每条探测都重新启动 Agent，耗时计入同一场景的 `--timeout-ms`。隔离范围包括任务、控制器、资源和 Agent 进程内状态。项目 Agent 自行写入的文件或外部服务状态由项目管理。场景报告和每条探测分别记录加载时的 `resourceHash`，向资源目录写入日志也可能改变这个值。探测与回放使用的同一张截图如果发生变化会报错。
