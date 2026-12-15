# DSH 适配层架构（launcher + auto-update + compaction）

> 本文件是整套系统的唯一全景说明。组件各自的细节看各自仓库：
> 启动器 `MAINTAINER-GUIDE.md`，压缩插件 `README.md`。

## 1. 全景图

```text
桌面 DSH Web.lnk
  → start-web.vbs → launcher.cjs → dsh web --port 3081 → Edge --app（无地址栏）
  → 关窗时：停服 + 触发一次更新检查

任务计划 DSH Harness Auto Update（登录+1min / 每天 10:00）
  → update-dsh.vbs（-Channel next）
  → update-dsh.ps1
      1) npm view 比较版本（Compare-SemVer，预发布感知）
      2) DSH 运行中 → defer（exit 2）
      3) compat-gate.ps1 兼容性闸门
           check-engines.mjs 按 Loader 规则评估全部非官方插件
           compat-policy.json：block / allow-disable / ignore
           block 不满足 → exit 4 + update-blocked.json（决策队列）
      4) npm install -g @deepseek-ai/dsh@next
      5) patch-dsh-ui.ps1（窄屏侧边栏锚点补丁）
      6) node build-preset-patch.mjs（重建压缩 preset 补丁，版本戳）
      ※「已是最新」时也会做 6) 的过期自愈

每日 10:05「插件兼容检查」（DSH schedule，报告发回指定会话）
  读 update.log / update-blocked.json / state.json
  D 被拦决策（优先）→ A 已升级 → B 待升级预测 → C 无变化
  读升级指引 + 扫插件源码 → 修复清单 → 用户批准 → Agent 修复
  → compat-gate -ReportOnly 复核 → 闸门自愈删决策文件 → 下次触发更新
```

## 2. 组件与部署

**统一物理位置：`%DSH_WORKSPACE%\dsh\`**（2026-12-14 合并）。各仓库独立历史
不变；旧访问路径用**目录 junction** 指回新位置，因此计划任务、桌面快捷方式、
profile `link:`、日志路径全部无需改动。

| 组件 | 物理位置（仓库） | 稳定访问路径 | 远端 |
|---|---|---|---|
| launcher | `%DSH_WORKSPACE%\dsh\launcher` | `%LOCALAPPDATA%\DSH Win Quick Launcher`（junction） | 无 |
| compaction | `%DSH_WORKSPACE%\dsh\dsh-compaction-custom` | `%DSH_FINANCE%\dsh-compaction-custom`（junction） | 无 |
| peak-valley（相关） | `%DSH_WORKSPACE%\dsh\dsh-peak-valley` | `%DSH_WORKSPACE%\其他\dsh-peak-valley`（junction） | GitHub |
| reportkit（相关） | `%DSH_WORKSPACE%\dsh\reportkit` | `%DSH_WORKSPACE%\其他\reportkit`（junction） | 无 |
| **dsh-suite（本仓库）** | `%DSH_WORKSPACE%\dsh\dsh-suite` | `%DSH_WORKSPACE%\其他\dsh-suite`（junction） | 无 |

选 `%DSH_WORKSPACE%\dsh` 而不是别处：reportkit 的 verify/sync 脚本按
“上两级目录 = 工作区”找 `.venv` 与 `_preview`（`%DSH_WORKSPACE%`），这个
深度正好保持不变，脚本零改动（已实测 17/17 通过）。

**launcher 迁移已完成**（2026-12-14）：运行中的 launcher.cjs 曾把安装目录钉为
CWD，关窗触发的自动迁移（`scripts/relocate-launcher.ps1` + 更新器
`relocate.pending` 标志）完成了文件搬运，旧目录残留一个日志文件；随后手动
合并日志、删除旧目录、建立 junction、清除标志。现在五个仓库物理上全部在
`%DSH_WORKSPACE%\dsh\` 下，旧路径均为 junction。

**快捷方式约定**：桌面快捷方式必须以 `wscript.exe` 为目标、`start-web.vbs`
为参数（直接以 .vbs 为目标会触发安全提示），图标用 `assets\dsh-whale.ico`。
现有入口：`DSH Web.lnk`（新建）、`Deepseek.lnk`（已修正），均已按此约定设置。

## 3. 耦合点（改路径前必读）

- `update-dsh.ps1` 的 `-CompactionDir` 默认值 → compaction 目录
- `build-preset-patch.mjs` 默认 DSH_ROOT（可 argv 覆写）→ 全局 npm 安装
- `check-patch.mjs` 的 YAML import、`check-engines.mjs` 的 semver import → DSH 安装内 node_modules
- `compat-gate.ps1` 的 `-ProfileDir` 默认值 → `~/.dsh/profiles/web`
- profile `package.json` 的 `link:` 规格 → 各组件目录
- 计划任务 → `update-dsh.vbs`（通道写在 vbs 里）
- 每日 schedule（id 见 suite.json）→ 决策文件 / state.json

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

## 5. Git 方案：为什么是 umbrella 而不是 monorepo

**约束**：launcher 必须住在 `%LOCALAPPDATA%`（任务/快捷方式硬路径）；
compaction 必须住在 `link:` 指向的目录。两者部署路径都被外部钉死。

**采用**：各组件保留独立仓库（独立历史、独立回滚、各自贴近部署点），
本 umbrella 仓库提供：
- `suite.json`：组件/路径/耦合点的单一事实来源
- `machine-state/`：导出**没有任何组件仓库拥有**的机器状态
  （计划任务 XML、profile 清单、每日任务 prompt 参考副本）。**仅本地：已 gitignore**
  （含 Windows SID、个人模型配置、本机路径），不入公开仓库
- `scripts/`：status 总览 / verify-all 跨组件验证 / snapshot 组合快照 /
  export-machine-state 状态导出
- `snapshots/`：**已知良好组合**（DSH 版本 × 各仓库 HEAD × 策略/任务哈希）。
  跨仓库回滚 = 按快照把各仓库 checkout 到记录的 HEAD，再恢复机器状态。

**不采用 monorepo 的原因**：合并后要么移动部署点（改任务/快捷方式/profile
link，牵一发动全身），要么用 junction 把安装目录指回仓库（备份/同步工具易
破坏 junction，Node realpath 与 git 行为叠加排障成本高）。两组件生命周期
也不同：launcher 跟 DSH 客户端 bundle 锚点走，compaction 跟 preset 结构走。

**不采用 submodule 的原因**：纯本地、无远端可 pin，submodule 只带来
detached-HEAD 与双重提交摩擦；snapshot 用更简单的方式达到同样的
“组合固定”效果。

**“放到同一位置”已用 junction  shim 实现**（2026-12-14）：物理文件全部在
`%DSH_WORKSPACE%\dsh\` 下，旧路径只是目录指针。这保留了独立历史与部署
稳定性，代价是 junction 对备份/同步工具透明性差——备份时以新根为准，
不要单独备份旧路径（会重复或断链）。

**若将来真要单一历史**：monorepo + junction 可行（仓库放
`%DSH_WORKSPACE%\dsh-suite`，junction 指回安装目录，profile link 改指仓库），
代价是上面那些 fragile 点；届时用 `git subtree` 保留两段历史再合并。
现在物理已同根，若哪天想合并历史，只需把各仓库 `git subtree add` 进一个
新 monorepo，junction 层可以原样保留。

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
