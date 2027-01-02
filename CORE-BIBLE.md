# CORE BIBLE — dsh-suite（DSH 本机适配层）

> **读我第一。** 任何接手 dsh-suite / 启动器 / 自动更新 / compaction 的 Agent 或人，先读这一页；
> 细节按需读 `docs/ARCHITECTURE.md` 与各组件自己的文档（见第 10 节）。
> 最后校准：2027-01-02 · installed DSH `0.4.1-alpha.2` · 更新选择器 `newest`（当前目标同为 `0.4.1-alpha.2`）。

## 1. 这是什么

DSH 的本机适配层，一条「自动更新 + 兼容性保障」流水线，由三部分与一个每日任务组成：

- **launcher**：`wscript → launcher.cjs → dsh web :3081 → Edge 无地址栏窗口`；关窗停服并触发一次更新检查。
- **update 管线**：`newest` 动态选版本（全 dist-tags 最高 semver）→ 兼容性闸门 → npm install 确切版本 → UI 锚点补丁 → compaction preset 补丁重建 → 插件更新：先更新 policy 中 `globalNpm:true` 的全局 npm 副本，再逐个更新所有 profile 的已启用非官方插件（web 最后；GitHub release+镜像：dsh-live-compact）。
- **compaction（源码保留，当前 profile 未安装）**：分层检查点压缩后端（继承 `BasicCompactionEngine`，只覆写 `summarize()`）：模型按价值分级写交接，
  引擎再逐字附加「用户消息原文」与「已加载技能原文」两类台账；preset 值 `thresholdRatio 0.5` / `retainRatio 0.12`。
  2026-12-26 起实际 Web profile 改为安装第三方 `dsh-live-compact`（当时 1.3.1）；本仓库的生成补丁仍按程序维护，不能据此误认为它已加载。
- **每日 10:05「插件兼容检查」**：决策循环的评估 + 用户批准环节（DSH schedule，报告发回固定会话）。

本仓库 `dsh-suite` 是**核心 monorepo**：`launcher/` 与 `dsh-compaction-custom/`
于 2026-12-16 以 git subtree 并入（原历史作为 merge 第二父保留）；
另管登记（`suite.json`）、机器状态导出（`machine-state/`）、跨组件脚本（`scripts/`）、
已知良好组合快照（`snapshots/`）。`peak-valley`、`reportkit` 仍是外部 related 仓库。

## 2. 位置（2026-12-16：monorepo 核心 + junction 部署路径）

统一物理根：**`%DSH_WORKSPACE%\dsh\`**；核心 monorepo 是 `dsh-suite/`。

| 组件 | 物理位置 | 旧访问路径（junction，继续有效） | git |
|---|---|---|---|
| dsh-suite（monorepo 根） | `%DSH_WORKSPACE%\dsh\dsh-suite` | `%DSH_WORKSPACE%\其他\dsh-suite` | 本地 + GitHub（private） |
| launcher | `%DSH_WORKSPACE%\dsh\dsh-suite\launcher` | `%LOCALAPPDATA%\DSH Win Quick Launcher`、`%DSH_WORKSPACE%\dsh\launcher` | 同 dsh-suite（subtree 保留历史） |
| compaction | `%DSH_WORKSPACE%\dsh\dsh-suite\dsh-compaction-custom` | `%DSH_FINANCE%\dsh-compaction-custom`、`%DSH_WORKSPACE%\dsh\dsh-compaction-custom` | 同 dsh-suite（subtree 保留历史） |
| peak-valley | `%DSH_WORKSPACE%\dsh\dsh-peak-valley` | `%DSH_WORKSPACE%\其他\dsh-peak-valley` | 本地 + GitHub |
| reportkit | `%DSH_WORKSPACE%\dsh\reportkit` | `%DSH_WORKSPACE%\其他\reportkit` | 本地 |

**为什么是 `work\dsh`**：reportkit 的脚本按「上两级 = 工作区」找 `.venv`（`%DSH_WORKSPACE%\.venv`）与 `_preview`，这个深度必须保住。
**为何全部靠 junction**：计划任务、桌面快捷方式、profile `link:`、日志路径都钉着旧路径；junction 让它们零改动。

**铁律**：物理文件只在 D 盘根下改；旧路径是指针，**别删除/替换 junction**。备份以新根为准（junction 对备份/同步工具不透明）。

**快捷方式约定**：目标必须是 `C:\Windows\System32\wscript.exe`，参数是带引号的 `start-web.vbs` 全路径，工作目录 = launcher 目录，图标 = `assets\dsh-whale.ico`。**直接以 .vbs 为目标会弹安全提示**（桌面 `DSH Web.lnk`、`Deepseek.lnk` 已按此设置）。

## 3. 今天的事实（基线，必须与新报告对比）

- DSH 安装：`0.4.1-alpha.2`（2027-01-01 23:43:10 由 `0.4.0-rc.1` 自动更新）；dist-tags：`latest=0.4.0-rc.2`、`next=0.4.0-rc.2`、`alpha=0.4.1-alpha.2`、`stage=0.0.0-stage.1`；`newest` 动态解析为 `0.4.1-alpha.2`（matchedTags=`alpha`）。
- **选择器 `newest`**：写在 `launcher\update-dsh.vbs` 的 `-Channel newest`；`launcher\resolve-dsh-release.mjs` 每次从 npm 当前全部 dist-tags 取最高 semver（不把 `latest`/`next` 标签当最高），并动态核对目标 `engines.node`。`-Channel latest|next|alpha` 仍可手动固定通道。
- Windows 计划任务 **`DSH Harness Auto Update`**：登录后 1 分钟 + 每天 10:00 → `update-dsh.vbs` → `update-dsh.ps1`。
- DSH schedule **`插件兼容检查`**：id `schedule-bbcfce55-87bf-455c-a16d-d15cf1e6bf11`，每天 10:05 Asia/Shanghai，
  投递到本会话 `<this-session>`；prompt 的**活体**在 DSH schedule 存储，
  `docs/daily-task-prompt.md` 只是参考副本（改 prompt 用 `schedule_edit`，改完重新 export）。
- 状态文件：`%DSH_WORKSPACE%\其他\.plugin-compat-check\state.json`（lastInstalledVersion / lastReportedVersion / lastCheckAt / channel / updaterLastRun）。
- 闸门策略 `compat-policy.json`：已装的两个 `@local` 自制插件、`dsh-live-compact`、`dsh-cost-meter`、`dshmarket` 均为 `block`。`@local/dsh-compaction-custom` 已不在 profile，其旧策略项已移除。
- 最新已知良好快照：`snapshots/20261228-215831-0.4.0-rc.1.json`（历史：DSH 0.4.0-rc.1 + peak-valley 1.2.7 + reportkit 0.8.4 + dsh-live-compact 1.3.3 + dsh-cost-meter 1.9.133 + dshmarket 1.89.1）。2027-01-01 的 alpha.2 组合尚待重启后完成运行时验证，暂不登记为新快照。
- 第三方插件现状（2027-01-02 磁盘状态）：dsh-cost-meter **1.9.156**（registry；`engines.dsh:"*"`；启用即自动发现）；dsh-live-compact **1.4.4**（作者官方 npm 全局包 + web/headless 官方镜像 tarball 三处一致；更新器现已通过 `globalNpm:true` 纳入全局副本，并按 desktop/headless/web 顺序覆盖所有 profile；当前运行进程待重启确认 active）；dshmarket **1.89.4**（已启用、active；策略 `block`；只改依赖版本，不改启用状态）。
- 插件版本：peak-valley **1.2.7**（`std:timer` 修复）、reportkit **0.10.0**（外部更新，契约测试 19/19）、compaction 源码 **1.1.2**（当前 profile 未安装；生成器已改为动态发现 preset，适配 alpha.2 移除 `preset-cordis`）。

## 4. 更新流水线（`launcher\update-dsh.ps1`）

```
resolve-dsh-release.mjs --channel <channel>
  ├─ newest 取当前全部 dist-tags 最高 semver（含预发布；fixed 通道按 tag），并读目标 engines.node
  ├─ Node 不满足目标 engines.node → exit 1，不安装
  ├─ 已是最新 → compaction 版本戳过期自愈；若无 DSH 运行 → update-plugins.ps1（自动发现已启用插件）；exit 0
  ├─ -CheckOnly → 报可用版本 + 闸门干跑 + 插件更新计划（ReportOnly）；exit 3 / 0
  ├─ DSH 在运行（node 进程命令行匹配 dsh\lib\bin.js）→ 有 DSH 更新时 exit 2；只差插件更新时 log 后 exit 0
  ├─ plan-plugin-updates.mjs <profile> <latest> <policy> → compat-gate.ps1 -TargetVersion <latest> -PluginPlanFile <plan>
  │    exit 4 = 拦下；exit 2/1 = 闸门自身出错 → 更新延后；同目标 available 计划可将 block 插件转为 AUTO-READY
  └─ npm install -g @deepseek-ai/dsh@<解析出的确切版本>
       → patch-dsh-ui.ps1（UI 锚点补丁；失败 WARN）
       → build-preset-patch.mjs（compaction preset 重建，强制；失败 WARN）
       → update-plugins.ps1（dsh plugin add：发现已启用插件，选最高兼容稳定版；失败回滚；保持启用状态）
```

- **退出码**：0 = 已最新/成功；1 = 错误/闸门出错延后；2 = DSH 运行中延后；3 = CheckOnly 有更新；4 = **兼容性闸门拦下**（`update-blocked.json` 已排队）。
- **动态版本选择** `resolve-dsh-release.mjs`：`newest` 每次读 npm 当前全部 `dist-tags`，按 DSH 安装内 semver 取最高（alpha/beta/RC 均参与，未来 tag 名也自动纳入）；不是 npm `latest`，也不是 `next`。无有效 tag 才回退 `versions` 最高。固定 `latest|next|alpha` 仍可用。解析后还读目标 `engines.node`，当前 Node 不满足则 exit 1 延后。`npm install` 用解析出的确切版本，避免移动选择器在闸门后变化；`node resolve-dsh-release.test.mjs` 15 项回归。
- **闸门** `compat-gate.ps1`：调 `check-engines.mjs <target> <profileDir> <dshRoot>` 得到每个非官方插件对目标版本的满足性；
  按 `compat-policy.json` 处置：`block` → 挡；`allow-disable` → 放行但该插件会被 DSH 拒载（报告 degraded）；`ignore` → 不判。
  `update-dsh.ps1` 传入同目标的 `-PluginPlanFile` 时，`block` 插件若有 `available` 兼容新版，则记 `AUTO-READY` 并放行，由后置插件步骤更新；计划缺失/损坏/目标不符/非 available 永不救援。闸门本身仍不联网。
  挡下时写 `update-blocked.json`（`target`/`blockedAt`/`plugins[]`/`degraded[]`/`profile`）；**放行时自动删除过期决策文件（自愈）**；
  `-ReportOnly` 只报告不写不删。评估器异常 → exit 2 → 更新延后（fail-closed）。
- **`-SkipGate`**：手动旁路闸门，记 WARN。**只在用户明确同意时用**。
- **UI 补丁** `patch-dsh-ui.ps1`：只改 `dsh-client-ui-layout/lib/client.js` 的初始值
  `…narrowExpanded:false,rightbar:widths.rightbar` → `true`（**锚点字符串在 patch-dsh-ui.ps1 与 verify-launcher.ps1 各有一份，必须同步改**）。
- **compaction 补丁**：`build-preset-patch.mjs` 头部写 `# Source DSH version: <ver>`；生成物逐字复制 5 个 preset 的插件列表，只换压缩行；
  自动发现 preset（已知 5 个必须存在）。`已是最新` 时若戳 ≠ 安装版本也会重建；`-CheckOnly` 下只报不写。
- **profile 插件更新** `update-plugins.ps1`：`plan-plugin-updates.mjs` 自动发现 profile 中全部非官方依赖；只有 `dsh.profile.bundles` 里的已启用插件参与更新。已启用 registry 依赖无需 policy 默认按 npm 跟踪；`manual` 退出自动更新；未在 `dsh.profile.bundles` 中启用的依赖即使 policy 写 `auto` 也跳过；`link:`/`file:` 只报告 `local-source`；未配置可信来源的 URL/git 插件只报告 `source-policy-required`。每个来源从新到旧选择声明接受目标 DSH 的**最高稳定版**：registry 若 `@latest` 不兼容会回退检查更旧稳定版；`source:"github-release"`（dsh-live-compact）通过可信 GitHub releases 列表选稳定版，并逐个核对 policy 指定镜像 tarball 的 `.sha256` 和包内清单（校验失败即终止，不降级到更旧版本）。均用 loader 规则验证候选版本 → 兼容才装；registry 用 `<pkg>@<ver>`、镜像项用 tarball URL，经 `dsh plugin --profile web add <installSpec> --save-exact`；先备份 package.json/pnpm-lock.yaml/pnpm-workspace.yaml，失败还原并 `install --frozen-lockfile`；**不改 `dsh.profile.bundles`**。没有兼容新版就只记 WARN/error，不安装、不改第三方源码。**非自制插件只以作者官方发布为准**：npm 官方包或 policy 配置的作者官方 GitHub Release/镜像；禁止安装第三方 fork、修改已安装副本或本地放宽 engines/peer 绕过。作者未发布兼容版时保持阻断并等待。只在无 DSH 运行时执行（持有 update.lock）。
- 记录位置：`launcher\update.log`（经 junction 实为 `%DSH_WORKSPACE%\dsh\dsh-suite\launcher\update.log`）、`ui-patch.log`、`dsh-suite\relocation.log`。

## 5. 决策循环（闸门 → 每日检查 → 你批准 → 修复 → 放行）

1. 闸门拦下 → `launcher\update-blocked.json` 出现。**它存在即当天最高优先级**。
2. 每日 10:05 任务走 **D 分支**：读决策文件 → `npm pack` 目标版本到临时目录读 `docs/upgrade-guide`（lastInstalled → target 每个版本目录）→ 扫被拦插件源码 →
   区分「仅声明过时」（放宽 engines 即可，但必须先确认指引无 API 命中）还是「接口真变了」（要改代码）→ 出修复清单等用户批准。
3. 用户批准后修复（改源码 / 放宽 engines / 改 patch 脚本 / commit）。**不动未批准的条目**；改前说清影响文件。
4. 复核：`compat-gate.ps1 -TargetVersion <目标> -ReportOnly`，exit 0 即放行条件成立。
5. 下一次触发（DSH 关闭时 / 次日 10:00 / 关窗钩子）→ 闸门真实通过 → 自动删 `update-blocked.json` → 安装。**不要替用户关窗口**。
6. 安装成功后（A 分支）当天/次日日报复核：bundle 无 error、fiberPhase active、自检 28 项 PASS。
7. 验证通过后：`snapshot.ps1 -Label "…"` → `export-machine-state.ps1` → 本仓库 commit。**做完才算这次升级闭环。**

## 6. 铁律（不变量）

1. **判断自动化，决策留给用户**：放宽 `engines.dsh`、改插件代码、改生成器逻辑、改闸门策略、插件启停/安装、`-SkipGate`、DSH 手动升级 → 都必须用户批准。
   严禁自动豁免版本（version exemption 是风险承担，不是修复）。
2. 版本声明下界 = 运行版本原样（含预发布后缀）；`^0.x.y` 的 caret 锁 minor——0.4.0 一定被拒，这是设计上的决策点，不是 bug。
3. `engines.dsh` 存在时 DSH 只认它（peerDependencies 被忽略）；无 engines 时全部 `@deepseek-ai/dsh*` peer 都须满足；两者皆无 → 任何版本可加载。
4. UI 锚点字符串**双份**：`patch-dsh-ui.ps1` ↔ `verify-launcher.ps1`，漂移过一次；改一处必须改另一处并跑自检。
5. DSH 升级后 compaction 补丁必须重建（已自动）；生成器对上游 preset 结构变化 **fail-closed**（如压缩行自带 config 就抛错）——这是设计，不是要绕过的 bug。
6. 旧路径是 junction：不要删、不要重建为普通目录；物理文件只在新根下改。
7. 绝不手改 registry 安装的包（cost-meter 等）→ 用插件管理器/registry 升级。
8. 每日 prompt 的活体在 DSH schedule 存储；`docs/daily-task-prompt.md` 只是参考，改完 prompt 要 export。
9. 不要在 DSH 运行中 `npm install -g` 替换 DSH 包（更新器已强制延后）。
10. 报告用中文、给证据（指引条目 + 文件:行）；`verify-all.ps1` 必须 FAIL=0。
11. 敏感边界（2026-12-15 起公开仓库脱敏）：`machine-state/` 含 Windows SID、个人模型配置（baseURL、apiKeyEnv 变量名，不含密钥）、本机路径 —— **已 gitignore、仅本地导出，不要 `git add`**；`suite.json` 用 `%USERPROFILE%` 占位，由 `scripts\suite-common.ps1` 的 `Get-Suite` 读取时展开（改读 suite 的脚本用 `Get-Suite -Root $root`）；会话 id 用 `<…-session>` 占位；`snapshot.ps1` 不写组件绝对路径。`.credentials.yaml`、日志、决策文件、`launcher.config.json`、`relocate.pending`、`update.lock` 不入库。

## 7. 常用命令（`cd %DSH_WORKSPACE%\dsh\dsh-suite`）

```powershell
powershell -ExecutionPolicy Bypass -File scripts\status.ps1            # 一屏总览（版本/通道/各仓库 HEAD/闸门/补丁新鲜度/任务）
powershell -ExecutionPolicy Bypass -File scripts\verify-all.ps1        # 跨组件验证（自检含动态版本解析 + check-patch + 闸门干跑 + 仓库清洁）
powershell -ExecutionPolicy Bypass -File scripts\snapshot.ps1 -Label "…"  # 已知良好组合（DSH × 各仓库 HEAD × 策略/任务哈希）
powershell -ExecutionPolicy Bypass -File scripts\export-machine-state.ps1 # 刷新 machine-state + docs/daily-task-prompt.md
powershell -ExecutionPolicy Bypass -File scripts\relocate-launcher.ps1    # 一次性迁移（已完成；保留备查）

# 闸门单独用
powershell -ExecutionPolicy Bypass -File "%USERPROFILE%\AppData\Local\DSH Win Quick Launcher\compat-gate.ps1" -TargetVersion 0.4.0 -ReportOnly
# 更新器干跑
powershell -ExecutionPolicy Bypass -File "%USERPROFILE%\AppData\Local\DSH Win Quick Launcher\update-dsh.ps1" -CheckOnly -Channel newest
```

## 8. 每次 DSH 升级后（收尾清单）

- [ ] 更新日志 / 闸门 / 每日报告确认已装版本；`verify-launcher.ps1` PASS=32/WARN=0/FAIL=0（含动态版本解析、compaction freshness/coverage/structure、gate dry-run、UI 锚点；离线时 release selection 会 WARN）。
- [ ] 所有非官方 bundle 无 `error`、fiberPhase active（`plugin_manager list_bundles/list_plugins`）。
- [ ] `snapshot.ps1` 记录组合 → `export-machine-state.ps1` → 三个相关仓库 commit（peak-valley 还要 push）。
- [ ] 更新 `suite.json` 的 `dshRoot`/版本相关登记（如需要）、`state.json` 回写。

## 9. 坑与教训（本会话踩过的）

- **引擎是 PowerShell 7（pwsh）**：DSH 自己的工具是 pwsh 7；更新链路现在也统一走 pwsh 7——`update-dsh.vbs` 用 `%ProgramFiles%\PowerShell\7\pwsh.exe` 启动 `update-dsh.ps1`，子脚本用 `$PSHOME\pwsh.exe`（`update-dsh.ps1` 的 `$script:ChildShell`），`verify-launcher.ps1` 按自身引擎选子 shell。日志 `engine: PowerShell 7.x (Core)` 可确认。脚本仍保留 5.1 兼容回退（无 pwsh 时 vbs 退回 powershell.exe）。
- **PS 5.1 旧坑（仅回退路径可能遇到）**：`$PSScriptRoot` 在 param 默认值里为空 → 在脚本体里用 `$MyInvocation`/`$scriptDir` 解析；`$ErrorActionPreference='Stop'` 下原生命令 stderr 会提前终止（用 `Invoke-NativeCapture`）；`Get-Content -Raw` 默认 ANSI 解码无 BOM UTF-8（读 JSON 加 `-Encoding UTF8`；pwsh 7 默认 UTF-8 无此问题）。
- **编码**：reportkit 的 `verify.ps1` 是 UTF-8 无 BOM 带中文 → 必须用 `pwsh`（PowerShell 7）跑，`powershell` 5.1 会报 `missing the terminator`。
- **launcher 目录被锁**：运行中的 `launcher.cjs` 把目录钉为 CWD，Windows 阻止删除/改名 → 迁移需等其退出（关窗钩子/手动）；`relocate.pending` + 更新器是自动完成机制。
- **junction 链**：profile 的 `node_modules\@local\*` 也是 junction，指向旧路径 → 旧路径 junction → 新根（链式解析正常）。
- **verify-launcher 曾硬编码旧 UI 锚点**（`rightbar:null`）导致误报 FAIL → 已改；锚点同时写在两处，见铁律 4。
- **cost-meter 精确锁**：历史上每次 DSH 升版都拒载（alpha.1→rc.1 时 1.9.110 被拒，升 1.9.111/112 才过）。下一个 RC 发布时闸门大概率会拦下并排队，属正常流程。
- **闸门评估器曾漏 `includePrerelease`（2026-12-15 修复）**：cost-meter 1.9.117 的 `engines.dsh: "*"` 在普通 semver 下不接受预发布目标（0.3.0-rc.2），闸门因此 false-block；
  DSH loader 的 `satisfies()` 用的是 `semver.satisfies(version, range, { includePrerelease: true })`（见 `dsh-app-boot`）。
  评估器已对齐，并有回归测试 `launcher\check-engines.test.mjs`（12 个用例）。**改闸门判定前先跑它**；不再用普通 semver 语义。
- **npm view 多字段的坑**：`npm view pkg engines peerDependencies --json` 在包没有 `engines` 时只返回 peer 对象本身（没有包装层），我们据此误判 dshmarket@1.88.2 兼容 0.4.0。插件更新规划已改成 `npm view pkg@ver --json` 取完整 manifest。
- **PS 5.1 读 UTF-8 无 BOM 的 package.json**：`Get-Content -Raw` 默认按 ANSI 解码会乱码且 `ConvertFrom-Json` 报错（dshmarket 的 package.json 含中文描述）。脚本里读 JSON 一律加 `-Encoding UTF8`。
- **compaction 生成器**：写代码时的 `!includes` 反写曾让 5 个 preset 全部报错——自检/生成器报错时先读源码；生成器对结构变化 fail-closed。
- **`relocate.pending` 旧标志**已在迁移完成后删除；`relocation.log` 可留作历史。
- **dshmarket**：2026-12-28 实际已启用并 active，闸门策略已改为 `block`。启用状态由用户控制，任何更新器都不得自动切换 `dsh.profile.bundles`。
- **重建 DSH 安装包内的文件**（UI 补丁）在下次升级后被覆盖，由更新器自动重打，无需手工。
- **闸门 clear ≠ 运行时 active**：2026-12-27 的 alpha.2 升级中，peak-valley 1.2.6 声明范围通过闸门，却因 timer 服务键在 alpha.2 从 `timer` 改为 `std:timer` 而 `fiberPhase=pending`。日报必须读 `plugin_manager list_plugins` 的实际 fiber，不能只看闸门/启动器自检。修复版 1.2.7 的来源见 peak-valley CHANGELOG。
- **插件计划必须真的传给闸门**：2027-01-01 修复 `update-dsh.ps1` 的预检计划变量作用域。`Sync-CompactionPreset` 内的 `$node` 是函数局部变量；顶层预检改用更早解析好的 `$nodeCommand`，缺失 planner/policy 时会写 WARN。回归测试为 `update-dsh-preplan.test.mjs`。手动带计划通过不等于真实更新器传了计划，必须看 `update.log` 的 `plugin update preplan:` 与闸门 AUTO-READY 行。
- **dsh-live-compact 发布快于 npm**：npm latest 停在 1.3.0，官方 GitHub release/镜像已到 1.3.2。不能再拿 npm latest 当它的新版判断；`plugin-update-policy.json` 用 `github-release` 对象取稳定 tag、核对镜像 `.tgz` 的 `.sha256` 与包内 manifest 后再更新。校验和与包同域，能防损坏/错包，不是独立供应链签名。

## 10. 文档地图

| 文档 | 内容 |
|---|---|
| `docs/ARCHITECTURE.md` | 全景图、组件/部署、耦合点、升级 runbook、git 取舍、junction 说明 |
| `launcher\MAINTAINER-GUIDE.md` | 启动器维护手册：§6.3 补丁失败、§6.4 compaction 同步、§6.5 闸门与决策循环、冒烟清单、回滚、命令 |
| `launcher\README.md` / `AGENTS.md` | 启动器上游说明与安装说明 |
| `dsh-compaction-custom\README.md` | compaction 插件设计与限制（含自动更新同步） |
| `docs/daily-task-prompt.md` | 每日任务 prompt 参考副本（活体在 DSH schedule） |
| `machine-state\*` | 计划任务 XML、profile 清单快照 —— **本地导出（gitignore），不进公开仓库** |
| `snapshots\*` | 已知良好组合（跨仓库回滚依据） |

## 11. 信息来源（事实出处）

本圣经的事实来自两类来源，**并已回查项目自己的开发会话**（不是只看本窗口）：

1. **本会话** `<this-session>`（本页所在窗口）：创建 dsh-suite（现为 monorepo）、闸门与决策循环、
   compaction 自动同步、四仓库物理合并 + junction、快捷方式修复、每日兼容检查报告。
2. **启动器开发会话** `<launcher-dev-session>`（2026-11-14 起）：launcher.cjs、update-dsh.ps1、
   计划任务（登录+1min / 每天 10:00）、关窗触发更新、`update-dsh.vbs` 通道开关、UI 补丁、启动器自检脚本的原始设计。
3. **各组件仓库文档**：`launcher\MAINTAINER-GUIDE.md`（最新操作手册）、`docs\ARCHITECTURE.md`、`dsh-compaction-custom\README.md`。
4. **peak-valley 开发会话** `<peak-valley-dev-session>` 与 **reportkit 开发会话** `<reportkit-dev-session>`
   （细节见各自 CORE-BIBLE 的「历史与来源」节）。

**会话不在本店时**：DSH 会话日志在 `~\.dsh\sessions\<cwd-encoded>\session-<id>\session.v4.jsonl.zstd`（zstd 压缩的 JSONL，
本机 Node 24 可用 `zlib.zstdDecompressSync` 解压后用文本检索）；标题/开头在首行 user 消息里。
用户说的「对应项目的窗口」就是这些开发会话。**改圣经前先回查对应会话**，不要只凭 repo 文档或印象。
