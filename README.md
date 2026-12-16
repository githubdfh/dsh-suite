# dsh-suite

> **接手先读 [`CORE-BIBLE.md`](CORE-BIBLE.md)**（核心圣经：当前事实、铁律、流水线、决策循环、命令、坑）。
> 架构细节见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)。

DSH 本机适配层的 **monorepo**：启动器 + 自动更新 + 压缩后端 + 跨组件工具。

- `launcher/` —— 桌面启动器（`wscript → launcher.cjs → dsh web :3081 → Edge app 窗口`）
  与自动更新管线（版本检查 → 兼容性闸门 → npm install → UI 锚点补丁 →
  compaction preset 重建 → registry 插件更新），以及自检 `verify-launcher.ps1`。
- `dsh-compaction-custom/` —— 自制压缩后端（只覆写 `summarize()`）与 preset 补丁生成器。

两者于 2026-12-16 用 `git subtree` 并入本仓库（原有提交历史保留）。
`peak-valley` 与 `reportkit` 是独立的相关仓库（前者有公开 GitHub 仓库），
不在本 monorepo 内；`suite.json` 照旧登记它们，每日兼容检查照旧覆盖。

部署路径没有变：`%LOCALAPPDATA%\DSH Win Quick Launcher`、
`%DSH_FINANCE%\dsh-compaction-custom` 等旧路径都是指向仓库子目录的
junction（见 `docs/ARCHITECTURE.md` 第 2、5 节）。

本仓库还管四件事：

1. **登记**：`suite.json` —— 组件、路径、仓库、耦合点的单一事实来源。
2. **机器状态**：`machine-state/` —— 计划任务 XML、profile 清单、每日任务
   prompt 参考副本。**含本机个人信息，已 gitignore，仅本地导出，不入库。**
3. **脚本**：`scripts/`
   - `status.ps1`：一屏总览（版本/通道/repo HEAD/闸门/补丁新鲜度/任务）
   - `verify-all.ps1`：跨组件验证（启动器自检 + 补丁结构 + 闸门干跑 + 仓库清洁度）
   - `snapshot.ps1`：记录“已知良好组合”（DSH 版本 × repo HEADs × 哈希）
   - `export-machine-state.ps1`：刷新机器状态导出
4. **快照**：`snapshots/` —— 跨仓库回滚的依据。

## 快速开始

```powershell
pwsh -ExecutionPolicy Bypass -File scripts\status.ps1
pwsh -ExecutionPolicy Bypass -File scripts\verify-all.ps1
```

## 升级后的记录动作

```powershell
pwsh -ExecutionPolicy Bypass -File scripts\snapshot.ps1 -Label "0.3.x 验证通过"
pwsh -ExecutionPolicy Bypass -File scripts\export-machine-state.ps1
git add -A; git commit -m "snapshot: DSH <版本> 已知良好组合"
```

已发布到 GitHub：`githubdfh/dsh-suite`（private）。**脱敏约定**（若将来再次公开）：
`suite.json` 的用户目录写成 `%USERPROFILE%` 占位（`scripts\suite-common.ps1` 在读取时展开），
会话 id 隐去，SID/profile 清单等机器状态只在本地。改脚本后跑
`scripts\verify-all.ps1` 验证占位展开正常。
