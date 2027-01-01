# maafw-test

给 AI 调试 Pipeline 和项目回归用的离线命令。输入是已选好的 MaaFW 资源目录、PNG 和可选的场景用例。无需业务计划、真实设备、项目 Agent 或编辑器。只加载可信的本地资源。

- 用单图图例检查识别、文字、命中框和动作。
- 扫描识别候选，生成场景草稿。
- 用真实 MaaFW Tasker 和离线控制器回放场景，验证流转、输入和 Custom 节点。
- 保存基线，对比图例或场景报告。

## 安装

需要 Node.js 22.13 或更高版本。在仓库根目录执行：

```sh
pnpm install --frozen-lockfile
pnpm test
```

发布到 npm 后可用 `npm install -D @windsland52/maafw-test`，随后使用 `npx maafw-test`。尚未发布或需要验证本地改动时，在本仓库运行 `npm pack`，在使用方执行 `npm install -D <生成的 .tgz 路径>`。包内不含示例、截图和测试报告。

## 快速试用

下面的演示需要相邻目录的 M9A，画面取自本仓库的合成样本：

```sh
node src/cli.mjs setup
node src/cli.mjs check --bundle ../M9A/resource/base --samples examples/samples.yaml --offline
node src/cli.mjs scan --bundle ../M9A/resource/base --images examples/frames --owner WildernessProductTask --draft product.draft.yaml --offline
node src/cli.mjs run --bundle ../M9A/resource/base --images examples/frames --entry WildernessProductTask --cases examples/wilderness.cases.yaml --offline
```

## 文档

- [单图图例](docs/samples.md)：图例 YAML、识别与动作断言、基线检查。
- [场景回放](docs/scenarios.md)：候选扫描、场景 YAML、流转与 Custom Agent。
- [场景回归对比](docs/scenario-comparison.md)：报告对比、判定规则、`differences` 与 `caveats`。
- [在其他工具里使用](docs/integration.md)：库入口、`executePipeline`、运行环境和报告状态。
- [设计](docs/design.md)：代码分工与比较设计。
- [离线画面设备](packages/frames/README.md)：可单独安装的 `maafw-frames`。
- [发布流程](RELEASING.md)：维护者发布说明。
