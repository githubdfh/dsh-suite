# DSH Win Quick Launcher — 兼容性维护指南

> 面向后续接手的人工开发者与大模型 Agent。
> 本文件描述的是**本机已经打过补丁的实际启动器**，不是上游 GitHub 仓库的原始说明。
> 维护前先读本文件，再读上游 `README.md` / `AGENTS.md`；冲突时以本文件中的本地约束为准。
> 整套系统（启动器+自动更新+压缩后端）的全景、机器状态导出与组合快照见
> dsh-suite monorepo `%DSH_WORKSPACE%\dsh\dsh-suite`（docs/ARCHITECTURE.md）。
> 2026-12-16 起启动器源码并入该仓库的 `launcher\` 子目录（git subtree，原历史保留）。
> `%LOCALAPPDATA%\DSH Win Quick Launcher` 与旧 `%DSH_WORKSPACE%\dsh\launcher`
> 都是指向这里的 junction，所有旧路径继续有效。
> 快捷方式约定：目标必须是 `wscript.exe` + `start-web.vbs` 参数（直接指向
> .vbs 会弹安全提示），图标用 `assets\dsh-whale.ico`；install.ps1 按此创建。

- 最后验证：2026-12-26
- 已知可用 DSH：`0.4.1-alpha.2`
- 已知可用 Node.js：`24.22.3`
- 固定端口：`3081`
- 更新通道：`newest`（动态取 npm 当前全部 dist-tag 中最高的 semver，含预发布）
- 浏览器：Microsoft Edge（`--app` 模式）

---

## 1. 这套启动器是什么

它不是 DSH 插件，不通过 `dsh plugin add` 安装，也不修改 DSH 源码。

它的链路是：

```text
桌面 DSH Web.lnk
  -> wscript.exe start-web.vbs          （隐藏宿主，不出现黑框）
  -> node launcher.cjs                  （拉起服务、捕获 token URL、监视浏览器）
  -> cmd /c dsh web --no-open --port 3081
  -> Edge --app=<带 token 的 URL>        （无地址栏的独立窗口）
```

关闭 Edge 应用窗口后，`launcher.cjs` 会结束 DSH 服务进程树，并在后台触发一次更新检查。

自动更新链路：

```text
任务计划 DSH Harness Auto Update（登录后 1 分钟 + 每天 10:00）
  -> wscript.exe update-dsh.vbs
  -> update-dsh.ps1 -Channel newest
  -> resolve-dsh-release.mjs            （动态定目标版本 + 校验目标 engines.node）
  -> compat-gate.ps1                   （兼容性闸门：目标版本会拒载哪个插件？见 6.5）
  -> npm install -g @deepseek-ai/dsh@<解析出的确切版本>
  -> patch-dsh-ui.ps1                  （重新应用窄屏侧边栏补丁）
  -> node build-preset-patch.mjs       （重建压缩后端的 preset 补丁，见 6.4）
  -> update-plugins.ps1                （profile 插件升级：npm registry + GitHub release 镜像，见 6.6）
```

另外，启动器窗口关闭后也会触发一次同样的检查。

---

## 2. 文件地图

运行引擎：**PowerShell 7 (`pwsh.exe`)**。`update-dsh.vbs` 用
`%ProgramFiles%\PowerShell\7\pwsh.exe` 启动 `update-dsh.ps1`（DSH 自己的工具
也是 pwsh 7）；`update-dsh.ps1` 内部调用的子脚本（compat-gate / patch-dsh-ui /
update-plugins / relocate）使用同一引擎的 `$PSHOME\pwsh.exe`；`verify-launcher.ps1`
同样按自身引擎选择子 shell。脚本仍保留 PS 5.1 兼容（`#Requires -Version 5.1`、
`Invoke-NativeCapture` 等防护）——只有本机没装 pwsh 时 vbs 才退回 5.1。
日志里有 `engine: PowerShell <版本> (<Edition>)` 一行可确认当前引擎。

安装目录：

```text
%LOCALAPPDATA%\DSH Win Quick Launcher\
```

| 文件 | 作用 | 修改风险 |
|---|---|---|
| `launcher.cjs` | 核心启动器：拉起服务、解析 token URL、开 Edge、关窗停服、关窗后触发更新 | 高 |
| `start-web.vbs` | 无窗口入口，桌面快捷方式指向它 | 高 |
| `launcher.config.json` | 模式、启动参数、固定端口 | 高 |
| `update-dsh.ps1` | npm 版本检查/安装、运行中保护、更新后重打补丁 | 高 |
| `update-dsh.vbs` | 计划任务的隐藏入口，指定 `-Channel newest` | 中 |
| `resolve-dsh-release.mjs` | 版本发现：全 dist-tags 取最高 semver，并动态读目标 `engines.node` | 中 |
| `resolve-dsh-release.test.mjs` | 版本选择回归测试（15 用例，`node resolve-dsh-release.test.mjs`） | 低 |
| `patch-dsh-ui.ps1` | 只改布局客户端默认值的幂等补丁 | 高 |
| `compat-gate.ps1` | 更新前兼容性闸门：按策略拦下会拒载插件的目标版本 | 高 |
| `check-engines.mjs` | 闸门评估器：按 Loader 规则判定 engines.dsh / peer 范围 | 中 |
| `compat-policy.json` | 每个插件的闸门策略：block / allow-disable / ignore | 中 |
| `update-plugins.ps1` | 升级 profile 插件（`dsh plugin add <installSpec>`），带备份/回滚 | 高 |
| `plan-plugin-updates.mjs` | 插件更新规划：自动发现已启用插件；registry/GitHub release 选最高兼容稳定版；镜像包校验 | 中 |
| `plan-plugin-updates.test.mjs` | 自动发现、registry/GitHub 稳定版回退、跳过规则、校验和/tar 清单回归测试 | 低 |
| `compat-gate.test.mjs` | 闸门只接受同目标且 `available` 的自动插件更新救援 | 低 |
| `plugin-update-policy.json` | 可信更新来源与显式 `auto`/`manual` 选择；已启用 registry 插件默认自动发现 | 中 |
| `check-engines.test.mjs` | 闸门评估器回归测试（12 用例，`node check-engines.test.mjs`） | 低 |
| `MAINTAINER-GUIDE.md` | 本文件 | 低 |
| `verify-launcher.ps1` | 只读兼容性自检 | 低 |

外部关联目录（不在安装目录内，但被更新器维护）：

| 路径 | 作用 |
|---|---|
| `%DSH_FINANCE%\dsh-compaction-custom\` | link 安装的压缩后端插件；`cordis.patch.yml` 是生成件，DSH 升级后必须重建（见 6.4） |

运行期文件：

| 路径 | 内容 |
|---|---|
| `%TEMP%\dsh-web-launcher.log` | 启动器生命周期日志（UTC 时间） |
| `%LOCALAPPDATA%\DSH Win Quick Launcher\update.log` | 更新检查/安装日志（本地时间） |
| `%LOCALAPPDATA%\DSH Win Quick Launcher\update-blocked.json` | 闸门拦下更新时写入的待决策文件；闸门放行时自动删除 |
| `%LOCALAPPDATA%\DSH Win Quick Launcher\update.lock` | 更新进行中标记（updater 在安装期间持有；`launcher.cjs` 启动时若见到它会等它消失再拉起 DSH，最多 5 分钟） |
| `%LOCALAPPDATA%\DSH Win Quick Launcher\ui-patch.log` | UI 补丁日志 |
| `%TEMP%\dsh-web-browser-profile` | Edge 专用配置目录，保存 localStorage |
| `%USERPROFILE%\.dsh` | DSH_HOME：配置、凭据、会话、profile |

DSH 客户端补丁目标：

```text
%APPDATA%\npm\node_modules\@deepseek-ai\dsh\node_modules\
  @deepseek-ai\dsh-client-ui-layout\lib\client.js
```

不要用固定用户名写死这个路径；运行时用 `npm root -g` 解析。

---

## 3. 必须保持的不变量

这些约束是踩过坑之后总结出来的。后续修改如果破坏其中任何一条，视为回归。

1. **全程无控制台窗口**
   - 桌面入口必须是 `wscript.exe` 隐藏启动。
   - 子进程必须 `windowsHide: true` / `CreateNoWindow` 等价方式。
   - 不要把入口改成 `.cmd`、`.bat` 或普通 `powershell.exe` 调用。

2. **Token 不落日志**
   - `launcher.cjs` 必须通过 `redactUrl()` 写日志。
   - 日志里出现 `?token=***` 是正常；出现完整 token 是安全问题。

3. **固定端口，不能用 `--port 0`**
   - localStorage 按 `协议 + 主机 + 端口` 隔离。
   - 随机端口会让侧边栏展开状态、主题、布局偏好每次重置。
   - 当前固定 `3081`；如需改端口，同步更新本指南、`verify-launcher.ps1` 和启动参数。

4. **DSH 运行期间不替换 npm 包**
   - `update-dsh.ps1` 必须检测 `node.exe` 命令行里的 `@deepseek-ai/dsh/lib/bin.js`。
   - 检测到运行中实例就退出并写 `deferred`，不能强行安装。

5. **不修改工作区客户端**
   - 只允许补丁 `dsh-client-ui-layout` 的 `narrowExpanded` 默认值。
   - **不要**再给 `dsh-client-ui-workspace` 打“历史分组默认展开”补丁。
   - 我们曾经改过 `deriveGroups`，但该函数的 `view` 参数只有 `{expandedGroups, ungroupedOrder}`，没有 `groupExpansion`；补丁会抛异常，导致“工作区/历史”整块不渲染。
   - 当前工作区的历史分组由 DSH 自己的 `useEffect` 自动展开，不需要额外补丁。

6. **补丁必须幂等、UTF-8 安全、失败即停**
   - 客户端 bundle 含大量中日韩文字，Windows PowerShell 5.1 的 `Get-Content` 默认按 ANSI 解码会损坏文件。
   - 必须用 `[IO.File]::ReadAllText($path, [Text.UTF8Encoding]::new($false))` 和 `WriteAllText(..., UTF8NoBOM)`。
   - 只做精确字符串替换；找不到锚点就退出并写 WARN，不要猜测新代码。
   - 写入后必须 `node --check`。

7. **一个会话只能有一个写者**
   - 两个 DSH 服务共用 `%USERPROFILE%\.dsh` 时，同一个会话会被文件/命名信号量锁住。
   - 表现为 `session/writer-held`，UI 提示“当前会话已被占用”。
   - 这不是启动器 bug，不要试图绕过锁。正确做法：只开一个实例，或在第二个窗口里新建会话。

8. **窄屏侧边栏默认展开**
   - DSH 在视口宽度 `< 1024px` 时默认把侧边栏折叠成 56px 图标栏。
   - 当前补丁只把 `narrowExpanded` 初始值从 `false` 改成 `true`。
   - 用户手动折叠后仍应保持折叠；不要改成强制展开。

9. **启动窗口默认最大化**
   - 聊天区左侧的“对话轮次导航轨”（每轮对话一个短横线，可点击跳转）由
     `dsh-client-ui-chat` 的容器查询控制：
     `@container (width <= 900px) { .eGxaPq_frame { display: none } }`
   - 窗口较窄时聊天区宽度不足 900px，导航轨会被 DSH 主动隐藏；这不是启动器 bug。
   - 启动器给 Edge 传 `--start-maximized`，让每次打开都有足够宽度显示导航轨。
   - 如果以后去掉最大化，必须保证聊天区宽度 > 900px，否则导航轨会再次消失。

---

## 4. 新版本可能打破的兼容面

按风险从高到低排列：

| 兼容面 | 检查点 | 破坏后的症状 |
|---|---|---|
| CLI 入口/参数 | `dsh web --help` 是否仍支持 `--no-open`、`--port` | 服务不启动，日志 `server exited` |
| 启动 URL 格式 | stdout 是否仍匹配 `dsh web:\s*(https?://\S+)` | 一直等到超时，没有窗口 |
| Token/认证流程 | 带 `?token=` 的 URL 是否仍自动换 cookie | 打开后停在 authentication required |
| 固定端口 | 3081 是否被占用；DSH 是否仍接受具体端口 | `EADDRINUSE` / 启动失败 |
| 布局客户端 | `dsh-client-ui-layout` 的 `narrowExpanded` 锚点是否还在 | 又变成图标栏 |
| 工作区客户端 | 是否被再次打补丁；渲染是否报错 | 有侧边栏但没有“工作区/历史” |
| 对话轮次导航轨 | 聊天区容器宽度是否 > 900px；`--start-maximized` 是否仍生效 | 导航轨（对话跳转短横线）消失 |
| Node engines | `resolve-dsh-release.mjs` 输出的 `enginesNode` / `nodeSatisfies` | npm `EBADENGINE` 或运行时崩溃 |
| npm dist-tags | 同一输出的 `distTags` / `matchedTags`；`newest` 取全部 tag 中最高 semver | 更新到错误通道或过期版本 |
| 包内路径 | 客户端 bundle 是否仍在 `lib/client.js` | 补丁找不到文件 |
| Edge app 模式 | `--app`、`--user-data-dir`、`--disable-background-mode`、`--start-maximized` 是否仍生效 | 出现地址栏 / 关窗不退 / 关窗即退 / 未最大化 |
| Windows 进程树 | `taskkill /T /F` 是否仍能清理 cmd+node | 关窗后端口仍被占用 |
| DSH_HOME/profile | profile 结构、凭据位置是否变化 | 启动后无模型/无历史 |
| 浏览器 localStorage | 固定 origin 是否变化 | UI 偏好重置 |

版本发现规则（2026-12-26 起）：`update-dsh.vbs` 传 `-Channel newest`。
`resolve-dsh-release.mjs` 每次运行都查询 npm 的当前 `dist-tags`（不是只看
`latest`，也不是只看 `next`），用 DSH 安装内的 `semver` 按 semver 排序取最高
版本，因此会自动跟随 alpha/beta/RC、稳定版、新的 tag 名和未来版本号；
若所有 tag 都不可用，才回退到已发布 `versions` 列表的最高版本。
同时动态读取该目标的 `engines.node` 并核对当前 Node——不写死“next/alpha 至少
24.22.3”。目标 Node 不满足时更新器以 exit 1 延后，不替换安装。
`-Channel latest|next|alpha` 仍可用于手动固定通道；固定的 `latest` 标签是
0.3.0-rc.4，并不等于全通道最高版。例：2026-12-26 `newest` 解析为
`0.4.0-alpha.1`（matchedTags=`alpha`），当前 Node 24.22.3 满足要求。
修改解析逻辑后先跑 `node resolve-dsh-release.test.mjs`。

---

## 5. 升级/适配标准流程

### 5.1 升级前

1. 记录当前版本：

```powershell
node -v
dsh --version
node "$env:LOCALAPPDATA\DSH Win Quick Launcher\resolve-dsh-release.mjs" --channel newest
```

2. 确认上述 `nodeSatisfies=true`。`verify-launcher.ps1` 已改为调用同一个解析器
   动态读取目标 `engines.node`，不再硬编码最低 Node 版本。
3. 关闭所有 DSH 窗口，确认没有残留服务：

```powershell
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -match '@deepseek-ai[\\/]dsh[\\/]lib[\\/]bin\.js' } |
  Select-Object ProcessId, CommandLine
```

4. 备份要改的客户端文件（至少 `dsh-client-ui-layout/lib/client.js`）。

### 5.2 安装新版本

```powershell
npm install -g @deepseek-ai/dsh@next --no-fund --no-audit
```

不要使用 `npx` 临时版本替代全局安装；启动器按 PATH 中的 `dsh` 解析。

### 5.3 重打补丁

```powershell
powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\DSH Win Quick Launcher\patch-dsh-ui.ps1"
```

退出码：

- `0`：已应用或已存在
- `1`：脚本/环境错误
- `2`：锚点不存在（上游 bundle 变了，需要人工适配）

如果返回 `2`，不要强行用正则猜；先读新版 bundle 的布局默认值，再更新补丁和本指南。

### 5.4 启动验证

```powershell
powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\DSH Win Quick Launcher\verify-launcher.ps1"
```

然后双击桌面 **DSH Web**，完成第 7 节冒烟测试。

### 5.5 记录结果

更新本文件顶部的“最后验证 / 已知可用版本”，并在第 10 节变更记录里追加一行。

---

## 6. UI 补丁策略

### 6.1 当前唯一允许的补丁

`dsh-client-ui-layout/lib/client.js`：

```text
旧: viewportWidth:window.innerWidth,narrowExpanded:false,rightbar:widths.rightbar
新: viewportWidth:window.innerWidth,narrowExpanded:true,rightbar:widths.rightbar
```

只改 createLayoutStore 的初始值，不改 `setViewportWidth`、`toggleSidebar` 或任何交互逻辑。
（0.3.0 起 `rightbar` 初始值由 `null` 变为 `widths.rightbar`；锚点已同步，`verify-launcher.ps1` 与本节必须保持一致。）

### 6.2 绝对不要做的补丁

- 不要改 `dsh-client-ui-workspace` 的 `deriveGroups`。
- 不要用 `view.groupExpansion[...]` 访问 `deriveGroups` 的 `view`。
- 不要用大范围正则替换压缩 bundle。
- 不要在 DSH 运行时写入 bundle。
- 不要把 `groupExpansion` 的默认值改成“全部展开”；当前工作区由 DSH 自己展开，其他工作区应保持折叠。

### 6.3 补丁失败时

1. 从 npm tarball 恢复原文件：

```powershell
$ver = (npm view @deepseek-ai/dsh-client-ui-layout version).Trim()
$url = (npm view "@deepseek-ai/dsh-client-ui-layout@$ver" dist.tarball).Trim()
# 下载、解包，复制 package/lib/client.js 回原路径
```

2. `node --check` 原文件。
3. 对比新版默认值，重新设计最小锚点。
4. 更新 `patch-dsh-ui.ps1` 和本指南。
5. 不要留下半损坏的 bundle。

### 6.4 压缩后端 preset 补丁的同步

`@local/dsh-compaction-custom`（link 安装）用生成的 `cordis.patch.yml` 覆写 5 个
agent preset 的声明，把隔离域里的压缩后端换成自己。Loader 对 `config` 是整体
替换，所以补丁里逐字复制了每个 preset 的完整插件列表——**DSH 一升级，上游
preset 变了，这份复制就过期**。

同步机制（已接入自动更新，无需人工记得重跑）：

- 生成器 `build-preset-patch.mjs` 在产物头部写入 `# Source DSH version: <版本>`。
- `update-dsh.ps1` 在两种时机调用它：
  1. 每次成功更新 DSH 之后（强制重建）；
  2. 每次“已是最新”检查时，若头部版本 ≠ 当前安装版本（覆盖绕过更新器的手动
     `npm install`）。`-CheckOnly` 只报告不写盘。
- 生成器自动发现安装目录里的全部 preset；已知的 5 个必须存在，新增 preset
  若没有压缩行则跳过并打印说明。
- 同步失败只记 WARN，不会让 DSH 更新本身失败；`verify-launcher.ps1` 的
  `compaction patch freshness / coverage / structure` 三项会把它抓出来。
- 补丁写在 link 目录里，不碰 DSH 安装；运行中的 DSH 不受影响，下次启动生效。

手动重建与校验：

```powershell
cd %DSH_FINANCE%\dsh-compaction-custom
node build-preset-patch.mjs
node check-patch.mjs
```

若生成器报错（上游 preset 结构变化，例如压缩行自带了 config），不要手改生成
物；先读新版 preset 原文，再改生成器逻辑，并更新本节。

### 6.5 兼容性闸门与决策循环

插件的 `engines.dsh` 范围（如 `^0.3.0-rc.1`）只覆盖到 0.3.x；DSH 一旦发
0.4.0，自制插件会被 Loader 拒载。闸门把“拒载”从**更新后的事故**变成
**更新前的决策**：

```text
发现新版本 → compat-gate.ps1 评估全部非官方插件的版本声明
  ├─ 全部满足 → 正常安装
  ├─ block 策略插件不满足 → 拦下更新（exit 4），写 update-blocked.json
  │     → 每日 10:05「插件兼容检查」读决策文件 → 读升级指引 + 扫代码
  │     → 报告修复清单 → 用户批准 → Agent 修复（放宽 engines / 适配代码）
  │     → 闸门复核通过 → 自动删除决策文件 → 下一次触发正常更新
  └─ allow-disable 插件不满足 → 放行更新，该插件被 DSH 跳过（功能暂缺），
        每日报告持续跟踪直到修复
```

- 评估器 `check-engines.mjs` 用 DSH 安装里的 semver 包，按 Loader 规则判定：
  `engines.dsh` 存在时单独决定；否则全部 `@deepseek-ai/dsh*` peer 范围都要
  满足；两者皆无则任何版本可加载。预发布语义与 npm 一致。
- 策略在 `compat-policy.json`：`block`（默认，启用中的插件一律 block——放宽
  声明必须经评估+批准，绝不自动）、`allow-disable`（接受暂缺，更新优先）、
  `ignore`（用户明确接受后果时不参与判定）。
- 闸门自身出错（node 缺失、评估器异常）→ 更新延后（fail-closed），记 WARN。
- 手动强制更新：`update-dsh.ps1 -Channel newest -SkipGate`（记 WARN；只在
  明确知道后果时用）。
- 闸门只判**版本声明**；声明覆盖但 API 已变的情况由每日任务的升级指引
  比对兜底（预测性检查在更新落地前/后都会做）。

手动演练与复核：

```powershell
cd "$env:LOCALAPPDATA\DSH Win Quick Launcher"
# 干跑：只报告，不写决策文件
powershell -ExecutionPolicy Bypass -File compat-gate.ps1 -TargetVersion 0.4.0 -ReportOnly
# 修复后复核某个被拦目标是否已放行
powershell -ExecutionPolicy Bypass -File compat-gate.ps1 -TargetVersion <目标版本> -ReportOnly
```

### 6.6 profile 插件自动更新

所有已启用的非官方 profile 插件都不随 DSH 本体走，更新器自动从 profile
`dependencies` 发现它们，不再依赖手写名单。npm registry 插件自动跟踪；从可信
GitHub release 镜像安装的插件（当前为 `dsh-live-compact`）由
`plugin-update-policy.json` 提供更新源。更新器在**没有 DSH 运行**时顺带升级它们
（与 DSH 更新同一窗口；当日本身已是 newest 时也会检查），期间仍持有
`update.lock`，新启动的 launcher 会等待。

流程（`update-dsh.ps1` → `update-plugins.ps1`）：

1. `plan-plugin-updates.mjs`：从 profile 的 `dependencies` 与 policy 的并集里发现插件。
   `@deepseek-ai/*` 官方包跳过；未列在 `dsh.profile.bundles` 的禁用插件跳过（即使 policy
   写了 `auto`）；`link:`/`file:` 本地插件只报告 `local-source`；URL/git 等非 registry
   依赖必须由 policy 指定可信来源，否则只报告 `source-policy-required`。选中插件默认按
   npm 跟踪；字符串 `auto` 保留为显式登记，`manual` 可让已启用插件退出自动更新。
   **registry 项**先查 `npm view <name>@latest version`，再取该版本完整 manifest；
   若最新版不兼容，则列出稳定版本（不回退到预发布版），从新到旧查找第一个兼容版本。
   注意：`npm view pkg engines peerDependencies --json` 在包没有 engines 时只回 peer
   本身，不能用；必须 `npm view pkg@ver --json`。兼容按 loader 规则判定（`engines.dsh`
   优先；否则所有 `@deepseek-ai/dsh*` peer；`includePrerelease: true`）。
   **`source:"github-release"` 项**从 policy 给出的可信 GitHub releases 列表取稳定 tag；
   若最新稳定版不兼容，同样从新到旧查找第一个兼容版本。每个候选都要从 policy 指定的
   镜像下载 `.tgz` 与 `.sha256`，核对 SHA-256、包内 `package/package.json` 的
   name/version，并从该 manifest 判兼容；校验失败即 planning error，不会回退到更旧版本。
2. 兼容 → 先备份 profile 的 `package.json` / `pnpm-lock.yaml` / `pnpm-workspace.yaml`，
   再 `dsh plugin --profile web add <installSpec> --save-exact`（与 plugin_manager
   同一个 pnpm 入口）。registry 的 installSpec 是 `pkg@ver`；GitHub release 项是校验过的
   镜像 tarball URL。失败则还原三个文件并 `dsh plugin ... install --frozen-lockfile` 恢复。
3. **不改启用状态**：只改依赖版本与 lock；`dsh.profile.bundles` 保持原样（当前
   dshmarket 与 dsh-cost-meter 均 enabled；被用户禁用的插件不会因更新而启用）。
4. 所有稳定新版都不兼容 → 记 WARN 并报告尝试过的版本；不安装、不改第三方源码。
   **第三方插件只接受作者官方发布**：registry 包只来自 npm 官方包，非 registry 项只来自
   policy 配置的作者官方 GitHub Release 与镜像；禁止安装第三方 fork、修改已安装副本或
   本地放宽其 `engines.dsh`/peer 声明来绕过闸门。作者没有发布兼容版时保持阻断并等待。
   若阻断 DSH 更新的插件有可用的兼容新版，`update-dsh.ps1` 会在闸门前生成插件计划并以
   `-PluginPlanFile` 传给 `compat-gate.ps1`；计划目标一致且条目为 `available` 时，
   闸门输出 `AUTO-READY` 并放行，随后同一轮更新安装该插件版本。目标不一致、格式损坏、
   非 `available` 的计划永远不会用于放行。
5. 日志（`update.log`）以 `plugin update:` 开头：`plugin dsh-cost-meter updated 1.9.129 -> 1.9.130`
   / `... is up to date (x)` / `... latest x is not compatible with DSH y [...]; skipped`，
   以及 `plugin update preplan: N compatible update(s) available for gate`。
   GitHub release 项会写 `... updated 1.3.1 -> 1.3.2 via github-release`。
   DSH 在运行时会写 `plugin updates deferred: DSH server is running (PID …)`（exit 0）。

策略：`plugin-update-policy.json` 的 `plugins` 对象只为**来源或显式选择**服务。已启用的
registry 依赖没有条目也自动跟踪；字符串 `auto` 是显式登记；`manual` 是退出自动更新；
镜像/GitHub 发布项必须显式配置为 `{ mode:"auto", source:"github-release", repository,
artifactUrlTemplate, checksumUrlTemplate }`。当前 `dsh-live-compact` 指向
`Tranquillitatis-Lab/dsh-live-compact` 的**稳定版** GitHub Release，并从
`download.merkyorlynn.com/downloads/plugins/` 下载 `{version}.tgz` 和对应 `.sha256`。
GitHub release 是版本来源，镜像与校验文件是安装/完整性来源；校验和与 tarball 同域，
能发现下载损坏/错包，但不构成对镜像站独立的安全背书。
新装的已启用 registry 插件无需改策略就会自动跟踪；未配置可信来源的 URL/git 插件只会
被报告，不会自动下载或安装。`link:`/`file:` 自制插件由各自仓库维护，不在此机制内。
禁用插件不会被自动更新。`-ReportOnly` 仅打印计划（`-CheckOnly` 会带上）。

演练（不动真 profile，用隔离 DSH_HOME）：

```powershell
$env:DSH_HOME = "$env:TEMP\dsh-update-test-home"
dsh plugin --profile test add https://download.merkyorlynn.com/downloads/plugins/dsh-live-compact-1.3.1.tgz --save-exact
pwsh -NoProfile -File update-plugins.ps1 -ProfileDir "$env:DSH_HOME\profiles\test" -DshVersion 0.4.0-alpha.2
# 预期：plugin dsh-live-compact: updating 1.3.1 -> 1.3.2 via github-release / updated ...
# DshVersion 取当前实际版本；测试结束删除临时 DSH_HOME，不要碰真实 profile。
```

---

## 7. 冒烟测试清单

每次 DSH 升级或启动器改动后，至少完成：

- [ ] 没有 DSH 运行时，双击桌面图标，约 5 秒内出现 Edge 应用窗口。
- [ ] 窗口默认最大化，且没有地址栏。
- [ ] 聊天区左侧出现“对话轮次导航轨”（每轮一个短横线，可点击跳转）。
- [ ] 窗口没有地址栏，标题是 DSH 会话/产品名。
- [ ] 不再出现 authentication required 页面。
- [ ] 侧边栏是完整宽度，不是 56px 图标栏。
- [ ] 当前工作区的历史对话可见，不需要点展开。
- [ ] 其他工作区仍折叠，点击可展开。
- [ ] 在窗口里新建会话并发送一条消息，能正常返回。
- [ ] 关闭窗口后 Edge、node、cmd、launcher 全部退出，3081 端口释放。
- [ ] 再次打开，仍直接进入已认证状态，侧边栏状态保持。
- [ ] `%TEMP%\dsh-web-launcher.log` 中没有完整 token。
- [ ] 两个 DSH 同时运行时，第二个实例打开同一会话会提示“会话被占用”，这是预期行为。

补充检查：

- [ ] `update-dsh.ps1 -CheckOnly -Channel newest` 能正确报版本。
- [ ] DSH 运行时触发更新，日志写 `deferred`，不替换文件。
- [ ] 关闭窗口后，日志出现 `update check spawned after close`。
- [ ] 更新成功后，`ui-patch.log` 出现 `applied` 或 `already`。
- [ ] 更新成功后，`update.log` 出现 `compaction preset patch regenerated for <版本>`。
- [ ] `verify-launcher.ps1` 的 compaction 三项全 PASS。
- [ ] `verify-launcher.ps1` 的 compat gate 三项全 PASS，且无 pending decision。
- [ ] 闸门演练：`compat-gate.ps1 -TargetVersion 0.4.0 -ReportOnly` 报 BLOCKED 且不写文件。
- [ ] `verify-launcher.ps1` 的 plugin update files/policy、engines evaluator tests、release resolver tests、plugin update planner tests、compat gate update-rescue tests 全 PASS。
- [ ] `update-plugins.ps1 -ReportOnly` 列出已启用非官方插件（自动发现的 registry 项、up to date 或 available）；禁用项显示 skipped，本地插件显示 local 原因。
- [ ] 在隔离 profile 里放一个已启用 registry 插件且不写 policy：planner 应返回 `discovered:true`；禁用插件应返回 `skipped/disabled`；未配置可信来源的 URL 插件应返回 `skipped/source-policy-required`。

---

## 8. 故障排查表

| 症状 | 优先检查 | 常见原因/处理 |
|---|---|---|
| 双击无反应 | `%TEMP%\dsh-web-launcher.log` | `dsh` 不在 PATH、Node 版本不满足、端口被占 |
| 有窗口但认证页 | 启动日志 `got url` | URL 正则失效、token 被剥离、DSH 认证流程变化 |
| 又变成图标栏 | `ui-patch.log`、窗口宽度 | 补丁未应用；宽度 <1024 且 `narrowExpanded=false` |
| 对话轮次导航轨不显示 | 窗口是否最大化、聊天区宽度 | 聊天区容器宽度 ≤900px；DSH 的 `@container` 会隐藏它 |
| 侧边栏有图标但没有工作区 | 浏览器控制台 / workspace bundle | 又打了 workspace 补丁，`deriveGroups` 抛异常 |
| 历史对话不显示 | 是否有当前会话 | 当前工作区未展开；空白落地页没有当前会话时不会自动展开 |
| 发送消息提示会话被占用 | 运行中的 DSH 实例 | 两个进程共享 DSH_HOME；关掉一个或新建会话 |
| 关窗后端口不释放 | 进程树、`taskkill` | Edge 进程模型变化；启动器未收到 `exit` |
| 更新一直 deferred | `update.log` 中的 PID | 有 DSH 在运行；关闭窗口后再等下一次检查 |
| 关窗后立刻重开，窗口迟迟不出现 | `%TEMP%\dsh-web-launcher.log` 的 `update in progress` / `update lock released` | 正常：更新进行中，launcher 等 `update.lock` 消失后才启动 DSH（最多 5 分钟）；锁超过 15 分钟或属主 pid 不存在会被忽略 |
| 更新报 `EBADENGINE` | `node -v`、npm engines | Node 低于目标通道要求 |
| 更新后侧边栏回退 | `ui-patch.log` | 补丁锚点变化；按第 6.3 节适配 |
| 黑框一闪 | 入口/子进程 | 入口不是 wscript 或子进程未隐藏 |

---

## 9. Agent 交接协议

后续大模型接手时，按这个顺序工作：

1. **先读**：本文件 → `README.md` → `AGENTS.md`。
2. **先查**：`node -v`、`dsh --version`、目标通道版本、`engines.node`、运行中实例、端口占用。
3. **先跑**：`verify-launcher.ps1`，不要凭印象判断。
4. **最小改动**：一次只改一个兼容面；不要重写启动器。
5. **保护现状**：
   - 改 bundle 前备份；
   - 读写必须 UTF-8；
   - 改完 `node --check`；
   - DSH 运行时绝不安装/替换包。
6. **验证**：跑完第 7 节冒烟测试；记录版本矩阵。
7. **报告**：说明改了什么、为什么、验证结果、如何回滚。
8. **不要**：
   - 不要为了“让历史显示”去改 workspace 客户端；
   - 不要恢复 `--port 0`；
   - 不要把 token 写进日志；
   - 不要在未验证时自动更新 next；
   - 不要删除用户的 profile、会话或凭据。

---

## 10. 版本矩阵与变更记录

| 日期 | DSH | Node | 启动器变更 | 结果 |
|---|---|---|---|---|
| 2026-11-14 | 0.2.1-rc.5 | 24.18.1 | 初始安装，固定 3081，token 日志脱敏 | 通过 |
| 2026-11-20 | 0.2.2-rc.5 | 24.18.1 | 自动更新到 latest | 通过 |
| 2026-11-22 | 0.2.2-rc.5 | 24.18.1 | 窄屏侧边栏默认展开补丁 | 通过 |
| 2026-11-23 | 0.2.3-alpha.2 | 24.22.3 | 切 alpha；Node 升级；关窗后更新；撤销错误的 workspace 补丁 | 通过 |
| 2026-11-23 | 0.2.3-alpha.2 | 24.22.3 | Edge 启动参数加 `--start-maximized`，保证对话轮次导航轨可见 | 通过 |
| 2026-12-13 | 0.3.0-alpha.1 | 24.22.3 | 切 next 通道（目标 0.3.0-rc.1）；UI 补丁锚点适配 0.3.0 的 `rightbar:widths.rightbar`；自检锚点同步 | 通过 |
| 2026-12-14 | 0.3.0-rc.1 | 24.22.3 | 压缩后端 preset 补丁接入自动更新（版本戳 + 更新后/过期时自动重建）；自检新增 compaction 三项 | 通过 |
| 2026-12-14 | 0.3.0-rc.1 | 24.22.3 | 兼容性闸门：更新前评估插件版本声明，block/allow-disable/ignore 策略 + 决策文件 + 每日评估闭环；0.4.0 拦截/自愈/降级演练通过 | 通过 |
| 2026-12-15 | 0.3.0-rc.1 | 24.22.3 | 更新器错误诊断修复：原生命令统一走 `Invoke-NativeCapture`（PS 5.1 下 stderr 不再提前终止，npm ETARGET 的 notarget 细节可入日志）；失败日志带耗时；CheckOnly 冒烟通过 | 通过 |
| 2026-12-15 | 0.3.0-rc.1 | 24.22.3 | 关窗后立即重开的 EBUSY 竞态防护：updater 安装期间写 `update.lock`（pid+startedAt），`launcher.cjs` 启动时若锁存活则每秒轮询等其消失（上限 5 分钟，15 分钟以上或 pid 已死的锁视为陈旧并忽略） | 通过（单测） |
| 2026-12-15 | 0.3.0-rc.2 | 24.22.3 | 闸门评估器对齐 loader 语义：`semver.satisfies(..., { includePrerelease: true })`（`*` 接受 0.3.0-rc.2，修复对 cost-meter 1.9.117 的 false-block）；peer 的 `workspace:*`/`workspace:^`/`workspace:~` 按运行版本处理；新增回归测试 `check-engines.test.mjs` | 通过（12 用例） |
| 2026-12-15 | 0.3.0-rc.2 | 24.22.3 | registry 插件自动更新接入 updater：`update-plugins.ps1` + `plan-plugin-updates.mjs` + `plugin-update-policy.json`（dsh-cost-meter / dshmarket = auto）；`dsh plugin add --save-exact` 安装、备份+回滚、保持启用状态；隔离 DSH_HOME 实测 dshmarket 1.88.1→1.88.2，bundles 未被改 | 通过 |
| 2026-12-26 | 0.3.0-rc.5 | 24.22.3 | `newest` 动态版本选择：新增 `resolve-dsh-release.mjs` + 15 项单测；计划任务/关窗钩子统一走 `resolve-dsh-release.mjs`；`newest` 取全 dist-tags 最高 semver；安装改为解析出的确切版本；动态校验目标 `engines.node`；自检与状态面板接入 | 通过（15 用例；CheckOnly 解析 `0.4.0-alpha.1`，Node 满足，闸门干跑按预期拦 3 个自制插件，未安装） |
| 2026-12-26 | 0.4.0-alpha.1 | 24.22.3 | 放宽三个自制插件 `engines.dsh` 并保留 0.3.x；compaction 生成器显式写 `retainTail: true`；`newest` 自动更新成功（闸门 clear、UI 补丁 ensured、compaction regenerated 到 alpha.1、dsh-cost-meter 1.9.126→1.9.127） | 通过（verify P32 WARN0 FAIL0；reportkit 18/18；compaction 13/13、alpha.1 依赖树复测） |
| 2026-12-26 | 0.4.0-alpha.2 | 24.22.3 | `newest` 更新到 alpha.2；UI 补丁 ensured；compaction patch 重建；插件检查时 dsh-cost-meter 已为 1.9.130 | 更新成功；随后发现 peak-valley 1.2.6 因 timer→std:timer 迁移处于 pending |
| 2026-12-27 | 0.4.0-alpha.2 | 24.22.3 | peak-valley 1.2.7 注入 `std:timer`；兼容策略与日检清单改为实际 profile 对象（compaction-custom 未装、dsh-live-compact 启用）；插件更新器新增 GitHub stable+镜像+校验和来源，隔离 DSH_HOME 实测 1.3.1→1.3.2 | 通过（peak-valley active；规划器回归测试；隔离升级恢复 bundle 列表） |
| 2026-12-27 | 0.4.0-alpha.2 | 24.22.3 | 插件更新改为自动发现所有已启用非官方 profile 依赖；registry/GitHub 从新到旧选择最高兼容稳定版；禁用、本地 link、未信任 URL 仅报告；闸门接入同目标插件预检计划，可自动救援的 blocker 标记 AUTO-READY | 通过（verify-launcher PASS=34；planner 回归含自动发现/稳定版回退/禁用与信任边界；compat gate update-rescue 测试全过） |
| 2026-12-27 | 0.4.0-rc.1 | 24.22.3 | `newest` 自动更新到 rc.1；UI 补丁、compaction 补丁重建成功；已启用插件自动更新到 cost-meter 1.9.133、live-compact 1.3.3、dshmarket 1.89.1 | 通过（verify P34；rc.1 无独立指引目录，alpha.3 仅类型声明变化） |
| 2026-12-28 | 0.4.0-rc.1 | 24.22.3 | 用户确认后把已启用 dshmarket 从 `ignore` 改为 `block`；同步 CORE-BIBLE、运行手册与每日任务为实际 profile 清单 | 通过（verify-launcher PASS=34 WARN=0 FAIL=0；闸门干跑 clear；活体 prompt 已更新并导出） |
| 2027-01-01 | 0.4.0-rc.1 → 0.4.1-alpha.2 | 24.22.3 | 修复 `update-dsh.ps1` 预检计划传递：顶层不再误用 `Sync-CompactionPreset` 函数局部的 `$node`，统一使用已解析的 `$nodeCommand`；缺少 planner/policy 时显式 WARN；新增 `update-dsh-preplan.test.mjs` 回归测试 | 通过（回归 2/2；verify-launcher 增加预检 wiring 检查；真实计划与闸门手动验证 clear，等待下一次 DSH 关闭触发实际更新） |
| 2027-01-01 | 0.4.0-rc.1 → 0.4.1-alpha.2 | 24.22.3 | 真实更新确认预检修复生效（`plugin update preplan: 3 compatible update(s)`、AUTO-READY、gate clear、清除过期决策）；UI 补丁 ensured；cost-meter 更新到 1.9.155、dshmarket 更新到 1.89.4；compaction 补丁重建 exit 1（`preset-cordis` 已移除）；dsh-live-compact 更新失败并回滚（headless profile 仍锁 1.3.1，DSH 1.3.1 兼容性预检拒绝） | 部分成功：DSH 已升级；两个后置步骤失败，已记录为 `updaterIssues` |
| 2027-01-02 | 0.4.1-alpha.2 | 24.22.3 | compaction 逻辑改到 1.1.2：生成器/检查器动态发现带 shipped compaction 行的 preset，不再硬编码 5 个；为 web/headless 均安装作者官方 dsh-live-compact 1.4.3（1.4.3 镜像哈希 `708290829aef5457501401d5c93ddbaf8efecc2bf8eb86e92962382c6e13543f`）并恢复 bundle 选择；未使用版本豁免 | 待最终重启：当前 DSH 进程仍持有旧插件内存快照，磁盘 profile 已是 1.4.3；compaction 重建与 4-preset 校验通过 |
| 2027-01-02 | 0.4.1-alpha.2 | 24.22.3 | 查明 `dsh plugin add` 持续报 `dsh-live-compact@1.3.1` 的真实来源：全局 npm `%APPDATA%\npm\node_modules\dsh-live-compact` 仍为旧版，且 headless profile 也锁旧版；将全局包用官方 npm 更新到 1.4.4，并通过正常 `dsh plugin add` 把 web/headless 从 1.4.3 更新到 1.4.4，DSH 插件预检警告消失 | 磁盘和 DSH CLI 通过；当前 DSH 进程仍持有旧清单，需关闭重启后确认 `compaction-spine` active |
| 2027-01-02 | 0.4.1-alpha.2 | 24.22.3 | 用户批准纳入后：planner 新增 `--global-npm`，policy 的 `globalNpm:true` 纳入全局 npm 副本；新增 `update-global-plugins.ps1`（复用官方来源/兼容选择、安装后核版本、失败恢复）；`update-dsh.ps1` 先更新全局副本，再依次更新所有 profile（web 最后）；新增两项全局规划回归测试 | 通过（planner 全部测试；update-dsh -CheckOnly 列出 global dsh-live-compact up-to-date 1.4.4，profile desktop/headless/web 全部覆盖） |
| 2027-01-02 | 0.4.1-alpha.2 | 24.22.3 | 用户重启 DSH 后确认 `compaction-spine`（dsh-live-compact 1.4.4）`fiberPhase=active`；校准文档并登记新快照 `20270102-104535-0.4.1-alpha.2.json` | 通过（plugin_manager active；verify-launcher PASS=35；verify-all FAIL=0 WARN=0） |

追加规则：每次升级/补丁变更新增一行；失败也记录，不要只留成功记录。

---

## 11. 回滚

回退 DSH 到稳定通道（先手动装 `latest`，并把 `update-dsh.vbs` 的 `-Channel newest`
改为 `-Channel latest`；只固定 `next`/`alpha` 也可以这样改）：

```powershell
npm install -g @deepseek-ai/dsh@latest --no-fund --no-audit
```

不要在回退时保留 `newest`：它下一次又会选择当前全通道最高版本。

压缩后端插件：在 plugin_manager 里 disable/remove `@local/dsh-compaction-custom`
即可整体回退到官方压缩；更新器的同步钩子发现插件目录不存在会自动跳过。

兼容性闸门：把 `compat-gate.ps1` 改名（如 `compat-gate.ps1.off`）即可让更新器
跳过闸门恢复旧行为；或把 `compat-policy.json` 的 default 改成 `allow-disable`
让所有插件降级放行。决策文件 `update-blocked.json` 可直接删除。

回退单个客户端 bundle：

1. 从 npm tarball 取对应版本的原文件；
2. 覆盖 `lib/client.js`；
3. `node --check`；
4. 重启 DSH 窗口。

回退启动器本身：

- 删除/恢复 `launcher.cjs`、`update-dsh.ps1`、`patch-dsh-ui.ps1` 的备份；
- 不要删除 `launcher.config.json` 中的固定端口配置，除非同时确认 localStorage 影响。

---

## 12. 常用命令

```powershell
# 版本
node -v
dsh --version
node "$env:LOCALAPPDATA\DSH Win Quick Launcher\resolve-dsh-release.mjs" --channel newest

# 固定通道 / 解析器回归测试
node "$env:LOCALAPPDATA\DSH Win Quick Launcher\resolve-dsh-release.mjs" --channel next
node "$env:LOCALAPPDATA\DSH Win Quick Launcher\resolve-dsh-release.test.mjs"
node "$env:LOCALAPPDATA\DSH Win Quick Launcher\plan-plugin-updates.test.mjs"
node "$env:LOCALAPPDATA\DSH Win Quick Launcher\compat-gate.test.mjs"

# 运行中的 DSH
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -match '@deepseek-ai[\\/]dsh[\\/]lib[\\/]bin\.js' } |
  Select-Object ProcessId, CreationDate, CommandLine

# 端口
Get-NetTCPConnection -LocalPort 3081 -State Listen

# 自检
pwsh -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\DSH Win Quick Launcher\verify-launcher.ps1"

# 只检查当前 newest 目标
pwsh -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\DSH Win Quick Launcher\update-dsh.ps1" -CheckOnly -Channel newest

# 手动更新 newest（必须先关闭所有 DSH；仍经过闸门）
pwsh -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\DSH Win Quick Launcher\update-dsh.ps1" -Channel newest

# 压缩 preset 补丁：手动重建 / 校验
cd %DSH_FINANCE%\dsh-compaction-custom
node build-preset-patch.mjs
node check-patch.mjs

# 兼容性闸门：干跑 / 复核被拦目标
cd "$env:LOCALAPPDATA\DSH Win Quick Launcher"
powershell -ExecutionPolicy Bypass -File compat-gate.ps1 -TargetVersion 0.4.0 -ReportOnly

# 计划任务
schtasks /Query /TN "DSH Harness Auto Update" /V /FO LIST
```
