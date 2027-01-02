# maafw-test 设计

项目用长期维护的截图和用例验证 MaaFramework Pipeline。AI 可以在编写 Pipeline 时单独调试一条场景，维护者可以在更换 OCR 模型或重构后批量复测，审查者可以按节点和画面追溯失败原因。

## 代码分工

[命令行](../src/cli.mjs) 和 [库入口](../src/index.mjs) 共用以下模块。外部工具通过 `package.json` 声明的公开入口使用它们。

| 目录 | 职责 |
| --- | --- |
| [samples](../src/samples/) | 登记项目图例，核对单个节点的识别和动作，比较两次报告 |
| [scenario](../src/scenario/) | 解析场景，组织回放，按用例预期判断结果，记录场景指纹和结构化失败项 |
| [comparison](../src/comparison/) | 纯函数对比两份场景报告：`sequence` 序列对齐，`report` 解析校验，`comparability` 可比性，`behavior` 行为差异，`scenario` 入口、分类和汇总 |
| [recognition](../src/recognition/) | 批量探测截图，检查识别依赖，分析候选冲突，生成用例草稿 |
| [execution](../src/execution/) | 管理一次性执行进程，驱动离线控制器，采集任务事件、输入和流转记录 |
| [runtime](../src/runtime/) | 选择 MaaFW 版本，加载原生库与资源，读取项目配置，启动和回收 AgentServer |
| [shared](../src/shared/) | 校验各类 YAML 的公共字段，汇总结果状态和退出码 |
| [packages/frames](../packages/frames/) | 根据输入切换画面，提供本地控制器和 HTTP 设备 |

## 验证哪些行为

### 单图与节点

每张截图只需登记一次。用正反例检查节点是否命中，按需核对文字、位置、点击、滑动或无动作。候选扫描和场景回放可以复用这份登记。

### 候选与流转

扫描按来源节点和候选列表列出同图命中的多个候选，草稿保留原序号和 `JumpBack` 标记。AI 或维护者根据业务要求补齐预期。场景通过 MaaFW 实际执行来确认选择，可以限定首次选择以及 `next` 或 `on_error` 分支。

### 场景结果

可以核对结束画面、执行节点的先后顺序以及禁止执行的节点。禁止项也覆盖 Agent 子任务。需要约束输入时，显式指定输入类型和顺序，空序列表示不允许任何输入。

场景结果记录 `revision`（整个场景的原始哈希，供 MaaFW Flow 等已有调用方校验）、`scenario`（入口处深拷贝保存的定义快照）和 `options.allowMissingResources`。`failures` 保留可读文案，`issues` 用稳定的结构化字段表达同一批失败，去掉随机点击坐标等噪声。指针操作记录命中区域编号 `region`（当前画面 `transitions` 的 0 起始下标，未命中为 `null`）；`attempts` 等原始执行证据保留在报告中，供调试和 MaaFW Flow 使用。报告不再保存指纹或全局观察序号：比较时直接对快照做语义归一化比较，`revision` 不参与对比。

## 结果如何比较

单图识别之间不共享命中历史。场景先正式回放，再用独立会话做额外识别探测，避免探测影响任务选择。有 Agent 时，独立探测也要隔离 Agent 的进程内状态。

报告按检查 ID 和画面 ID 对齐。比较时区分节点改名、截图变化、预期变化和行为变化，允许只复测选定的节点。缺少识别依赖或执行能力时标记为无法测试，与预期不符分开报告。无法测试的结果不参与回归与恢复判定。单图与场景报告结构不同，保留各自对比入口，只沿用 `shared/outcome` 的状态语义。

### 场景对比

`compareScenarios(before, after, { cases })` 位于 `src/comparison/`，只接收已经解析的报告对象。它不导入执行入口，不加载原生绑定，不读文件，不执行 MaaFW；CLI 的 `compare` 只负责读 JSON、输出和映射退出码，`run --baseline` 只把结果挂到本次报告，并在执行任何场景前校验基线是否为可比较的批量报告。

原则是：执行器尽量完整地记录事实；对比器只比较稳定、有明确意义的行为；业务上是否合理交给 MaaFW Flow 和审查者。因此：

- **序列对齐，不做整份 JSON 深比较。** 节点、流转、动作、输入各用 Myers 差分成对齐块（`hunks`），插入一个中间节点只报一个插入，循环和重复按序列对齐结果处理；差异带各维度的改前/改后索引，不提供跨维度的“首次分歧”。报告不再维护全局观察序号或时间顺序，也不比较识别尝试：attempts 受超时轮询和机器速度影响，保留为执行证据但不参与判定。流转的 `matchingFrames` 上下文也不参与行为比较。对极长且几乎完全不同的序列设编辑数上限，退回前后缀保留的粗粒度块并标 `coarse`。
- **比较实际效果，不比较噪声。** 指针输入比较类型、顺序、次数、`from` / `to` / `matched` / `moved` 与区域身份 `region`：同一区域内坐标、时长、触点变化不算行为变化；两个不同区域即使都通往同一画面，`region` 不同就是行为变化。识别框、分数、内部 task/node/action id、耗时、截图轮询次数不参与。`input_text`、按键、滚动等仍比较参数。当前格式要求点击/滑动记录带与 `matched` 一致的合法 `region`（命中时下标、未命中时 `null`，两种矛盾组合拒绝），缺失或非法是损坏报告，在 `loadReport` 读取时拒绝，避免一个缺失让整条操作序列退化为无区域比较；路径和 pid 只在失败/缺失文本中归一化后比较。
- **分类规则集中在一个函数。** 匹配到的用例只有六种结果：无差异 `unchanged`；任一侧 `untestable` / `error` 且有差异 `testability-change`；有差异但测试条件变化或证据不足 `inconclusive`；可比且通过→失败 `regression`；失败→通过 `fixed`；其他行为变化 `behavior-change`。两次都不可测但有差异仍归 `testability-change`，行为差异保留在 `differences`。新增、删除、未执行是集合事实，放在顶层 `added` / `removed` / `notRun`，不进入 `verdict`。
- **先证明可比，再归因。** 入口、框架版本、场景输入、预期或截图变化记为结构化 caveat，有差异也降为 `inconclusive`。资源哈希不同只记在 `environment.resource`，不妨碍归因；`allowMissingResources` 改变测试口径，计入 `definition`。截图哈希必须完整：缺失、空集合、缺帧或非 64 位十六进制都标 `evidence`，不拿空集合证明一致。还保留场景和 `options`，比较时直接对规范化对象做深比较：`never` 按集合排序，独立检查 `transitions` / `recognition` 可重排，省略 `first` 等价于 `first: false`；`nodes` / `inputs` 仍有序。不再为历史报告维护多套指纹、`revision` 或缺失字段回退；缺必要字段时展示已有差异并停止归因，记 `evidence`。
- **区分筛选与增删。** CLI 批量报告记录 `scope: { catalog, selected }` 并在解析时要求两者与结果完全一致；缺结果或结果不在 `selected` 中都是损坏报告，直接报错。`loadReport` 同时要求每条结果有合法 `status`，复用 `cases.mjs` 的 `validateCase` 校验 `scenario` 快照，校验实际读取的数组元素基本形状（引用操作需 `region` 与 `matched` 一致），并在存在执行记录时要求顶层与每条执行记录的 `taskId` 完整；字段缺失是 evidence，形状错误是无效报告。`options.allowMissingResources` 缺失或不是布尔值是 `evidence`，不会默认当作 `false`。`catalog` 中存在但未执行的用例记为 `notRun`，不是删除或新增。`--case` 只过滤展示的对比条目；不存在的名称会报错。

`compareScenarios` 输出 `schema: "maa-scenario-diff/2"`：顶层 `changed`、`summary`（`compared`、`unchanged`、`regression`、`fixed`、`behaviorChange`、`testabilityChange`、`inconclusive`）、`added`、`removed`、`notRun`、`coverage`、`environment`，以及只含匹配用例的 `cases`。每个 case 只有 `id`、`verdict`、`status`、`caveats`、`differences`。`differences` 的序列维度只保留 `hunks`（流转另有 `modified`），`final` 是 `{ before, after }`，`recognition` 比较声明检查的命中、文字和错误，`result` 比较 `engineOk`、`rawStatus`、错误文本和 `issues` 增删，`availability` 比较缺失依赖与不支持动作。`caveats` 是带依据的对象（`definition` / `expectation` / `frames` / `entry` / `framework` / `evidence`），复杂对象直接给改前改后，不维护独立的 `comparability` 或 `incomplete` 大对象。`changed` 由匹配用例的非 `unchanged` 判定及增删集合推导；`summary` 是便于 CLI 和调用方的计数，不再输出多条单条派生布尔字段。

差异报告使用独立版本；场景结果保持 `maa-scenario-result/1`，只增加必要的 `scenario`、`options`、`issues`、`region`，不保存指纹和观察序号。不改变 `run` 退出码，`compare` 自己的退出码由是否存在变化决定。业务上“这次路径变化是否可接受”留给调用方。

已知边界：不比较识别尝试，因此“多尝试了一个未命中候选但后续效果完全相同”不会被发现；原始 attempts 仍在报告中。对比不解析 Pipeline 或资源内容，只依据报告证据；修改识别参数但路径、输入、画面完全相同时不会凭空推断配置变化。额外识别探测不比较框和分数；远程设备缺失 `operations` / `final` 等字段会记 `evidence`。场景截图只保存哈希，不比较像素差。

## 运行与集成

按 MaaFramework 6 的事件协议维护。复用 maa-support-extension 使用的版本管理库 `@nekosu/maa-version-manager`，支持自动选择、指定版本和复用本地缓存。报告记录实际运行的版本。

`maafw-test` 可以独立运行，无需业务计划。MaaFW Flow 和 Bench 是调用方。需要自行判分的工具通过 `executePipeline` 获取执行记录，自己保管业务预期。使用远程设备时，宿主保存画面、转移规则和最终状态。

`maafw-frames` 随本仓库维护，也可[单独安装](../packages/frames/README.md)。`src/` 存放设备实现，`types/` 存放对应的 TypeScript 声明。

## 待办

- [ ] 补齐覆盖识别、节点、流转和业务结果四个层次的回归用例。业务结果要按具体任务逐项核对，包括不得发生的操作。
