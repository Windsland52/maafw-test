# Changelog

本项目的显著变更记录在此文件中。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [0.1.0-alpha.1] - 2027-01-01

### Added

- 离线单图图例检查（`check`）、候选扫描与草稿生成（`scan`）。
- 基于真实 MaaFW Tasker 的离线场景回放（`run`），支持输入、流转、识别检查、子任务断言及项目 AgentServer 的 Custom 节点。
- 可单独安装的 `@windsland52/maafw-frames` 设备包，以及供宿主与远程执行进程使用的 HTTP 设备。
- 图例报告与场景报告的基线比较，包含 `run --baseline`、`compare` 和纯函数 `compareScenarios`。
- 运行库自动选择：`auto` 联网时跟随 npm 的 `latest`，离线时使用最新缓存；需要可复现时显式指定版本。
