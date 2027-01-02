# 场景回归对比

场景的编写与回放见[场景回放](scenarios.md)。场景测试也可以像单图图例一样保存基线。同一批场景先在修改前跑一次并保存 `--json` 报告，修改 Pipeline 或资源后再跑一次；对比只读两份 JSON，不执行 MaaFW，也不加载原生绑定。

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

库调用使用纯函数 `compareScenarios(before, after, { cases } = {})`，从 `@windsland52/maafw-test/scenario` 或包根导出。`before` / `after` 可以是 `runScenario()` 返回的两份单条结果，也可以是两个 `run --json` 批量报告；两种类型不能混合。单条结果用 `id` 对齐（未设置 `id` 时两边都按单条匹配）。`cases` 为可选的用例 ID 列表。函数不读文件、不访问 MaaFW、不修改入参，适合 MaaFW Flow 等调用方直接消费。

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

不参与行为比较的数据：识别尝试 `attempts` 和 `attemptCount`（保留在场景报告中供调试和 MaaFW Flow 使用）、识别框 `box`、识别分数、流转的 `matchingFrames` 上下文、任务/节点/动作内部数字 ID、时间与耗时、轮询截图次数、同一有效区域内的原始点击坐标、滑动时长和触点编号。`input_text`、按键、滚动量等非指针操作的参数仍比较。点击和滑动比较 `op`、顺序、次数及 `from` / `to` / `matched` / `moved` 与命中区域身份 `region`；`region` 是当前画面 `transitions` 的 0 起始下标，未命中为 `null`，区域不同即使通往同一画面也算行为变化。场景里显式写的识别断言（如 `expect.recognition.box`）仍由 `evaluateScenario` 精确核对，结果为测试状态或 issues 的差异。

#### caveats

`caveats` 现在是带依据的对象，不再有单独的 `comparability`、`incomplete` 字段：

- `{ code: "definition", field, before, after }`：`start`、`clicks`、`stopAfter` 或 `allowMissingResources` 变化。
- `{ code: "expectation", field, before, after }`：`expect` 变化。比较前语义归一化：`never` 按集合排序，`transitions` / `recognition` 是不分先后的独立检查可重排，省略 `first` 与 `first: false` 等价；`nodes` / `inputs` 的顺序仍然有意义。复杂对象直接给出改前改后，不做通用对象差分。
- `{ code: "frames", frame, change: "added" | "removed" | "changed" }`：测试截图变化；截图哈希缺失、空集合、缺帧或不是 64 位十六进制时不宣称截图一致，而是下面的 `evidence`。
- `{ code: "entry", before, after }`、`{ code: "framework", before, after }`：执行入口或 MaaFW 版本不同。
- `{ code: "evidence", field, missing: "before" | "after" | "both" }`：报告缺少必要字段（如 `scenario`、`options`、`engineOk`、`rawStatus`、`issues`、`operations`、`final`）。`frames` 证据不足时为 `{ code: "evidence", field: "frames", side, missing | invalid }`。缺失字段不会拿来和真实值比较，也不会补造成节点新增。

存在任何 `caveat` 时，有差异的用例只判 `inconclusive`（`testability-change` 除外）；没有差异时仍为 `unchanged`，caveats 保留为提示。

场景结果仍用 `schema: "maa-scenario-result/1"`，字段包括 `scenario`（运行开始时深拷贝保存的场景定义快照，之后修改调用方手里的 `scenario` 不会改写旧报告）、`options: { allowMissingResources }`、结构化 `issues`、操作命中的 `region` 和带 `attempts` 的原始执行记录。不再保存 `fingerprints`、`order`，对比器也不使用 `revision`；`revision` 仍为 MaaFW Flow 等外部消费者保留。CLI 批报告带 `schema: "maa-scenario-run/1"` 与 `scope: { catalog, selected }`。`selected` 中每个用例都必须有结果、每个结果也必须属于 `selected`，否则报告视为损坏，比较直接报错（CLI 退出 2）；只有 `catalog` 中存在但 `selected` 未包含的用例才是 `notRun`。
