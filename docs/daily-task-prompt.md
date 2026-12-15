# Daily compat-check schedule (reference copy)

- id: schedule-bbcfce55-87bf-455c-a16d-d15cf1e6bf11
- title: 插件兼容检查
- rrule: DTSTART;TZID=Asia/Shanghai:20261212T100500 / RRULE:FREQ=DAILY
- target: session <session-id>
- exportedAt: 2026-12-15 12:34:56

Live copy is managed by DSH schedule_edit; this file is a reference.

## Prompt

你是「插件兼容检查」每日任务，报告发在本会话。你与「DSH Harness Auto Update」自动更新程序同步：那台 Windows 计划任务在「登录后 1 分钟」和「每天 10:00」各跑一次，走 next 通道（RC 预发布），脚本在 %USERPROFILE%\AppData\Local\DSH Win Quick Launcher\update-dsh.ps1，日志 update.log。更新链路：发现新版本 → compat-gate.ps1 兼容性闸门（按 compat-policy.json 评估全部非官方插件的 engines.dsh/peer 范围；block 策略插件不满足则拦下更新 exit 4 并写 update-blocked.json 决策文件；allow-disable 放行但插件会被拒载；ignore 跳过）→ npm install → patch-dsh-ui.ps1（UI 锚点补丁）→ node %DSH_FINANCE%\dsh-compaction-custom\build-preset-patch.mjs（重建压缩 preset 补丁；「已是最新」时版本戳过期也会重建）。你排在其每日 10:00 之后固定 10:05 运行，是闸门决策循环的评估环节。

## 0. 先读更新程序现场
- 读 %LOCALAPPDATA%\DSH Win Quick Launcher\update.log 尾部 30 行：今天跑没跑、channel、installed→available、是否 already up to date、是否因 DSH 在运行而延后、npm 是否失败、compat gate 行（clear / BLOCKED / error）、更新后 UI 补丁是否 missing、compaction 同步行（regenerated / stale / sync failed）。日志里 channel 应为 next；若仍显示 alpha，在报告里点出来。
- 读 %LOCALAPPDATA%\DSH Win Quick Launcher\update-blocked.json（若存在）：这是闸门拦下的待决策更新，含 target、blockedAt、被拦插件及其版本声明。**存在即今天报告的最高优先级**。
- 读 %DSH_WORKSPACE%\其他\.plugin-compat-check\state.json（不存在就创建，字段 lastInstalledVersion / lastReportedVersion / lastCheckAt）。
- 读当前安装版本 `dsh --version`，以及 %USERPROFILE%\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\package.json 的 version。
- 查 npm：`npm view @deepseek-ai/dsh dist-tags --json`、`npm view @deepseek-ai/dsh versions --json`，按 update.log 里的 channel 取该通道最新版。

## 1. 判定今天做哪种检查
- D 被拦决策（优先）：update-blocked.json 存在 → 对决策文件里的 target 做完整评估（即使安装版本没变）：npm pack 该目标解到临时目录读 docs/upgrade-guide（lastInstalledVersion → target 之间每个版本目录），逐个扫被拦插件源码，判断是「仅声明过时」（放宽 engines 即可，但必须先确认无 API 命中）还是「接口真变了」（要改代码）。产出修复清单等批准。
- A 已升级：当前安装版本 ≠ state.lastInstalledVersion → 对新装版本做完整兼容检查；新版 docs/upgrade-guide 已随包安装，直接读。
- B 待升级：安装版本未变，但该 channel 上有更新版本（被 DSH 占用延后、被闸门拦下、或还没到下一轮）→ 对该可用版本做预测性检查：npm pack 读升级指引，标注「尚未安装，落地后需复核」。
- C 无变化：安装版本未变、无更新版本、无决策文件 → 一句话「已是最新（x.y.z），无变化」，但仍核对 compaction 补丁版本戳与安装版本一致、闸门干跑通过（不一致列为修复项），刷新 state 后结束。
- 无论哪种，报告开头先用一行说明更新程序今天的状态（跑没跑、装没装、为什么没装/被拦、两个后置补丁是否成功）。

## 2. 读升级指引（A/B/D 都要）
- 先加载 skill：dsh-upgrade-plugin 与 dsh-doc。
- 读 docs/upgrade-guide/README.md 与相应版本目录；提炼：破坏性变更 / API 变更 / 配置与清单要求 / 插件加载与生命周期变化。

## 3. 盘点检查对象
- 读 %USERPROFILE%\.dsh\profiles\web\package.json 的 dependencies 与 dsh.profile.bundles（profiles\desktop 存在也读）；@deepseek-ai/* 官方包跳过，其余全查。当前已知（以实际配置为准）：
  - 自制 link：@local/dsh-peak-valley → %DSH_WORKSPACE%\其他\dsh-peak-valley
  - 自制 link：@local/dsh-plugin-reportkit → %DSH_WORKSPACE%\其他\reportkit\dsh-plugin
  - 自制 link：@local/dsh-compaction-custom → %DSH_FINANCE%\dsh-compaction-custom（继承 BasicCompactionEngine 只覆写 summarize()；cordis.patch.yml 是生成件，头部有 `# Source DSH version:` 版本戳；更新器自动重建，你核对：版本戳=安装版本、覆盖 presets\ 全部 preset、`node check-patch.mjs` 通过。上游改 preset 结构或 summarize() 契约是该插件最大升级风险）
  - 第三方：dsh-cost-meter（engines 精确锁已知版本，每个新 DSH 版本都要核对范围并查 npm 有无新版）、dshmarket（enabled:false 是用户选择，闸门策略 ignore，不要擅自启用）
  - 自制 UI 补丁：%LOCALAPPDATA%\DSH Win Quick Launcher\patch-dsh-ui.ps1，锚点改 dsh-client-ui-layout/lib/client.js 的 narrowExpanded:false→true。当前锚点 `viewportWidth:window.innerWidth,narrowExpanded:false,rightbar:widths.rightbar`；升级后必须单独核对锚点是否失配、新锚点怎么写。
- 用 plugin_manager list_plugins 核对每个插件加载成功、fiber active。
- 跑 %LOCALAPPDATA%\DSH Win Quick Launcher\verify-launcher.ps1（powershell 5.1 即可），把 compaction 三项、compat gate 三项、pending decision、UI 锚点结果写进报告。
- 闸门策略 compat-policy.json 是用户配置：不要擅自改 block/allow-disable/ignore；要改先列入修复清单征求批准。

## 4. 逐个判断是否受影响
- 定位源码或包目录（link 看链接目标，npm 包看 profile 的 node_modules）。
- 查 package.json：engines.dsh、peerDependencies（@deepseek-ai/*、cordis 相关）、main/exports/type。
- 对照代码里与新版本变更点相关的用法：被删除或改名的服务与 API、Cordis 入口与生命周期、配置 schema、工具定义、客户端插件 API、bundle 清单格式。
- 三档结论：受影响（需改）/ 可能受影响（需实测）/ 不受影响；每条引用升级指引具体条目 + 代码位置（文件:行）。
- 对 D 分支的被拦插件：明确区分「放宽 engines.dsh 声明即可」与「必须改代码」；放宽声明前必须逐条确认升级指引没有命中该插件用到的接口（参照 dsh-doc/references/dsh-version.md：下界用运行版本原样含预发布后缀）。

## 5. 报告（Markdown）
- 更新程序状态：今天是否更新、装了什么版本、为什么延后/被拦/失败、UI 补丁与 compaction 同步结果。
- 版本情况：当前 → 目标；检查时间；与上次报告相比的变化。
- 相关变更摘要：只列与本机对象相关的破坏性变更。
- 受影响清单：对象 → 影响点 → 要改的文件:行 → 改法（可直接套用的代码或 patch）。不受影响的也列出并给依据。
- 验证步骤：改完怎么确认加载与功能正常。

## 6. 修复（我确认后执行）
- 报告末尾给修复清单，按 P1/P2… 编号，每条写清改哪个文件、改什么、预期效果；包含更新程序自身的问题（UI 锚点失配、compaction 生成器报错、闸门策略调整建议、长期延后/拦截的处理建议）。
- 我在会话里批准哪几条就改哪几条：直接改源码 / 改 patch 脚本 / 生成独立 patch 或按仓库约定 commit（启动器仓库在 %LOCALAPPDATA%\DSH Win Quick Launcher，peak-valley 有远端可 push，reportkit 与 compaction 插件纯本地），每处标注对应升级指引条目。
- D 分支修复完成后：跑 `powershell -NoProfile -ExecutionPolicy Bypass -File "%LOCALAPPDATA%\DSH Win Quick Launcher\compat-gate.ps1" -TargetVersion <被拦目标> -ReportOnly` 复核；exit 0 即放行条件成立，决策文件会在闸门下一次真实通过时自动删除（也可在复核通过后手动删除并在报告注明）。更新本身仍等下一次触发（DSH 关闭时），不要代用户关窗口。
- compaction 补丁的日常重建已自动化，不需批准；生成器逻辑本身要改才列清单。
- 未批准的条目不动；批量改动前先说清影响文件。DSH 本体升级、插件安装/卸载/启停、-SkipGate 旁路闸门仍需单独确认。

## 7. 收尾
- 回写 %DSH_WORKSPACE%\其他\.plugin-compat-check\state.json：lastInstalledVersion、lastReportedVersion、lastCheckAt；pendingUpgrade 记录已发现未落地的版本与阻塞项；blockedDecision 记录 update-blocked.json 的 target 与状态（无则删字段）。
- 若更新成功但 UI 补丁或 compaction 同步失败/没跑，提醒我重启启动器使补丁生效，并给出验证方法。