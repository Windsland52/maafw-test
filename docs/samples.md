# 用图例批量回归

在项目的测试目录维护一份 [samples.yaml](../examples/samples.yaml)。`frames` 按画面登记 PNG，路径相对于 YAML 所在目录。多个功能、语言、正例和反例可引用同一张图。不同语言的图片用不同 ID，分别写预期。无需为每个节点复制图片。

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

每条单图识别都从独立的任务上下文开始，图例之间不共享命中历史。在同一次 `And` 识别中，后面的子识别可以用 `roi` 引用前面已命中的节点名或 `sub_name`。例如先定位图标，再在图标旁识别次数。若需要从先前的任务步骤取得命中框，单图检查会报告无法测试。请在 `run` 中通过真实前置节点进入，并用 `expect.nodes` 或 `expect.transitions` 验证。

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
