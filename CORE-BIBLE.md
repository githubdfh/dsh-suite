# CORE BIBLE — dsh-suite

> 接手本仓库的 Agent 或维护者先读这一页。架构细节见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)，启动器操作见 [`launcher/MAINTAINER-GUIDE.md`](launcher/MAINTAINER-GUIDE.md)。

## 1. 定位

`dsh-suite` 是 DSH 的本机适配/自动化层，仅包含：

- `launcher/`：桌面启动器、自动升级、UI 锚点补丁、兼容性闸门、插件更新与自检。
- `scripts/`：机器状态导出、状态总览、组合快照、整体验证。

本仓库不承载独立的业务插件或第三方插件源码。

## 2. 当前基线

- DSH：`0.4.1-alpha.2`，更新器由 `newest` 选择全局 dist-tags 中最高 semver。
- 更新器：`%LOCALAPPDATA%\DSH Win Quick Launcher\update-dsh.ps1`；日志同目录 `update.log`。
- 计划任务：`DSH Harness Auto Update`，登录后 1 分钟及每日 10:00。
- 每日兼容检查：DSH schedule `schedule-bbcfce55-87bf-455c-a16d-d15cf1e6bf11`，每日 10:05。
- 状态文件：`%DSH_WORKSPACE%\其他\.plugin-compat-check\state.json`。
- 兼容策略：`launcher/compat-policy.json`，默认 `block`。
- 插件更新策略：`launcher/plugin-update-policy.json`，只接受作者官方来源。

## 3. 部署结构

- `launcher/` 通过 `%LOCALAPPDATA%\DSH Win Quick Launcher` junction 部署。
- monorepo 物理根：`%DSH_WORKSPACE%\dsh\dsh-suite`。
- 修改物理文件只用 D 盘真实路径，不要删除或替换 junction。

## 4. 自动更新流程

1. `resolve-dsh-release.mjs` 动态选择发布版本并核对目标 Node 引擎。
2. 运行中保护：任一 DSH 服务在运行时延后，不覆盖运行中的安装。
3. `compat-gate.ps1` 评估非官方插件声明；有声明兼容的更新候选时允许 `AUTO-READY`。
4. `npm install -g @deepseek-ai/dsh@<确切版本>`。
5. `patch-dsh-ui.ps1` 重打侧栏默认展开锚点。
6. `update-global-plugins.ps1` 更新 policy 标记 `globalNpm:true` 的官方全局副本。
7. `update-plugins.ps1` 逐个更新已初始化的 profile，web 最后。
8. 失败时保留/恢复 profile 控制文件；记录日志与待决策状态。

## 5. 非官方插件原则

- 第三方插件只使用作者官方 npm 包或 policy 明确列出的作者官方 GitHub Release/镜像。
- 不修改第三方源码或清单，不放宽声明，不使用 fork 或未发布构建。
- 自制插件由各自独立仓库维护；本仓库只通过 profile 实际依赖动态发现并报告。
- 启用状态永远由用户控制，更新器不切换 `dsh.profile.bundles`。

## 6. 状态与验证

- `scripts/status.ps1`：安装版本、解析目标、闸门、计划任务、最近日志。
- `launcher/verify-launcher.ps1 -Channel newest`：启动器自检、UI 锚点、闸门干跑。
- `scripts/verify-all.ps1`：启动器自检 + 闸门干跑 + 仓库清洁度。
- 插件运行时以 `plugin_manager list_plugins` 的 `fiberPhase` 和 `list_bundles` 为准；声明通过不等于已激活。
- 升级成功后运行 `scripts/snapshot.ps1`，记录当前 DSH 与仓库 HEAD。

## 7. 坑与约定

- 所有 PowerShell 命令使用 PowerShell 7（`pwsh`）。
- 启动器目录可能被运行中的进程作为 CWD 锁定；更新必须等待 DSH 关闭。
- 真实源文件只在 D 盘物理路径修改，junction 只是兼容入口。
- 同步检查 `update.log` 的 `plugin update preplan:`、`AUTO-READY`、`global plugin update:` 与各 profile 结果，避免只看干跑。

## 8. 文档地图

| 文档 | 内容 |
|---|---|
| `docs/ARCHITECTURE.md` | monorepo 结构、更新流、边界与 git 工作方式 |
| `launcher/MAINTAINER-GUIDE.md` | 启动器维护、补丁、闸门、插件更新与回滚 |
| `docs/daily-task-prompt.md` | 每日任务参考副本（活体在 DSH schedule） |
| `suite.json` | 本仓库组件、路径与耦合点 |
| `snapshots/` | 本仓库已知良好组合 |
