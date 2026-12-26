# DSH 适配层架构（launcher + auto-update + compaction）

> 本文件是整套系统的唯一全景说明。组件各自的细节看各自仓库：
> 启动器 `MAINTAINER-GUIDE.md`，压缩插件 `README.md`。

## 1. 全景图

```text
桌面 DSH Web.lnk
  → start-web.vbs → launcher.cjs → dsh web --port 3081 → Edge --app（无地址栏）
  → 关窗时：停服 + 触发一次更新检查

任务计划 DSH Harness Auto Update（登录+1min / 每天 10:00）
  → update-dsh.vbs（-Channel newest）
  → update-dsh.ps1
      1) resolve-dsh-release.mjs：每次读 npm 当前全部 dist-tags，按 semver
         取最高（含 alpha/beta/RC，不把 npm latest/next 当最高），并动态
         核对目标 engines.node；回退规则与 15 项测试见 launcher 指南
      2) DSH 运行中 → defer（exit 2）
      3) compat-gate.ps1 兼容性闸门
           check-engines.mjs 按 Loader 规则评估全部非官方插件
           compat-policy.json：block / allow-disable / ignore
           block 不满足 → exit 4 + update-blocked.json（决策队列）
      4) npm install -g @deepseek-ai/dsh@<解析出的确切版本>（防移动窗口竞态）
      5) patch-dsh-ui.ps1（窄屏侧边栏锚点补丁）
      6) node build-preset-patch.mjs（重建压缩 preset 补丁，版本戳）
      ※「已是最新」时也会做 6) 的过期自愈

每日 10:05「插件兼容检查」（DSH schedule，报告发回指定会话）
  读 update.log / update-blocked.json / state.json
  用 resolve-dsh-release.mjs --channel newest 动态得出当前全通道最高版本
  （与更新器日志的 available、npm dist-tags 交叉核对，不写死任何版本号）
  D 被拦决策（优先）→ A 已升级 → B 待升级预测 → C 无变化
  读升级指引 + 扫插件源码 → 修复清单 → 用户批准 → Agent 修复
  → compat-gate -ReportOnly 复核 → 闸门自愈删决策文件 → 下次触发更新
```

## 2. 组件与部署

**统一物理位置：`%DSH_WORKSPACE%\dsh\`**。2026-12-16 起核心是
**dsh-suite monorepo**：`launcher/` 与 `dsh-compaction-custom/` 是该仓库的子目录
（git subtree 并入，原提交历史保留）。旧访问路径用**目录 junction** 指回新位置，
因此计划任务、桌面快捷方式、profile `link:`、日志路径全部无需改动。

| 组件 | 物理位置（仓库） | 稳定访问路径 | 远端 |
|---|---|---|---|
| **dsh-suite（monorepo 根）** | `%DSH_WORKSPACE%\dsh\dsh-suite` | `%DSH_WORKSPACE%\其他\dsh-suite`（junction） | GitHub（private） |
| launcher | `%DSH_WORKSPACE%\dsh\dsh-suite\launcher` | `%LOCALAPPDATA%\DSH Win Quick Launcher`、`%DSH_WORKSPACE%\dsh\launcher`（junction） | 同 dsh-suite |
| compaction | `%DSH_WORKSPACE%\dsh\dsh-suite\dsh-compaction-custom` | `%DSH_FINANCE%\dsh-compaction-custom`、`%DSH_WORKSPACE%\dsh\dsh-compaction-custom`（junction） | 同 dsh-suite |
| peak-valley（相关） | `%DSH_WORKSPACE%\dsh\dsh-peak-valley` | `%DSH_WORKSPACE%\其他\dsh-peak-valley`（junction） | GitHub |
| reportkit（相关） | `%DSH_WORKSPACE%\dsh\reportkit` | `%DSH_WORKSPACE%\其他\reportkit`（junction） | 无 |

选 `%DSH_WORKSPACE%\dsh` 而不是别处：reportkit 的 verify/sync 脚本按
“上两级目录 = 工作区”找 `.venv` 与 `_preview`（`%DSH_WORKSPACE%`），这个
深度正好保持不变，脚本零改动（已实测 17/17 通过）。

**launcher 迁移已完成**（2026-12-14）：运行中的 launcher.cjs 曾把安装目录钉为
CWD，关窗触发的自动迁移（`scripts/relocate-launcher.ps1` + 更新器
`relocate.pending` 标志）完成了文件搬运，旧目录残留一个日志文件；随后手动
合并日志、删除旧目录、建立 junction、清除标志。

**2026-12-16 monorepo 迁移**：`git subtree add --prefix=launcher <旧仓库> master`、
`git subtree add --prefix=dsh-compaction-custom <旧仓库> master` 把两个组件并入
`dsh-suite`（旧提交作为 merge 第二父保留，`git log --graph` 可见）。
`%LOCALAPPDATA%\DSH Win Quick Launcher` 改指 `dsh-suite\launcher`；
`%DSH_FINANCE%\dsh-compaction-custom` 改指 `dsh-suite\dsh-compaction-custom`；
旧的 `%DSH_WORKSPACE%\dsh\launcher` 与 `...\dsh-compaction-custom` 也留 junction。
旧的 `launcher` / `compaction` 独立工作副本已删除（历史已在 monorepo 中）。
现在同根下：`dsh-suite`（含 launcher + compaction）、`dsh-peak-valley`、`reportkit`。
旧的 `%DSH_WORKSPACE%\dsh\launcher` 在窗口关闭前曾被运行中的 launcher.cjs 占着（CWD 锁）；2026-12-16 收尾完成后该路径已是指向本仓库 `launcher/` 的 junction（一次性清理代码随后移除）。

**快捷方式约定**：桌面快捷方式必须以 `wscript.exe` 为目标、`start-web.vbs`
为参数（直接以 .vbs 为目标会触发安全提示），图标用 `assets\dsh-whale.ico`。
现有入口：桌面 `DSH Web.lnk`（指向 `dsh-suite\launcher\start-web.vbs`）与
launcher 目录内的 `start-web - 快捷方式.lnk`。

## 3. 耦合点（改路径前必读）

- `update-dsh.ps1` 的 `-CompactionDir` 默认值 → compaction 目录
- `build-preset-patch.mjs` 默认 DSH_ROOT（可 argv 覆写）→ 全局 npm 安装
- `check-patch.mjs` 的 YAML import、`check-engines.mjs` 的 semver import → DSH 安装内 node_modules
- `compat-gate.ps1` 的 `-ProfileDir` 默认值 → `~/.dsh/profiles/web`
- profile `package.json` 的 `link:` 规格 → 各组件目录
- 计划任务 → `update-dsh.vbs`（`-Channel newest`，写在 vbs 里；可手动改为 latest/next/alpha 固定通道）
- 每日 schedule（id 见 suite.json）→ 决策文件 / state.json
- 版本目标 → `launcher\resolve-dsh-release.mjs`（唯一版本发现入口）→ npm dist-tags / versions

以上全部登记在 `suite.json`；`scripts/status.ps1` 一屏总览。

## 4. 升级 runbook：什么自动、什么要批准

**自动**（更新器 + 闸门 + 每日任务）：
版本比较、运行中保护、版本声明拦截、UI 锚点重打、compaction 补丁重建、
过期自愈、决策排队、每日评估报告。

**必须用户批准**：
放宽/修改 engines.dsh、改插件代码、改生成器逻辑、改闸门策略、
插件安装/卸载/启停、`-SkipGate` 旁路、DSH 本体手动升级。

**锚点/结构失配时**（fail-closed）：
UI 补丁 exit 2、生成器抛错、闸门评估器 exit 2 → 更新延后或补丁缺失，
日志 WARN + 自检 FAIL + 每日报告三处都会暴露；按启动器指南 §6.3/§6.4 适配。

## 5. Git 方案：monorepo 核心 + 外部 related 仓库

**2026-12-16 迁移**：`dsh-suite` 成为核心 monorepo，`launcher/` 与
`dsh-compaction-custom/` 用 `git subtree add --prefix=... <旧仓库> master` 并入
（原提交历史作为 merge 第二父保留，`git log --graph` 可见）。

**为什么改主意**：原先把"各组件独立仓库"当作优点，但实际使用里这几块几乎总是一起改：
- 一次升级要同时改闸门/更新器（launcher）、compaction 生成物、CORE-BIBLE 与快照，
  分仓库时一个主题要拆 2–4 个 commit；
- 每次 DSH 升级后 updater 重新生成 compaction 的 `cordis.patch.yml`，独立仓库下会
  留一个未提交文件让 `verify-all` 报 WARN，得再跑去 compaction 仓库单独提交；
- 所谓"跨仓库组合回滚"要靠 snapshot 记 4 个 HEAD 再逐个 checkout；monorepo 下
  只需 `git checkout <commit>`；
- 规模小（合计 14 个原提交 / 0.2MB 左右）、单机单人单部署目标——独立历史的收益
  抵不上这些摩擦。

**边界**：`peak-valley`（有公开 GitHub 仓库）与 `reportkit`（独立 Python 产品）
**不在 monorepo 里**。`suite.json` 的 `related` 组件照旧登记，每日兼容检查照旧覆盖。

**部署路径不变**：`%LOCALAPPDATA%\DSH Win Quick Launcher` 与
`%DSH_FINANCE%\dsh-compaction-custom` 都是指向仓库子目录的 junction
（`dsh-suite\launcher`、`dsh-suite\dsh-compaction-custom`）；旧的
`%DSH_WORKSPACE%\dsh\launcher`、`...\dsh-compaction-custom` 也留了 junction。
备份以 `dsh-suite` 仓库为准，不要单独备份旧路径（会重复或断链）。

**保留的工具**：`suite.json`（组件/路径/耦合点）、`machine-state/`（gitignored 本地
导出）、`scripts/`（status / verify-all / snapshot / export-machine-state）、
`snapshots/`（记 DSH 版本 + `monorepoHead` + related 仓库 HEAD + 策略/任务哈希）。

**不采用 submodule**：纯本地、无远端可 pin，detached-HEAD 与双重提交摩擦换不来收益。

**历史查阅**：subtree 合并后旧提交可从合并提交第二父到达（`git log --graph`），
但按新路径做 path-limited `git log` 只会显示合并提交（git 的 history
simplification 不跨这种布局做 rename 追踪）；要看细节用 `git log --graph` 或
`git show <旧 sha>`（旧 sha 仍可达）。

## 6. 日常命令

```powershell
cd %DSH_WORKSPACE%\其他\dsh-suite
powershell -ExecutionPolicy Bypass -File scripts\status.ps1        # 一屏总览
powershell -ExecutionPolicy Bypass -File scripts\verify-all.ps1    # 跨组件验证
powershell -ExecutionPolicy Bypass -File scripts\snapshot.ps1 -Label "升级后验证通过"
powershell -ExecutionPolicy Bypass -File scripts\export-machine-state.ps1
```

升级验证通过后：先 snapshot，再 export-machine-state，然后在本仓库提交，
得到一条“这套组合在 DSH x.y.z 上工作正常”的完整记录。

## 7. 注意

- `machine-state/` 含个人模型配置（baseURL、apiKeyEnv 变量名，**不含密钥**）、
  Windows SID、本机路径 —— **已从仓库移除并 gitignore**；`export-machine-state.ps1`
  照常本地导出，但不要再 `git add` 它。
- 公开仓库已脱敏：`suite.json` 中的 `%USERPROFILE%` 由 `scripts\suite-common.ps1`
  的 `Get-Suite` 在读入时展开；会话 id 用 `<...-session>` 占位；`snapshot.ps1`
  不再记录组件绝对路径（避免带回用户名）。
- 凭据（`.credentials.yaml`）、日志、决策文件、机器状态一律不入库。
- 每日 prompt 的**活体**在 DSH schedule 存储里，`docs/daily-task-prompt.md`
  只是参考副本；改 prompt 用 schedule_edit，改完重新 export。
- 当前版本发现是动态的：`newest` 取**当前所有 dist-tags** 中的最高 semver。
  2026-12-26 的观测是 `alpha=0.4.0-alpha.1`、`next=0.3.0-rc.5`、
  `latest=0.3.0-rc.4`，所以 newest 目标是 `0.4.0-alpha.1`；下次 npm
  标签/版本变化后无需改脚本或提示词里的版本号。
