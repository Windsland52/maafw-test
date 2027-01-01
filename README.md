# maafw-test

给 AI 调试 Pipeline 和项目回归用的离线命令。输入是已选好的 MaaFW 资源目录、PNG 和可选的场景用例。无需业务计划、真实设备、项目 Agent 或编辑器。只加载可信的本地资源。

[项目设计与待办](docs/design.md) · [离线画面设备](packages/frames/README.md) · [发布流程](RELEASING.md)

## 快速试用

需要 Node.js 22.13 或更高版本。在本仓库根目录执行 `pnpm install --frozen-lockfile` 和 `pnpm test` 即可独立开发和测试。下面的演示另需相邻目录的 M9A，画面取自本仓库的合成样本。

```sh
node src/cli.mjs setup
node src/cli.mjs check --bundle ../M9A/resource/base --samples examples/samples.yaml --offline
node src/cli.mjs scan --bundle ../M9A/resource/base --images examples/frames --owner WildernessProductTask --draft product.draft.yaml --offline
node src/cli.mjs run --bundle ../M9A/resource/base --images examples/frames --entry WildernessProductTask --cases examples/wilderness.cases.yaml --offline
```

安装后使用 `npx maafw-test`。已发布版本可执行 `npm install -D @windsland52/maafw-test`；尚未发布或需要验证本地改动时，在本仓库运行 `npm pack`，在使用方执行 `npm install -D <生成的 .tgz 路径>`。包内不含示例、截图和测试报告。

## 用图例批量回归

在项目的测试目录维护一份 [samples.yaml](examples/samples.yaml)。`frames` 按画面登记 PNG，路径相对于 YAML 所在目录。多个功能、语言、正例和反例可引用同一张图。不同语言的图片用不同 ID，分别写预期。无需为每个节点复制图片。

```yaml
schema: maa-samples/1
frames:
  closed: { title: 底栏收起, file: zh-CN/closed.png }
  open: { title: 底栏展开, file: zh-CN/open.png }
checks:
  open-production:
    node: EnterProduct
    expect:
      closed: { hit: false }
      open:
        hit: true
        text: 生产
        box: [300, 660, 75, 45]
        action: { click: [290, 600, 95, 80] }
```

用 `scan` 探索候选，再按任务要求填写预期。`check` 只跑声明过的节点和图片组合，按分辨率分批。没有图例的节点不在覆盖范围内。用 `--node EnterProduct` 只复测一个节点，可重复指定，且只解析该节点用到的图片（登记结构仍整体校验）。缺失、停用或无法离线识别的节点会报错，即使预期为不命中。

每条单图识别都从独立的任务上下文开始，图例之间不共享命中历史。`roi` 引用其他节点时，单图识别无法提供前置节点的命中框，会报告无法测试。这类节点请在 `run` 中通过真实前置节点进入，并用 `expect.nodes` 或 `expect.transitions` 验证。

负例只有在能够真实命中时才可信。缺少识别必需的模板图片、OCR 模型或神经网络模型时，结果会标为无法测试（`hit: null`）并返回退出码 2，而不是当作未命中通过；依赖按资源层合并检查，不要求同一个目录备齐。模板按加载顺序取生效文件，并用 MaaFW 同款解码核对能否成为图片：后加载的空文件或损坏文件覆盖好图时会报告具体路径和原因，不会回退到更早的资源层。目录模板按相对路径合并各资源层，被覆盖的旧文件和 README 等非图片文件不计入；合并后任一有效模板图片为空或无法解码，整个识别都报告无法测试，即使其余图片还能命中。确实要测试缺资源时的兜底行为，请显式加 `--allow-missing-resources`。

- `hit` 必填。正例可附加 OCR 文字精确匹配和命中框必须落入的范围 `box`。坐标均为原图像素，矩形格式为 `[x, y, 宽, 高]`。
- 省略 `action` 只测识别。正例可指定 `none`（DoNothing）、`{ click: [x, y, w, h] }` 或 `{ swipe: [[x, y, w, h], [x, y, w, h]] }`。命中后仅执行预期类型的单个动作，记录模拟控制器收到的输入，核对点击位置或滑动两端。跳过节点前后等待，不跟随后继。依赖上下文的命名目标请用场景回放。
- 同一 ID 在不同任务中指向同一张图。重构时，保留 `open-production` 和画面 ID，仅更新 `node` 即可重新绑定。拆分或合并时由维护者确认新旧关系，工具不会按相似名称自动配对。

在更换 OCR 模型或重构前保存一份报告，变更后用同一组预期复测。

```sh
node src/cli.mjs check --bundle ../M9A/resource/base --samples examples/samples.yaml --offline --json > before.json
node src/cli.mjs check --bundle ../M9A/resource/base --samples examples/samples.yaml --offline --baseline before.json
node src/cli.mjs run --bundle ../M9A/resource/base --samples examples/samples.yaml --entry WildernessProductTask --cases examples/wilderness.cases.yaml --offline
```

`--baseline` 按检查 ID 和画面 ID 对照报告。图片或预期变了会单列，不能据此宣称行为回归。命中、文字、框、动作等差异可用于审查，退出状态由本次检查决定。只报告实际落点是否越界，不把允许范围内的随机点击差异算成行为变化。配合 `--node` 时按节点范围对比：按完整登记核对检查 ID、画面 ID 和节点映射，真正被删掉的检查标为移除；同一检查 ID 改绑到未筛选的节点时只报告绑定变化，不补造识别结果。保留报告时注意其中可能含有私有 OCR 文字。

`scan` 和 `run` 都可以用 `--samples` 替代 `--images`。此时只复用其中的图片登记。独立识别能命中不代表任务会选择这个节点。

## 场景回归对比

场景测试也可以像单图图例一样保存基线。同一批场景先在修改前跑一次并保存 `--json` 报告，修改 Pipeline 或资源后再跑一次；对比只读两份 JSON，不执行 MaaFW，也不加载原生绑定。

```sh
node src/cli.mjs run --bundle ../M9A/resource/base --images examples/frames --entry WildernessProductTask \
  --cases examples/wilderness.cases.yaml --offline --json > before.json
# 修改 Pipeline、资源或模型后
node src/cli.mjs run --bundle ../M9A/resource/base --images examples/frames --entry WildernessProductTask \
  --cases examples/wilderness.cases.yaml --offline --json --baseline before.json > after.json
node src/cli.mjs compare --before before.json --after after.json --json
node src/cli.mjs compare --before before.json --after after.json --case wilderness.product.entry
```

`run --baseline` 的报告新增顶层 `comparison`，其余结果字段和退出码不变：本次场景全部通过为 0，有失败为 1，无法测试或运行错误为 2；基线差异本身不改变退出码。`run --baseline` 会在执行任何场景前校验基线是否为可比较的 `run --json` 批量报告（传 `check` 报告会直接返回 2，不会先跑完场景再丢弃结果）。确认两份报告环境一致、用例范围完整后，`compare` 的退出码可用于 CI 门禁；退出码 1 表示“有差异”而不是单指回归，要结合 `verdict` 和 `caveats` 解读。

`compare` 只返回对比结果：`--json` 输出下方结构，否则输出摘要。0 表示报告中的用例结果和可观察行为一致，1 表示存在变化（包括新增、删除、无法归因和可测性变化），2 表示文件不可读、报告无效、两份报告类型不一致或 `--case` 没有匹配项。`--case` 可重复指定，只保留这些用例的对比条目。`run` 的 `--case` 同样可重复；`run` 与 `compare` 任一指定名称不存在都会报错并返回 2，不会只执行或对比匹配到的子集。报告和摘要都可能含私有 OCR 文字，请本地保存。

库调用使用纯函数 `compareScenarios(before, after, { cases } = {})`，从 `@windsland52/maafw-test/scenario` 或包根导出。`before` / `after` 可以是 `runScenario()` 返回的两份单条结果，也可以是两个 `run --json` 批量报告；两种类型不能混合。单条结果用 `id` 对齐（未设置 `id` 时两边都按单条匹配）。`cases` 为可选的用例 ID 列表。函数不读文件、不访问 MaaFW、不修改入参，适合 Stateplan 等调用方直接消费。

```js
import { compareScenarios } from '@windsland52/maafw-test/scenario';

const diff = compareScenarios(before, after);
if (diff.changed) {
  for (const item of diff.cases) {
    if (item.verdict === 'regression') console.log(item.id, item.differences);
  }
}
```

### 报告结构

`compareScenarios` 返回 `schema: "maa-scenario-diff/2"`：

- `changed`：匹配的用例是否有非 `unchanged` 的结果，或 `added` / `removed` 是否有内容。`notRun` 不算变化。
- `summary`：只统计实际参与对比的用例：`compared`、`unchanged`、`regression`、`fixed`、`behaviorChange`、`testabilityChange`、`inconclusive`。没有共同执行的用例时 `compared: 0`。
- `added`、`removed`：只在某一侧报告中的用例 ID 数组。
- `notRun`：另一侧 `scope` 目录里存在但没有执行的用例，`[{ id, missing: "before" | "after" }]`。
- `coverage`：两侧 `{ selected, catalog, partial }`，用于看是否只执行了部分用例。
- `environment`：两份报告记录的框架版本和资源哈希集合及是否变化。资源哈希变化只作环境记录，不妨碍归因。
- `cases`：只包含实际参与对比（两侧都有结果）的用例，每项只有 `id`、`verdict`、`status`、`caveats`、`differences`。

```json
{
  "schema": "maa-scenario-diff/2",
  "changed": true,
  "summary": { "compared": 1, "unchanged": 0, "regression": 1, "fixed": 0, "behaviorChange": 0, "testabilityChange": 0, "inconclusive": 0 },
  "added": [],
  "removed": [],
  "notRun": [],
  "cases": [
    {
      "id": "wilderness.product.entry",
      "verdict": "regression",
      "status": { "before": "passed", "after": "failed" },
      "caveats": [],
      "differences": {
        "nodes": { "hunks": [{ "beforeIndex": 1, "afterIndex": 1, "removed": ["Finish"], "inserted": ["Other"] }] },
        "final": { "before": "products", "after": "inventory" }
      }
    }
  ]
}
```

判定规则集中在 `verdict`，所有匹配用例都遵循：

| 条件 | verdict |
| --- | --- |
| 没有可观察的结果或行为差异 | `unchanged` |
| 任一侧是 `untestable` 或 `error`，且存在差异 | `testability-change` |
| 有差异，但测试条件变化或证据不足（有 `caveats`） | `inconclusive` |
| 输入和证据可比，通过 → 失败 | `regression` |
| 输入和证据可比，失败 → 通过 | `fixed` |
| 其他可观察执行行为变化（两次都通过也可能） | `behavior-change` |

`testability-change` 优先于 `inconclusive`；两次都 `untestable` / `error` 但有行为差异也归 `testability-change`，行为差异仍保留在 `differences`。新增、删除、未执行不属于行为 verdict，单独放在报告顶层。

报告读取时（`run --baseline` 也会在开始执行前）校验当前格式：每条结果必须有合法的 `status`；实际参与比较的数组一旦存在，元素必须有基本结构——例如点击/滑动操作必须记录与 `matched` 一致的合法 `region`（命中时是区域下标，未命中时是 `null`；`matched: true` 配 `null` 或 `matched: false` 配下标都被拒绝），`nodes` 是字符串、流转/执行/识别/依赖项是对象。`scenario` 快照存在时复用 `parseCases` 同一套场景校验规则，`clicks: [null]`、`expect.recognition: [null]` 这类损坏基线会在执行前被拒绝。存在执行记录时，顶层和每条执行记录的 `taskId` 必须完整，避免主任务归属被静默判成子任务。字段缺失仍按 `evidence` 处理，但字段存在却形状错误是损坏报告，直接返回 2，不会跑到执行结束才报错。

`options.allowMissingResources` 缺失或不是布尔值时会记 `evidence`，不会默认当作 `false` 或直接拒绝；这是与实现一致的“证据不足、停止归因”处理。不再接受仅凭 `passed` 推断状态或省略 `region` 的历史格式。

#### differences

只列实际有差异的维度。`nodes`、`operations`、`executions` 用 Myers 对齐后的 `hunks` 表示（`beforeIndex`、`afterIndex`、`removed`、`inserted`），不再另存一份 `added` / `removed`；`transitions` 另有 `modified` 描述同一流转的字段变化；`final` 是 `{ before, after }`；`recognition` 是场景声明的额外识别检查的 `added` / `removed` / `changed`；`result` 比较 `engineOk`、`rawStatus`、错误文本和结构化 `issues` 的增删；`availability` 比较 `unavailable` 与 `unsupportedActions`。插入一个节点不会把后续相同节点都报成变化，循环和重复按序列对齐结果处理。`coarse: true` 表示序列过长时的粗略对齐。各维度差异带自己的索引，不提供跨节点的全局“首个分歧”。

不参与行为比较的数据：识别尝试 `attempts` 和 `attemptCount`（保留在场景报告中供调试和 Stateplan 使用）、识别框 `box`、识别分数、流转的 `matchingFrames` 上下文、任务/节点/动作内部数字 ID、时间与耗时、轮询截图次数、同一有效区域内的原始点击坐标、滑动时长和触点编号。`input_text`、按键、滚动量等非指针操作的参数仍比较。点击和滑动比较 `op`、顺序、次数及 `from` / `to` / `matched` / `moved` 与命中区域身份 `region`；`region` 是当前画面 `transitions` 的 0 起始下标，未命中为 `null`，区域不同即使通往同一画面也算行为变化。场景里显式写的识别断言（如 `expect.recognition.box`）仍由 `evaluateScenario` 精确核对，结果为测试状态或 issues 的差异。

#### caveats

`caveats` 现在是带依据的对象，不再有单独的 `comparability`、`incomplete` 字段：

- `{ code: "definition", field, before, after }`：`start`、`clicks`、`stopAfter` 或 `allowMissingResources` 变化。
- `{ code: "expectation", field, before, after }`：`expect` 变化。比较前语义归一化：`never` 按集合排序，`transitions` / `recognition` 是不分先后的独立检查可重排，省略 `first` 与 `first: false` 等价；`nodes` / `inputs` 的顺序仍然有意义。复杂对象直接给出改前改后，不做通用对象差分。
- `{ code: "frames", frame, change: "added" | "removed" | "changed" }`：测试截图变化；截图哈希缺失、空集合、缺帧或不是 64 位十六进制时不宣称截图一致，而是下面的 `evidence`。
- `{ code: "entry", before, after }`、`{ code: "framework", before, after }`：执行入口或 MaaFW 版本不同。
- `{ code: "evidence", field, missing: "before" | "after" | "both" }`：报告缺少必要字段（如 `scenario`、`options`、`engineOk`、`rawStatus`、`issues`、`operations`、`final`）。`frames` 证据不足时为 `{ code: "evidence", field: "frames", side, missing | invalid }`。缺失字段不会拿来和真实值比较，也不会补造成节点新增。

存在任何 `caveat` 时，有差异的用例只判 `inconclusive`（`testability-change` 除外）；没有差异时仍为 `unchanged`，caveats 保留为提示。

场景结果仍用 `schema: "maa-scenario-result/1"`，字段包括 `scenario`（运行开始时深拷贝保存的场景定义快照，之后修改调用方手里的 `scenario` 不会改写旧报告）、`options: { allowMissingResources }`、结构化 `issues`、操作命中的 `region` 和带 `attempts` 的原始执行记录。不再保存 `fingerprints`、`order`，对比器也不使用 `revision`；`revision` 仍为 Stateplan 等外部消费者保留。CLI 批报告带 `schema: "maa-scenario-run/1"` 与 `scope: { catalog, selected }`。`selected` 中每个用例都必须有结果、每个结果也必须属于 `selected`，否则报告视为损坏，比较直接报错（CLI 退出 2）；只有 `catalog` 中存在但 `selected` 未包含的用例才是 `notRun`。

## 在其他工具里使用

- `@windsland52/maafw-test/scenario` 提供 `parseCases`、`runScenario`、`evaluateScenario` 和纯函数 `compareScenarios`。库调用可传入 `runtime`。未指定时，设置了 `MAAFW_VERSION` 就使用对应的缓存，否则优先用可解析的 `@maaxyz/maa-node`。没有绑定时请先运行 `npx maafw-test setup` 准备默认版本。库调用不会自动下载。
- `runScenario` 的 `agents` 可传 `readInterfaceAgents(interfaceFile, { maaVersion, clientVersion }).agents` 或同形状配置，用来启动并连接项目 AgentServer（见下节）。导出的 `buildAgentEnv` 生成注入的 PI 环境变量。
- `@windsland52/maafw-test/samples` 提供 `readSamples(file)`、`runSamples({ samples, bundles, runtime })` 和 `compareSamples(before, after, { nodes, manifest })`；传 `manifest: readSamples(file)` 可按完整登记区分改绑与删除。`readSamples(file, { nodes })` 或 `{ frames }` 只解析选中的图片。
- `@windsland52/maafw-test/frames` 提供 `createFrameDevice`。只需要画面切换或 Bench 适配器时，可安装[无依赖的 maafw-frames](packages/frames/README.md)；尚未发布或验证本地改动时，运行 `npm pack ./packages/frames`。
- 用 Node.js 24 执行 `pnpm run test:bench ../MaaFrameworkBench` 可选测本地和 HTTP 设备兼容性。仅对可信的 Bench 检出运行。

### 只执行 Pipeline，交给调用方判定

`executePipeline` 和 `runScenario` 共用 MaaFW 6 的资源加载、Agent 连接、任务执行和事件采集。前者只执行一次入口任务，不接收场景预期、`stopAfter` 或独立识别探测。下面的调用在子进程中执行，默认超时 30 秒。

```js
import { executePipeline } from '@windsland52/maafw-test/execution';

const result = await executePipeline({
  bundles: ['./resource/base'],
  entry: 'Main.Start',
  ocrModelDir: './vendor/ocr',
  device: {
    screens: [
      { name: 'home', path: './home.png', transitions: [{ area: [140, 300, 320, 140], target: 'stock' }] },
      { name: 'stock', path: './stock.png' },
    ],
  },
  onEvent(event) {
    if (event.msg === 'Recognition.Succeeded') console.log(event.name, event.text);
  },
});
console.log(result.engineOk, result.final, result.unavailable, result.unsupportedActions);
```

`ocrModelDir` 可省略。提供时，资源包加载后再加载该目录。同步回调 `onEvent` 接收带时间戳的框架事件，成功识别的 `text` 取原始最佳结果，缺失时为 `null`。`engineOk` 只描述框架状态，调用方还需检查缺失依赖和不支持的动作，并自行判断业务结果。运行异常和超时会拒绝 Promise。

本地模式返回 `operations`、`history` 和 `final`。每条操作的 `screen` 是操作前的画面。远程模式只传 `device: { url, token }`，由宿主调用 `@windsland52/maafw-test/frames/http` 的 `serveFrames` 保管设备状态和截图，结束后从 `frames.screen()` 取终态并关闭服务。HTTP 只隔离设备协议，运行不可信提交还需另行限制文件和网络访问。

已自行管理一次性子进程的工具可在该进程内调用 `executePipelineInProcess`。它使用指定的 `runtime` 或已安装的 `@maaxyz/maa-node`。外层负责超时、进程树清理和显式退出，不能在长期运行的服务进程里直接调用。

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

连接后，实际执行到的 Custom 节点按 agent 的 `custom_action_list` / `custom_recognition_list` 判定：已注册就真实执行；未注册的名字（例如 MaaEnd 里故意不注册的 `ERROR`、`325`）仍记为不支持。`--maa-version` 需要和项目 agent 使用的协议版本一致（M9A 当前是 6.1.0-rc.1，MaaEnd 的 agent 需要先按项目方式构建，或使用 install 目录下的 interface.json）。agent 启动耗时计入 `--timeout-ms`；启动失败报错会带上日志路径；worker 被超时终止时，父进程按 worker 记录的 pid 文件回收残留的 agent 子进程。

流转预期默认要求出现过指定判断。对顺序敏感的判断可在 `expect.transitions` 某一项加 `first: true`，核对该来源在指定画面的第一次选择。先走错再回查也会失败。若更早的同源选择无法确认画面，检查也无法通过。省略 `frame` 时检查该来源的第一次选择。用 `expect.inputs: []` 表示禁止输入，或用 `[click, click]` 精确约束整条场景的输入类型和次序。未指定时沿用原来的宽松检查。

场景中实际尝试过的候选如果依赖未注册的 Custom 识别器，即使后续兜底节点成功，也会判为无法测试。`--allow-missing-resources` 只允许缺少图片或模型，不能跳过 Custom 注册检查。

`expect.recognition` 在正式回放结束后独立运行。配置了 Agent 时，每条探测都重新启动 Agent，耗时计入同一场景的 `--timeout-ms`。隔离范围包括任务、控制器、资源和 Agent 进程内状态。项目 Agent 自行写入的文件或外部服务状态由项目管理。场景报告和每条探测分别记录加载时的 `resourceHash`，向资源目录写入日志也可能改变这个值。探测与回放使用的同一张截图如果发生变化会报错。

## 版本与报告

`--maa-version` 优先于环境变量 `MAAFW_VERSION`。默认 auto 与开发测试均使用 MaaFW `6.1.0-rc.1`。可指定确切版本或显式选择 latest。项目按 MaaFW 6 的事件协议维护，旧版本不保证兼容。首次使用通过 `@nekosu/maa-version-manager` 准备本平台的运行库，支持 `--registry npm` 和 `--registry cnpm`。缓存默认在本地应用数据或用户缓存目录下的 `maafw/runtime`，可用 `--cache` 更改。CI 建议先用 setup 固定版本，后续传相同版本和 `--offline`。缓存缺失或版本不符时报错。

`setup` 和每次准备运行库都会在独立进程加载实际原生绑定并核对版本，不只看标记文件。缓存里缺原生文件或加载失败会报出具体路径和修复方法；离线时不改缓存，联网时只删除并重新准备损坏的目标版本。

`check` 和 `run` 的报告及各条结果保留 `passed`，并用 `status` 区分通过（`passed`）、预期不符（`failed`）、无法测试（`untestable`）和运行错误（`error`）。汇总时运行错误和无法测试优先于预期不符。任一侧无法测试时，基线对比只报告可测性和登记信息的变化，不判定行为回归或恢复。

`--json` 输出命中框、可用的 OCR 文本与得分、框架版本、资源和帧指纹等。报告可能含私有信息，请在本地保存。`--timeout-ms` 设置每批扫描或每个场景的超时。退出码 0 表示扫描完成或用例全部通过，1 表示用例未通过，2 表示输入、运行错误、缺少识别依赖或其他无法测试的情况。
