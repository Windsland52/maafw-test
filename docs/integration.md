# 在其他工具里使用

- `@windsland52/maafw-test/scenario` 提供 `parseCases`、`runScenario`、`evaluateScenario` 和纯函数 `compareScenarios`。库调用可传入 `runtime`。未指定时，设置了 `MAAFW_VERSION` 就使用对应的缓存，否则优先用可解析的 `@maaxyz/maa-node`。没有绑定时请先运行 `npx maafw-test setup` 准备默认版本。库调用不会自动下载。
- `runScenario` 的 `agents` 可传 `readInterfaceAgents(interfaceFile, { maaVersion, clientVersion }).agents` 或同形状配置，用来启动并连接项目 AgentServer（见[场景回放](scenarios.md)）。导出的 `buildAgentEnv` 生成注入的 PI 环境变量。
- `@windsland52/maafw-test/samples` 提供 `readSamples(file)`、`runSamples({ samples, bundles, runtime })` 和 `compareSamples(before, after, { nodes, manifest })`；传 `manifest: readSamples(file)` 可按完整登记区分改绑与删除。`readSamples(file, { nodes })` 或 `{ frames }` 只解析选中的图片。
- `@windsland52/maafw-test/frames` 提供 `createFrameDevice`。只需要画面切换或 Bench 适配器时，可安装[无依赖的 maafw-frames](../packages/frames/README.md)；尚未发布或验证本地改动时，运行 `npm pack ./packages/frames`。
- 用 Node.js 24 执行 `pnpm run test:bench ../MaaFrameworkBench` 可选测本地和 HTTP 设备兼容性。仅对可信的 Bench 检出运行。

## 只执行 Pipeline，交给调用方判定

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

## 版本与报告

`--maa-version` 优先于环境变量 `MAAFW_VERSION`；两者都没指定时默认 `auto`。`auto` 在联网时解析 npm 的 `latest` 并准备它，`--offline` 时选择已缓存的最新 MaaFW 6.x；`latest` 只从 registry 解析，离线会直接报错。需要可复现运行时，传确切版本或设置 `MAAFW_VERSION`。

当前按 MaaFW 6 的事件协议维护，不承诺 5.x 或未来的 7.x。开发测试使用 lockfile 里实际安装的 `@maaxyz/maa-node` 版本，不在代码或文档里写死候选版本；升级锁定版本用 `pnpm update @maaxyz/maa-node`，超出依赖范围的版本才需要调整范围。首次使用通过 `@nekosu/maa-version-manager` 准备本平台的运行库，支持 `--registry npm` 和 `--registry cnpm`。缓存默认在本地应用数据或用户缓存目录下的 `maafw/runtime`，可用 `--cache` 更改。CI 要复现实验时，显式传确切版本（或设置 `MAAFW_VERSION`），后续用相同版本和 `--offline`。缓存缺失或版本不符时报错。

`setup` 和每次准备运行库都会在独立进程加载实际原生绑定并核对版本，不只看标记文件。缓存里缺原生文件或加载失败会报出具体路径和修复方法；离线时不改缓存，联网时只删除并重新准备损坏的目标版本。

`check` 和 `run` 的报告及各条结果保留 `passed`，并用 `status` 区分通过（`passed`）、预期不符（`failed`）、无法测试（`untestable`）和运行错误（`error`）。汇总时运行错误和无法测试优先于预期不符。任一侧无法测试时，基线对比只报告可测性和登记信息的变化，不判定行为回归或恢复。

`--json` 输出命中框、可用的 OCR 文本与得分、框架版本、资源和帧指纹等。报告可能含私有信息，请在本地保存。`--timeout-ms` 设置每批扫描或每个场景的超时。退出码 0 表示扫描完成或用例全部通过，1 表示用例未通过，2 表示输入、运行错误、缺少识别依赖或其他无法测试的情况。
