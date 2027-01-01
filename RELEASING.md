# 发布指南

发布由 `v<version>` tag 触发，由 GitHub Actions 完成。一次发布同时发布 `@windsland52/maafw-test` 和
`@windsland52/maafw-frames`，两者的 `version` 必须相同。npm 使用 trusted publishing（OIDC），仓库和
workflow 里不保存 npm token。

## 首次发布前的一次性配置

npm 目前没有给尚不存在的包预配置 trusted publisher 的入口，两个包都还没有发布过。因此第一次
必须先人工完成 bootstrap，让包在 npm 上存在；这无法由本仓库的 CI 代替。

如果希望**首个正式版本也由 CI 经 OIDC 带 provenance 发布**，推荐发布一次性占位版本：

1. 在干净的发布提交上执行 `pnpm install --frozen-lockfile`、`pnpm release:check`。
2. 本地 `npm login` 后，把两个 `package.json` 临时改成 `0.0.0-bootstrap.1`，分别执行
   `npm publish --access public --tag bootstrap`，再还原改动。占位版本会挂在 `bootstrap`
   dist-tag 下；作为包的第一个真实版本，npm 也会把 `latest` 指向它。正式版本发布前默认安装
   拿到的是占位包；预发布版本只更新 `next`，要等稳定版本发布才会覆盖 `latest`。
3. 在 npmjs.com 的两个包页面进入 **Settings → Trusted publishing**，为每个包各添加一条
   GitHub Actions 配置：
   - Organization or user：`Windsland52`
   - Repository：`maafw-test`
   - Workflow filename：`release.yml`（只填文件名）
   - Environment name：留空
   - Allowed actions：勾选 `npm publish`（新配置可能默认只允许 `npm stage publish`）

   也可以在 npm ≥ 11.15 上用 `npm trust github` 分别配置两个包，例如：

   ```sh
   npm trust github @windsland52/maafw-frames --repo Windsland52/maafw-test --file release.yml --allow-publish
   npm trust github @windsland52/maafw-test --repo Windsland52/maafw-test --file release.yml --allow-publish
   ```

4. 新建的 trusted publisher 配置要求在 **2 天**内完成第一次成功发布。配置好后马上推下面
   的正式 tag，由 `release.yml` 发布真正的首个版本；只跳过已有版本、没有实际 OIDC 发布的运行
   不算验证。

另一种做法是直接在本地人工发布真实的 `0.1.0-alpha.1`（两个包分别执行
`npm publish --access public --tag next`）。这样首个版本没有 CI provenance；等下个版本要发时
再按上面的界面配置 trusted publisher，并在 2 天内由 CI 完成一次实际发布。

## 维护 CHANGELOG

- CHANGELOG 记录的是相对上一个已发布版本的差异，不记录开发过程中的返工或中间状态。
- **首次发布还没有上一个版本**：本轮全部内容都属于即将发布的第一个版本段。不要虚构上一版本，
  也不要把同一轮开发拆成“旧版本”和 `[Unreleased]`。
- 已有发布版本后，后续改动先写入 `## [Unreleased]`，按 `Added`、`Changed`、`Fixed` 等归类；
  准备发版时再整理成新的 `## [<version>] - <日期>` 段。
- 版本段在真正发版后才冻结。后续改动写进 `[Unreleased]`，不能回填到已发布版本段。
- 已发布版本不能不带日期，历史版本段不要重写；需要更正时发新版本。

## 发版步骤

1. 整理出非空的 `## [<version>] - <日期>` 版本段，并确认两个 `package.json` 使用同一个版本号
   （例如 `0.1.0-alpha.1`）。首次发布没有上一个版本，全部内容只写这一个版本段；已有发布版本
   时，再把 `[Unreleased]` 中属于本次发布的条目提炼成新版本段。
2. 本地确认：

   ```sh
   pnpm install --frozen-lockfile
   pnpm release:check
   ```

   `release:check` 会校验两个包的版本、发布元数据、打包目标和 CHANGELOG 段落，再运行单元测试和
   `test/smoke-consumer.mjs` 的打包后消费方冒烟测试。冒烟测试会准备 MaaFW 运行时，需要联网。
3. 提交版本与 CHANGELOG，打附注 tag 并推送：

   ```sh
   git add package.json packages/frames/package.json CHANGELOG.md
   git commit -m "chore(release): <version>"
   git tag -a v<version> -m "v<version>"
   git push origin master v<version>
   ```

   只有发布成功（至少一个包已发布到 npm，或 GitHub Release 已创建）后，tag 才不可变。如果整个
   run 在发布前失败（例如 `pack` 失败，`publish` 和 `release` 都没有执行），可以修复后删除并
   重建同一个 tag；一旦有包发布成功，就不再移动 tag，修复后发新版本。

## workflow 做什么

`.github/workflows/release.yml` 只接受 `refs/tags/v<version>`；`workflow_dispatch` 也必须选择 tag。

| 任务 | 行为 |
| --- | --- |
| `pack` | 校验 tag 与两个 `package.json` 的版本及 CHANGELOG 一致；在 Node 24 上运行 `pnpm release:check`，打出两个 tarball 并上传 artifact |
| `publish` | 用 Node 24 自带的 npm（必须 ≥ 11.5.1），通过 OIDC 依次发布 `maafw-frames`、`maafw-test`；同时传 `--provenance --access public` |
| `release` | 用 tag 树上 `CHANGELOG.md` 的该版本段落创建 GitHub Release，挂上两个 tarball；带 `-` 的版本标为 prerelease |

`publish` 不检出源码、不重新构建，只发布 `pack` 上传的 tarball。版本带 `-`（如 alpha/beta）时
dist-tag 为 `next`，正式版本为 `latest`。发布前会查询 npm；已存在的版本跳过，所以部分失败后
重跑同一个 tag 是安全的。`release` 在 Release 已存在时也会跳过。

`publish` 作业不写 `registry-url`、不设置 `NODE_AUTH_TOKEN`：setup-node 写入的占位 token 会遮蔽
OIDC 交换，npm 会让认证失败看起来像 `E404`。工作流会显式拒绝非空的 `NODE_AUTH_TOKEN`，并清掉
`.npmrc` 中可能残留的 npmjs token。

如果发布报认证失败，检查 npm 上对应包的 trusted publisher 的仓库、workflow 文件名（`release.yml`）、
environment 是否完全一致，以及是否允许了直接的 `npm publish`。两个包要**分别**配置；信任关系按
包名绑定，改包名或 workflow 文件名后都要重新配置。
