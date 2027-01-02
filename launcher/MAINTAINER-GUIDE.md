# DSH Win Quick Launcher — 维护手册

本仓库只维护 DSH 的本机启动、自动升级、兼容性闸门与插件更新。独立插件和非本仓库组件不在维护范围内。

## 1. 基本事实

- 最后验证：2027-01-02
- 已知可用 DSH：`0.4.1-alpha.2`
- 更新入口：`update-dsh.ps1`，日志 `update.log`
- 固定要求：所有 PowerShell 命令使用 PowerShell 7（`pwsh`）
- 运行中更新必须延后，不能覆盖正在运行 DSH 的全局包。

## 2. 启动器

- 快捷方式目标必须是 `wscript.exe`，参数是带引号的 `start-web.vbs` 全路径。
- `launcher.cjs` 负责启动 `dsh web`，并在最后一次窗口关闭时停服及触发自动更新。
- `patch-dsh-ui.ps1` 只维护 `narrowExpanded` 锚点；锚点失配时 fail-closed，不要静默重建新包。

## 3. 自动更新流程

`update-dsh.vbs -Channel newest` → `update-dsh.ps1`：

1. `resolve-dsh-release.mjs` 从 npm 当前全部 dist-tags 选择最高 semver；动态读取目标 `engines.node`。
2. 如果有 DSH 服务运行，记录 `update deferred` 并退出；关窗或下次任务再触发。
3. 生成同目标插件更新计划并传给 `compat-gate.ps1`；可自动救援的 blocker 标为 `AUTO-READY`。
4. 闸门通过后安装解析出的确切 DSH 版本。
5. 运行 `patch-dsh-ui.ps1`。
6. 运行 `update-global-plugins.ps1` 更新 policy 标记 `globalNpm:true` 的官方全局副本。
7. 逐个运行 `update-plugins.ps1`：desktop/headless 等辅助 profile 先，web 最后。
8. 成功后更新日志和状态；失败按策略恢复 profile 文件。

## 4. 兼容性闸门

- `compat-policy.json` 默认 `block`；策略值只能是用户明确批准的 `block` / `allow-disable` / `ignore`。
- `update-blocked.json` 只由真实闸门写；报告中的手动通过不能替代真实日志中的闸门通过。
- `plugin-update-policy.json` 的第三方来源必须是作者官方 npm 包或明确配置的作者官方 GitHub Release/镜像。
- 第三方插件不能通过本地改源码、改写清单、放宽 `engines`、fork 或未发布构建来“修兼容”。
- 闸门仅证明声明放行；启动后必须用 `plugin_manager list_plugins` 检查 `fiberPhase`。

## 5. 插件更新

```powershell
# 只报告计划，不安装
pwsh -NoProfile -ExecutionPolicy Bypass -File .\update-plugins.ps1 -ProfileDir C:\Users\HRM\.dsh\profiles\web -DshVersion <版本> -ReportOnly
pwsh -NoProfile -ExecutionPolicy Bypass -File .\update-global-plugins.ps1 -DshVersion <版本> -ReportOnly
```

- `plan-plugin-updates.mjs` 动态发现 profile 的非官方依赖；`link:`/`file:` 只报告 `local-source`。
- registry 来源优先 npm 官方包；GitHub-release 来源需验证镜像 tarball 的 `.sha256` 和包内 `package.json`。
- 候选按最高稳定版本从新到旧检查，最新版不兼容时回退到更旧兼容版。
- `globalNpm:true` 同时维护全局 npm 副本，因为 DSH 的安装预检也会扫描全局副本。
- 更新前备份控制文件，安装后核对实际版本；失败恢复到更新前状态。

## 6. 自检与故障排查

```powershell
pwsh -File .\verify-launcher.ps1 -Channel newest
pwsh -File ..\scripts\verify-all.ps1
```

- `verify-launcher` 检查安装版本、发布目标、Node 引擎、闸门干跑、UI 锚点与启动器脚本。
- `verify-all` 检查启动器、闸门干跑、仓库清洁度与待决策。
- `update.log` 中应关注 `release selection:`、`node engine check:`、`plugin update preplan:`、`compat gate:`、`ui patch`、`global plugin update:`、`plugin update profile:`。
- `update-blocked.json` 存在时优先评估被拦插件；确认官方兼容发布后再复跑闸门。
- PowerShell 脚本用 `pwsh`；读 JSON 明确使用 UTF-8。

## 7. 升级后记录

1. 确认 `plugin_manager` 中所有非官方插件均无 `pending`/拒载。
2. 运行 `verify-all.ps1`。
3. 在仓库根运行 `pwsh -File scripts\snapshot.ps1 -Label "<版本与验证说明>"`。
4. 运行 `pwsh -File scripts\export-machine-state.ps1`。
5. 提交本仓库 diff；独立插件仓库的变更不在本仓库提交。
