# DSH 适配层架构（launcher + auto-update）

## 1. 组件

```text
dsh-suite/
├─ launcher/       桌面启动、自动更新、闸门、UI 补丁、插件更新、自检
├─ scripts/        状态、快照、机器状态导出、整体验证
├─ docs/           架构与每日任务参考
└─ suite.json      组件与路径登记
```

`launcher/` 是本仓库唯一运行组件。其他插件是独立仓库并安装到 DSH profile；本仓库只按 profile 的实际依赖动态检查，不把它们当作自身组件。

## 2. 运行路径

- 物理仓库：`%DSH_WORKSPACE%\dsh\dsh-suite`
- Launcher 部署入口：`%LOCALAPPDATA%\DSH Win Quick Launcher`（指向 `dsh-suite\launcher` 的 junction）
- DSH 全局安装：`%USERPROFILE%\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh`
- Profile：`%USERPROFILE%\.dsh\profiles\{web,headless,desktop}`

快捷方式以 `wscript.exe` 为目标、`start-web.vbs` 为参数，图标为 `launcher\assets\dsh-whale.ico`。

## 3. 自动更新流程

```text
update-dsh.vbs（-Channel newest）
  → update-dsh.ps1
      ├─ resolve-dsh-release.mjs --channel newest
      ├─ 读取目标 engines.node
      ├─ 运行中保护（DSH 服务占用则延后）
      ├─ plan-plugin-updates.mjs + compat-gate.ps1
      ├─ npm install -g @deepseek-ai/dsh@<version>
      ├─ patch-dsh-ui.ps1
      ├─ update-global-plugins.ps1
      └─ update-plugins.ps1（各已初始化 profile，web 最后）
```

- `update-dsh.vbs` 使用 PowerShell 7；所有脚本以 `pwsh` 运行。
- 闸门默认 `block`，唯一决策文件是 `launcher/update-blocked.json`；真实通过时自动删除。
- 非官方插件只接受作者官方发布；`link:`/`file:` 本地源码插件只报告，不自动更新。
- `plugin-update-policy.json` 的 `globalNpm:true` 将全局 npm 副本纳入同一官方来源与兼容性判断。
- 更新器不改 profile 的启用/禁用选择；保留状态由 profile 与 `plugin_manager` 决定。

## 4. 插件策略边界

- `compat-policy.json` 的 `default:block` 适用于所有未显式列出的非官方插件。
- 第三方插件的兼容性以作者发布清单为准，不在本仓库实现它们。
- `dsh.profile.bundles` 决定是否启用；被禁用插件即使有更新也不会被更新器安装。

## 5. 数据与状态

- 更新日志：`%LOCALAPPDATA%\DSH Win Quick Launcher\update.log`
- 机器状态与决策状态：仓库不保存凭据；本机状态由脚本导出或写入外部 state 文件。
- `plugin_manager` 的 `list_plugins` 是运行时激活状态的权威来源；`list_bundles` 是 bundle 层权威来源。

## 6. Git 与部署约定

- 仓库只跟踪本仓库内容；独立插件各自的官方信息由 profile 和插件更新策略动态发现。
- 旧访问路径通过 junction 兼容，真实文件只在 D 盘物理路径修改。
- 更新与自检日志、计划任务导出等生成物不进入公开仓库。
