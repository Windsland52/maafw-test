# maafw-frames

这个 npm 包只依赖 Node.js。安装后即可导入下列入口；未发布或需要验证本地改动时，可在本仓库对 `packages/frames` 执行 `npm pack` 后安装生成的 tarball。每次调用 `createFrameDevice` 都从第一张图开始。连续截屏会返回同一张图，只有调用 `point(x, y)` 才可能切屏。

```js
import { createFrameDevice } from '@windsland52/maafw-frames';

const device = createFrameDevice([
  { name: 'home', path: 'home.png', transitions: [{ area: [10, 20, 50, 30], target: 'mail' }] },
  { name: 'mail', path: 'mail.png' },
]);
const first = device.screencap();
const { from, to, matched, moved, region } = device.point(15, 25);
console.log(from, to, matched, moved, region); // home mail true true 0
```

用可信的本地 PNG 路径，或用 `image` 传入已编码的 `Uint8Array`。调用方负责检查图片、尺寸和坐标系。截屏返回缓存的 `ArrayBuffer`，调用方应只读使用。矩形按声明顺序匹配，左上边界算命中，右下边界不算。点空白时 `matched`、`moved` 都为假且 `region` 为 `null`。命中指向当前画面的区域时只有 `matched` 为真。`region` 是命中的区域在当前画面 `transitions` 中的 0 起始下标，同一区域内的不同坐标共享该值，不同区域即使去向同一画面也能区分。

调用方负责将动作转换成坐标并判定动作是否正确。需要 MaaFrameworkBench 形式的设备时，单独导入 `@windsland52/maafw-frames/bench` 的 `createFrameActor(screens, shotsDir?)`。它提供 `actor`、`ops()`、`state()` 和 `screen()`。点击按落点、滑动按终点、直接触摸按按下位置切屏。可选的 `shotsDir` 应为本次运行独占，第一次交图时才创建。Shell 请求始终返回空值。

在宿主用 `@windsland52/maafw-frames/http` 的 `await serveFrames(screens, { shotsDir })` 启动设备，默认监听本机随机端口。将返回值中的 `url`、`token` 交给执行进程，在那里用 `@windsland52/maafw-frames/remote` 的 `remoteFramesActor(url, token)` 创建控制器。每次请求超时 5 秒。宿主用 `frames.ops()` 和 `frames.screen()` 读取操作和最终画面，并在 `finally` 中 `await service.close()`。服务没有读内部状态的端点。
