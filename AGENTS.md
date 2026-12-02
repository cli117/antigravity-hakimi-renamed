# AGENTS.md — `antigravity-hakimi-renamed` (`hajimi.app`)

面向在本仓库工作的 AI Agent 与开发者的约束与工程指南。

---

## 1. 项目概述

- **运行环境**：macOS Apple Silicon (`arm64`)，Node.js `>=22.4.0`（`agy` CLI 地区解锁同时支持 Linux `x86-64` / `arm64`）。
- **核心机制**：默认从官方更新源拉取/复用单槽位缓存最新 Antigravity（或通过 `--local` / `--from` 读取本地只读 `/Applications/Antigravity.app` / `.orig`），构建独立增强版桌面客户端 `/Applications/hajimi.app`。
- 中文界面显示「哈基米」，英文界面显示「Hajimi」。macOS 通过应用包中的 `InfoPlist.strings` 本地化名称，磁盘路径使用 `/Applications/hajimi.app`。
- **多开与数据隔离**：重写 `CFBundleIdentifier` 为 `com.hajimi.meow`、`CFBundleName` 和 `CFBundleExecutable` 为 `Hajimi`、未本地化的 `CFBundleDisplayName` 与磁盘包名一致为 `hajimi`、URL Scheme 为 `hajimi://`，重命名主可执行文件为 `Contents/MacOS/Hajimi`（官方 `dist/nodeWrapper.js` 按主进程可执行文件名查找 `Hajimi Helper.app`）并重命名/本地重签全部嵌套 `Contents/Frameworks/Hajimi Helper*.app` 子进程包，同步更新 `app.asar/package.json` 的 `description` 为 `Hajimi - Meow-Powered Agentic Desktop Application`（保留 `name`/`productName` 以维持 `~/.hajimi/antigravity` 结构），并在 `app.asar/dist/main.js` 入口（`requestSingleInstanceLock()` 之前）将 Electron `userData` / 日志目录隔离到 `~/Library/Application Support/Hajimi`，默认将数据根目录重定向至 `~/.hajimi`，支持与上游客户端 `/Applications/哈基米.app` 并行多开；macOS 钥匙串活动登录槽位 `("gemini", "antigravity")` 仍与原版共用。

---

## 2. 硬性安全与工程红线（不可违背）

1. **严禁修改官方原版应用**
   - 任何时候都**不得**写入、修补、替换、关闭或重签名 `/Applications/Antigravity.app`、`/Applications/Antigravity.app.orig` 或指向它们的符号链接。
   - 所有写入/删除/签名/冷重启目标路径必须通过 `payload/dist/asar-engine.js` 中的 `assertNotOfficialAntigravityApp()`（以及 `meter-account-cold-helper.js`、`hajimi-upgrade-helper.js` 中的 `isOfficialAntigravityBundle()`）守卫。
2. **禁止在 Agent 会话内自动杀掉或重启运行中的客户端**
   - 若 Agent 正运行在 `/Applications/hajimi.app` 或上游客户端 `/Applications/哈基米.app` 内，**禁止**主动执行裸命令 `bash ./build-hajimi.sh`（默认会覆盖并自动打开或重启目标 `hajimi.app`）、`set-hajimi-icon.sh --restart`，或手工 `kill`/`pkill` 宿主进程或 `language_server`（会导致当前宿主进程与对话直接中断）；仅在用户明确要求立刻重启时例外。
   - 会话内验证优先使用 `npm test`、`npm run doctor`，或 `bash ./build-hajimi.sh --stage-only`（默认同正式版走官方最新且只读复用缓存；离线可加 `--local`，仅在 `/tmp` 构建并校验签名，不动 `/Applications` 与用户配置目录）。
3. **禁止直接手改渲染层编译产物**
   - `payload/dist/meter-renderer.js` 是由 `src/renderer/*` 编译生成的单文件产物。所有 UI / 前端逻辑修改必须改在 `src/renderer/` 下，并运行 `npm run build:renderer`（`npm test` 的 `pretest` 钩子也会自动执行）。
4. **禁止重新引入已裁剪功能符号（`EXCLUDED_SYMBOLS`）**
   - `test/asar-and-pruning.test.js` 会扫描 `payload/dist/*.js` 与 `src/renderer/*` 的全文（包括注释）。**绝对不要**重新引入任何已在 `EXCLUDED_SYMBOLS` 中列出的标识符（范围覆盖：免 TUN 代理、一键开 CLI 按钮、旧版上游 GitHub 更新器符号、提示词精简档位、自动中文会话/章节标题提示词补丁、API 参考计价/汇率/订阅费用统计，以及上下文窗口二进制补丁与外发请求拦截相关符号；哈基米双源自动升级器须统一使用独立的 `hajimi-upgrade` 命名空间）。
5. **严禁修改提示词或注入任何外发请求拦截钩子**
   - 任何与官方默认不一致的 Prompt（主 Agent System Prompt、子代理提示词、工具定义、标题生成提示词）以及对发往后端请求载荷的拦截改写均存在高账号风控风险。
   - **绝对禁止**在 `language_server`、`agy` CLI 二进制、`app.asar` 主进程/预加载脚本或渲染层中修改提示词字符串，或挂接 `fetch` / `WebSocket` / `XMLHttpRequest` / `__JETSKI_LS_CLIENT_DECORATOR__` 外发请求拦截器（`test/asar-and-pruning.test.js` 对此有强制单测校验）。
   - 桌面端汉化运行时（`payload/dist/i18n/i18n-runtime.js`）与 Markdown `remark-gfm` 单波浪线修复预加载钩子（`buildMarkdownMainWorldPatchScript`）必须严格限定于本地 Electron 界面渲染，不得触碰提示词或外发网络请求。

---

## 3. 常用开发、构建与诊断命令

```bash
# 编译渲染层 src/renderer/* -> payload/dist/meter-renderer.js
npm run build:renderer

# 自动重新编译渲染层并运行全部单元测试
npm test

# 只读健康诊断（官方包隔离、版本同步、ASAR 摘要、codesign、补丁、进程与 agy CLI）
npm run doctor
# 支持参数：node scripts/doctor.js --json --allow-missing

# 安全沙盒构建验证（仅在 /tmp 目录构建并执行 codesign --verify --strict，不改 /Applications 与用户目录）
bash ./build-hajimi.sh --stage-only
bash ./build-hajimi.sh --stage-only --local

# 构建并安装到 /Applications/hajimi.app（由用户在独立终端按需执行）
# 默认一步到位：拉取/复用官方最新 + 覆盖安装 + 解锁本机 agy CLI + 自动打开/重启
bash ./build-hajimi.sh
bash ./build-hajimi.sh --local --no-restart

# 仅对已构建的 hajimi.app 秒级更换图标或还原默认图标
bash ./set-hajimi-icon.sh <img_path|--restore> [--raw-icon] [--restart]

# 单独对本机 agy CLI 执行地区解锁
npm run unlock:cli
```

---

## 4. 仓库结构与核心模块

- `build-hajimi.sh`：主构建脚本（默认拉取/复用官方最新签名版并共享单槽位 `clean-base` 缓存、断网回退本机源、可选图标处理、`language_server` 地区解锁与 7 字节 `--home-dir` 重定向（默认 `.hajimi`）、ASAR 重打包（含 `package.json` `description` 更新）、重写 `Info.plist` 独立标识（`com.hajimi.meow` / `Hajimi` / `hajimi://`）、重命名主可执行文件 `Contents/MacOS/Hajimi` 与嵌套 `Contents/Frameworks/Hajimi Helper*.app`、`Contents/Resources/hajimi-build-meta.json` 写入、`ElectronAsarIntegrity` 同步、inode 刷新、按 `language_server -> Hajimi Helper*.app -> hajimi.app` 顺序持久化 `codesign` 签名、默认覆盖与自动重启/打开及 best-effort CLI 解锁；支持 `--stage-only` / `--local` / `--home-dir` / `--no-restart` / `--no-cli` / `--no-overwrite` / `--sign-identity` / `--adhoc` 并兼容旧参数）。
- `set-hajimi-icon.sh`：针对已存在 `/Applications/hajimi.app` 原位替换 `Contents/Resources/icon.icns` 与 `app.asar/icon.png` 并刷新完整性与签名的轻量脚本。
- `scripts/`：
  - `build-renderer.js`：将 `src/renderer/` 各源文件拼装编译为 `payload/dist/meter-renderer.js`。
  - `pack-hajimi-asar.js` / `replace-asar-icon.js`：委托 `payload/dist/hajimi-asar-packer.js` 解包官方 `app.asar`、清理遗留注入、写入 4 处 `dist/utils.js` 钩子、`dist/preload.js`（含 Context Meter、Markdown `remark-gfm` `singleTilde: false` 修复与简体中文注入）、`dist/paths.js` 与 `dist/languageServer.js`（`--gemini_dir`）主目录重定向钩子、`dist/main.js` Electron `userData`/日志与 `hajimi://` 协议隔离钩子、Remote SSH 钩子（`dist/remote/bootstrapScript.js`、`dist/remote/remoteManager.js`）及 `dist/updater.js` 模块边界接管包装，支持替换内置 `icon.png`，并输出 Header SHA-256。
  - `build-macos-icon.js`：本地图片转换为 macOS `.icns` 与 `512x512` Dock PNG（默认按透明边缘自适应裁剪 + 圆角遮罩）。
  - `region-unlock.js` / `cli-unlock.js` / `doctor.js`：账号地区解锁与 `--home-dir` 补丁 CLI、`agy` CLI 地区解锁与 `--home-dir` 补丁 CLI、只读健康诊断工具（含 `hajimi_updater`、`hajimi_home_dir`、`hajimi_coexistence`（Bundle ID / `Hajimi` / `Hajimi Helper*.app` / `userData` / `hajimi://`）、嵌套 Helper 严格验签与语义化 `hajimiAhead` 版本同步核查）。
  - `lib/target-app-lifecycle.sh`：`build-hajimi.sh` 与 `set-hajimi-icon.sh` 共用的目标 `.app` 进程探测与零存活退出屏障。
- `payload/dist/`：
  - `asar-engine.js`：纯 Node ASAR 读写引擎、`computeAsarHeaderSha256()`、`getHajimiAppPath()`、`assertNotOfficialAntigravityApp()`，以及独立标识/路径常量（`DEFAULT_APP_NAME`、`DEFAULT_EXECUTABLE_NAME`、`DEFAULT_BUNDLE_ID`、`DEFAULT_URL_SCHEME`、`DEFAULT_USER_DATA_DIR_NAME`、`DEFAULT_APP_DESCRIPTION`、`DEFAULT_HOME_DIR_NAME`、`resolveMainExecutablePath()`、`getDefaultUserDataDir()`、`resolveHomeDirName()`）。
  - `hajimi-asar-packer.js`：自包含 ASAR 打包器（以 Buffer 读写内置载荷以兼容 Electron 虚拟 `app.asar` 自举、注入 Markdown `singleTilde` 修复、`dist/paths.js`/`dist/languageServer.js` 主目录重定向与 `dist/main.js` `userData`/协议隔离并校验 `markdownFixReady`/`homeDirReady`/`userDataReady`、更新 `package.json` `description`、包装接管 `dist/updater.js` 并保留 `dist/updater.orig.js`）。
  - `hajimi-builder.js`：官方 `app-update.yml`/`latest-arm64-mac.yml` 解析与白名单 HTTPS 拉取（兼容仅含 `version` 的极简清单及去 `x-app-version` 重拉）、`SHA-512` 与 Google Developer ID 代码签名校验、基于公开 `github.com` Web 端点（`commits/main.atom` + Git Smart HTTP `info/refs` 兜底、Atom 快路径与 `maxBytes` 受限 `compare/*.patch` 双向祖先探测，零 `api.github.com` 调用）的 `main` 提交对比与 tarball 拉取、`hajimi-build-meta.json`（含 `homeDirName` 持久化继承）读写、`updateInfoPlistIntegrity()` 独立标识重写、`rebrandMainExecutable()` 主可执行文件重命名与 inode 刷新、`rebrandHelperBundles()` 嵌套 `Hajimi Helper*.app` 重命名、APFS 沙盒试构建（`ELECTRON_RUN_AS_NODE=1`）及启动 Orphan GC。
  - `hajimi-codesign.js`：共享 macOS 持久化代码签名身份管理器，负责签名元数据解析、按优先级解析签名身份（`--adhoc` / 显式身份 / 继承现有非 Google 持久证书 / 本机默认证书 `Hajimi Local Codesign` / 首次交互式自动建证与优雅回退）、防静默降级保护，以及按 `language_server -> helperTargets (Hajimi Helper*.app) -> outer .app` 顺序的统一签名与严格校验（打包进 `app.asar` 供 CLI 与应用内自更新/换图标共用）。
  - `hajimi-icon-manager.js`：自包含 macOS 图标转换、实时预览渲染（支持圆角遮罩切换）、ASAR `icon.png` 替换、默认图标自动快照与多源还原（只读官方包 → 单槽 `clean-base` 缓存 → 本地快照）、APFS CoW 沙盒校验及复用的脱离式冷替换编排（`scripts/build-macos-icon.js` 与 `scripts/replace-asar-icon.js` 均委托于本模块）。
  - `hajimi-updater.js`：双源静默检测与沙盒试构建状态机、不兼容版本跳过与仅哈基米升级回退（缺少官方底包 URL 时去 `x-app-version` 重拉完整清单）、`dist/updater.js` 接管桥接及 macOS 菜单栏更新项同步。
  - `hajimi-upgrade-helper.js`：零外部依赖的脱离式冷替换工作进程（仅用 Node 内置模块），负责官方包守卫、零存活退出屏障、`SingletonLock` 清理（默认 `~/Library/Application Support/Hajimi`）、同盘 APFS 原子替换（`.prev` 失败自动回滚）、单槽位 `clean-base` 缓存晋升与干净环境 `open -n` 拉起（同时服务于双源自更新与应用内换图标，通过 `job.resultPath` 隔离结果回执）。
  - `binary-utils.js`：公共 Go `.gopclntab` 符号定位、ARM64 `ValidateAndOnboardAccount` 分析，以及 ARM64 `adrp+add` / x86-64 RIP-relative `lea` 的 7 字节主目录位点分析与补丁工具（4 处核心锚点 + 4 处沙盒策略锚点，零提示词触碰）。
  - `modular-installer.js` / `modules-config.js`：`app.asar` 注入代码生成（含 Markdown `remark-gfm` `singleTilde: false` 预加载钩子 `generateMarkdownPreloadCode`、`dist/paths.js`/`dist/languageServer.js` 主目录钩子、`dist/main.js` `userData`/协议隔离钩子）与状态目录持久化工具（含默认指向 `Hajimi` 的 `getDefaultUserDataDir()`/`cleanupStaleSingletonLock()`、`inspectDiskModules()` 的 `markdownFixReady`/`homeDirReady`/`userDataReady` 与语义化 `checkAppVersionSync()`）。
  - `meter-region-unlock.js`：自适应 Mach-O `__TEXT` + Go `.gopclntab`（`0xFFFFFFF1` / `0xFFFFFFF0`）符号解析器，定位 `authclient.ValidateAndOnboardAccount` 修补 `"free-tier"` 分支，并同步执行 7 字节主目录位点分析与补丁。
  - `meter-cli-unlock.js`（与 `unlock/agy-cli/agy-patch.py`）：macOS ARM64 Mach-O 与 Linux ELF64（`x86-64` PIE & `arm64`）`agy` CLI 自适应地区解锁与 7 字节 `--home-dir`（默认 `.hajimi`）补丁（缺位点时 fail-closed）。
  - `meter-enhance.js`：仅限 `hajimi.app` 副本的后台 `language_server` 进程检测与重启辅助模块。
  - `meter-ssh.js`：Remote SSH 远端 Linux ELF64（`x86-64` & `arm64`，含 PIE `.rela.dyn` `firstmoduledata` 解析）自适应地区解锁、`bootstrapScript.js` POSIX `sh` 装饰器、远端会话内存注册表及 Electron `session.fetch` 代理通道。
  - `meter-account-cold-helper.js`：零外部依赖的脱离式冷切账号工作进程与公共钥匙串原语（仅用 Node 内置模块），负责零存活退出屏障、`SingletonLock` 清理、钥匙串原子换盘、账号局部残留清理、已保存账号引导状态还原、钥匙串身份/档位解析（区分 `Google AI Ultra 5x` / `20x`，以凭据内嵌身份为准防跨号覆盖）与干净环境 `open -n` 拉起。
  - `meter-account-switcher.js`：macOS 钥匙串多账号冷切换编排器（仅元数据探测 Vault 存在性、`keychainLiveMismatch` 错配检测与活动账号档位同步、`agy` CLI 并发拦截、释放并拉起独立 helper、账号快照保存/改名/删除）。
  - `meter-main.js` / `meter-shell-runner.js` / `local-api.js` / `meter-collector.js` / `meter-core.js` / `meter-storage.js`：主进程 IPC（严格区分本机与 SSH 窗口，含 `context-meter:fork-session` 会话 Fork 路由与 `[Fork]` 自动命名，以及本机 Shell 代码块流式执行、会话工作区 `cwd` 解析与独立终端脱离启动）、本地 API、Token 历史（`TOKEN_HISTORY_CACHE_TTL_MS = 60000` 与归档 `size+mtime` 缓存）与模型额度采集、套餐解析（按 `userTier.id` 区分 `Google AI Ultra 5x` / `20x`）、纯 Token 统计分析与历史存储。
  - `i18n/i18n-runtime.js` & `i18n/zh-CN.json`：桌面端界面全量简体中文运行时（仅作用于本地 Electron DOM，支持简体中文 / 英文切换）。
- `src/renderer/`：Context Meter 悬浮胶囊、顶栏布局与 `/compact` / `#btn-topbar-upgrade` 按钮、消息级 Time-Travel Fork 按钮与方案 A 交互（`message-fork.js`）、Shell 代码块一键 `▶ 运行` 按钮与内嵌输出抽屉（`code-block-runner.js`）、原生模型下拉显示/隐藏管理（`model-visibility.js`）、左下角模型额度/Effort/快捷键卡片、多账号冷切换浮层与未登录兜底胶囊、速率对比、纯 Token 热力图与设置面板源码（`template.html`、`styles.css`、`i18n.js`、`colors.js`、`topbar-layout.js`、`dropdown.js`、`model-switcher.js`、`model-quota.js`、`account-switcher.js`、`message-fork.js`、`code-block-runner.js`、`model-visibility.js`、`speed-panel.js`、`settings-panel.js`、`heatmap.js`、`main.js`）。
- `test/`：
  - `code-block-runner.test.js`：会话工作区 `cwd` 解析、重启宿主命令独立终端分流、相对路径脚本流式执行与进程组终止、`meter-main` 本地/SSH 窗口守卫，以及宿主 `div.code-block` 与 `<pre>` 渲染层挂载、幂等无 DOM 抖动和 `dispose` 清理测试。
  - `codesign.test.js`：持久化代码签名身份解析优先级、自动建证与取消清理、`--timestamp=none` 与外层/嵌套 `helperTargets` 无 `--options runtime`/`--deep` 及先签 Helper 后签外层红线、防静默降级保护、官方路径守卫与脚本参数校验测试。
  - `home-dir-patch.test.js`：7 字节 `--home-dir` 校验与 Mach-O/ASAR 重定向（`dist/paths.js`、`dist/languageServer.js`、`--gemini_dir`、`agy` CLI 缺位点 fail-closed）、`dist/main.js` `userData`/协议隔离注入与回环还原、`rebrandHelperBundles()` 嵌套 `Hajimi Helper*.app` 重命名与 `Info.plist` 更新、默认 `userData`（`Hajimi`）与 `doctor` `hajimi_home_dir`/`hajimi_coexistence` 校验测试。
  - `hajimi-updater.test.js`：脱离式冷替换 helper 零依赖与 `.prev` 自动回滚、单槽位缓存/Orphan GC、官方极简/完整 YAML 清单与去头重拉、`SHA-512`/Google 验签、零 `api.github.com` 的 GitHub Web 端点祖先判定（Atom / `info/refs` / `compare/*.patch`）、双源状态机与回退、`dist/updater.js` 接管、`checkAppVersionSync()` 三态语义化比较与渲染层 VM DOM 测试。
  - `icon-manager.test.js`：应用内换图标预览（圆角遮罩/原图直出/透明轮廓/`.icns`）、官方路径守卫、APFS 沙盒 `codesign --verify --strict`、多源恢复默认图标（官方包/自动快照/单槽 zip）、冷替换结果隔离与渲染层配置卡片/SSH 隐藏测试。
  - `account-switcher.test.js`：macOS 钥匙串冷切引擎、零 `-w` 元数据探测、`Google AI Ultra 5x`/`20x` 档位识别、跨账号身份错配防护（`keychainLiveMismatch` / Vault 防覆盖）、`agy` CLI 拦截、账号局部残留清理与引导状态还原、退出屏障、独立 helper 零依赖运行与官方包守卫测试。
  - `message-fork.test.js`：`buildForkConversationRequest`、`buildForkedConversationTitle`（`[Fork]`/`[Fork N]` 递增防叠前缀）、`handleForkSession` IPC（含 `ForkConversation` + `UpdateConversationAnnotations`）、回复操作栏按钮挂载与槽位对齐、React Fiber `stepIndex` 解析、方案 A 单击/Shift+点击/右键双项菜单、旁路提问/Battle/原生按钮/已清理轮次/运行中过滤与 `disposeMessageFork` 清理测试。
  - `arm64-patches.test.js`：Mach-O / `.gopclntab` / ARM64 地区解锁与官方路径守卫测试。
  - `asar-and-pruning.test.js`：语法校验、裁剪符号与零外发请求拦截扫描、DOM 结构与顶栏不变量、Markdown `remark-gfm` 单波浪线修复、热力图惰性渲染与隐藏标签页暂停轮询校验、ASAR 打包/图标替换、官方路径守卫、`doctor` 与重启退出屏障测试。
  - `cli-linux-elf.test.js` / `cli-region-unlock.test.js`：Linux ELF64（`x86-64` PIE & `arm64`）与 Python3 `agy-patch.py` 一致性及 CLI 地区解锁契约测试。
  - `model-quota.test.js`：模型额度分桶解析、左下角侧栏停靠/折叠记忆、Effort 速切、快捷键持久化与轮次后 10 分钟冷却刷新测试。
  - `model-visibility.test.js`：原生模型下拉框 Show/Hide 编辑态、当前模型锁定、悬停/点击捕获拦截、空分组与重复分隔线折叠、自定义模型与 Best-of-N 边界、`modelNext`/`modelPrev` 过滤、隐藏模型直达预设保留及 `uiPreferences.hiddenModels` 全局跨重启持久化测试。
  - `ssh-remote.test.js`：Linux ELF64 Node + Python3 自适应地区解锁一致性、POSIX `sh -n` 校验、ASAR 往返注入与 SSH 远端采集器隔离测试。

---

## 5. 关键不变量与常见踩坑

1. **macOS 多账号冷切换安全与防串号约束**
   - `payload/dist/meter-account-cold-helper.js` 必须保持**零外部相对依赖**（仅 `require` Node 内置模块），确保从 `app.asar` 释放到 `runtime/cold-switch-helper.js` 后，无论由本机 `node` 还是 `ELECTRON_RUN_AS_NODE=1` 拉起均可独立执行。
   - **零明文落盘与防跨号覆盖**：钥匙串写入必须走 `/usr/bin/security -i` stdin 管道并经 `shellEscapeForSecurity()` 拦截控制字符；传给 helper 的任务 JSON、日志与 `account-profiles-hajimi-v1.json` 严禁写入任何 OAuth Token；状态刷新（`getAccountsStatus`）使用不带 `-w` 的 `find-generic-password` 探测 Vault 存在性。身份归属与 Vault 写入以钥匙串凭据内嵌邮箱为准，检测到 `keychainLiveMismatch` 时不得将陈旧 UI/归档元数据写入他人档位或覆盖 Vault。
   - **严格冷切与局部清理边界**：切号前拦截运行中的 `agy` CLI（含 `--app_data_dir antigravity-cli` 的 `language_server`）；必须在 `hajimi.app` 与子进程全部零存活后再换盘，清理当前主数据目录（默认 `~/.hajimi`）下的 `jetski-standalone-oauth-token`、`cache/antigravity-keyring-unavailable`、`~/Library/Application Support/Hajimi/credential-user-scope` 与 3 个缓存 Mendel 开关，并在切向已保存账号时同步写回目标账号的 `agy.onboarding.lastLoginUsername` / `lastLoginIsGcpTos`（避免重复弹出「开始前的最后一步...」引导窗）；**严禁**改动 `installation_id`、`antigravity_state.pbtxt`、共享对话库或 `Hajimi Safe Storage`。
   - **Remote SSH 远端只读 Vault 切号约束**：macOS 上 Remote SSH 窗口仅允许选择本机钥匙串 Vault 中已保存的账号（隐藏且 IPC 拒绝保存/新增/改名/删除等 Vault 变更操作），通过一次性内存凭据经 SSH stdin 在 `agy_stop` 后原子（`0600`）写入远端 `~/.gemini/jetski-standalone-oauth-token`、清理远端 `credential-user-scope` / `antigravity-keyring-unavailable`、注入 `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`、同步本机 `app_storage.ssh-<hostId>.json` 引导键并自动重启远端服务原地重连；严禁触碰本机活动凭据槽、严禁在远端 `agy` CLI 运行时停服，且绝不把本机账号回退泄露给 SSH 窗口。
2. **双源静默升级、原生更新器接管与磁盘防囤积约束**
   - `payload/dist/hajimi-upgrade-helper.js` 必须保持**零外部相对依赖**（仅 `require` Node 内置模块），释放到运行时目录后可脱离即将被替换的 `app.asar` 独立完成零存活退出屏障、`SingletonLock` 清理、同盘 APFS 原子替换（`.prev` 自动回滚）与干净环境 `open -n` 拉起；全程经 `isOfficialAntigravityBundle()` 守卫。
   - **仅成功才提示、零 `api.github.com` 限流与不降级开发版**：后台沙盒构建全套校验通过后才进入 `ready` 并点亮顶栏 `#btn-topbar-upgrade`；失败时顶栏保持安静，仅在设置面板写入失败诊断并记住不兼容版本直到 `main` 有新提交。判断哈基米更新须基于 `hajimi-build-meta.json` 与公开 `github.com` Web 端点（`commits/main.atom` + Git Smart HTTP `info/refs` 兜底、Atom 快路径及 `maxBytes` 受限 `compare/*.patch` 双向祖先探测，**严禁调用 `api.github.com`**），仅在 `ahead` 时触发；同时兼容官方仅含 `version` 的极简清单，在仅哈基米升级需要底包时自动去 `x-app-version` 重拉完整清单。
   - **磁盘防囤积与 Orphan GC**：官方干净 `Antigravity.zip` 严格保持单槽位缓存（仅保留与当前已安装版本匹配的一份，并避免与 `~/Library/Caches/com.google.antigravity/` 重复留存）；哈基米源码 tarball 与失败 staging 立即 `rm -rf`，原子替换成功后立刻删除 `.prev`；每次启动执行 Orphan GC 清扫残留。
   - **原生更新器接管与版本同步**：`dist/updater.js` 模块边界包装接管后保持原生 `updater:state-changed` 为 `idle`（彻底禁用 Squirrel.Mac 验签冲突）；Remote SSH 窗口必须隐藏入口并拒绝所有升级与换图标 IPC；`checkAppVersionSync()` 采用语义化版本比较，当 `hajimiVersion > officialVersion` 时返回 `outdated: false, hajimiAhead: true`。
3. **渲染层模板、性能与交互约束（均受自动化单测强制校验）**
   - `src/renderer/template.html` 中 `<div` 与 `</div>` 数量必须**严格相等**。
   - 一级顶栏快捷按钮（`#btn-topbar-compact`）必须保持**纯图标（仅含 `<svg>`），可见文本必须为空**，说明文案仅通过 `aria-label` / `data-tip` 悬停展示；`src/renderer/topbar-layout.js` 的 `ResizeObserver` / `MutationObserver` 须持续观测 `rightGroup`（`pane-titlebar-toolbar`）并计入 `#btn-topbar-upgrade` 宽度。
   - `#ag-model-quota-host` 与 `#ag-accounts-host` 均为独立 Shadow DOM 宿主，不得嵌套在顶栏 `#ag-context-meter` 内部；左下角额度卡片停靠在左侧栏导航内「设置」页脚正上方。
   - **轻量采集与纯 Token 统计**：本项目只统计**纯 Token 用量**，不新增任何金额/计价估算逻辑；历史看板 52 周热力图保持惰性渲染（`#panel-tokens` 隐藏时仅置脏标记不构建 DOM），`restoreSettingsFromHost()` 仅在启动时调用一次，空闲同步保持 120s 节流且在 `document.hidden === true` 时暂停，采集端保持 `TOKEN_HISTORY_CACHE_TTL_MS = 60000` 与归档 `size+mtime` 缓存。
   - **消息级 Fork、Shell 代码块一键运行与 Markdown 修复边界**：`src/renderer/message-fork.js` 仅在非 `/btw` 旁路提问、非 Battle 模式且无原生 Fork 按钮的 `[data-testid="cascade-system-message-toolbar"]` 按钮组紧邻「复制」挂载（不向侧边栏注入按钮），通过宿主 React Fiber 读取该轮精确 `stepIndex`（历史轮次步号未确认时绝不误退回 `-1`），经 `context-meter:fork-session` 调用本地 `ForkConversation` / `UpdateConversationAnnotations`（兼容本机与 SSH 窗口，单击当前工作区、`Shift+点击` 新建 Worktree、右键双项菜单）；`src/renderer/code-block-runner.js` 仅在聊天区 Shell 代码块（宿主 `div.code-block` 卡片或 `<pre>`，标记 `translate="no"` 且严格跳过终端卡片、编辑器与非 Shell 块）挂载 `▶ 运行` 按钮，通过 `updateCodeRunButtonVisual` 脏检查与自变更过滤防止 `MutationObserver` 自激吞点击，单击直接经 `payload/dist/meter-shell-runner.js` 在解析出的会话工作区 `cwd` 下流式执行（重启宿主类命令或 `Shift+点击`/右键自动转独立 `.command` 终端启动），Remote SSH 窗口自动隐藏并在主进程 IPC 拒绝；Markdown `remark-gfm` `singleTilde: false` 预加载钩子仅作用于本地回环主框架（`top === self`），打包后由 `inspectDiskModules().markdownFixReady` 校验。
   - **原生模型显示/隐藏与快捷键联动边界**：`src/renderer/model-visibility.js` 仅在非 Best-of-N 的 `[data-testid="model-selector-panel"]` 注入控件且全部标记 `translate="no"`（保留原生标题文本节点，不触碰 `View Usage`、套餐锁定区与底部栏）；编辑态在捕获阶段拦截行点击与悬停事件以防误选或弹出 Thinking Effort 子菜单，当前激活模型始终展示且不可隐藏；`uiPreferences.hiddenModels` 全局共享，仅过滤下拉列表与 `switchHostModelStep`（`modelNext`/`modelPrev`）循环，`switchHostModelPreset` 直达预设保持可用。
4. **macOS Apple Silicon 签名、Inode 缓存与重启黑屏陷阱**
   - 替换/重打包 `app.asar` 后必须同步更新 `Info.plist` 中 `ElectronAsarIntegrity['Resources/app.asar'].hash`（由 `computeAsarHeaderSha256()` 计算），否则 Electron 启动会校验崩溃。
   - 签名参数与顺序不可混用：`Contents/Resources/bin/language_server` 需加 `--options runtime --entitlements`；嵌套 `Contents/Frameworks/Hajimi Helper*.app` 必须**在外层 `/Applications/hajimi.app` 之前**完成签名，且嵌套 Helper 与外层 `.app` **绝对不能**加 `--options runtime` 或 `--deep`（否则 Library Validation 会拒绝加载 Google 签名的 `Electron Framework`，且外层 `CodeResources` 无法正确封签 Helper）；使用非 ad-hoc 固定证书签名时必须加 `--timestamp=none` 避免 Apple TSA 拒绝或离线失败。
   - **持久化代码签名一致性与防静默降级**：所有 4 处签名入口（`build-hajimi.sh`、`hajimi-builder.js`、`set-hajimi-icon.sh`、`hajimi-icon-manager.js`）均须通过 `payload/dist/hajimi-codesign.js` 解析身份；仅 `build-hajimi.sh` 正式交互构建允许自动创建 `Hajimi Local Codesign`（`--stage-only`、应用内自更新与换图标只读探测），且当现有 `hajimi.app` 已使用固定证书但本机缺失该有效身份时，应用内自更新与换图标必须中止操作，禁止静默降级为 ad-hoc 导致 TCC 权限失效。
   - 修改 `Contents/MacOS/Hajimi` 或重签名前需先 `cp -p` + `mv -f` 刷新主可执行文件 inode（`rebrandMainExecutable()` 自动完成），避免 Apple Silicon 内核 `cs_blob` 缓存旧签名引发 `SIGKILL`。
   - 自动重启已运行 `.app` 时必须经过零存活退出屏障（主进程先行优雅 `SIGTERM` -> 全进程 `SIGTERM` -> 强制 `SIGKILL` + `cleanupStaleSingletonLock()`）后再用清理过环境变量的 `open -n "$APP"` 拉起，否则 `open` 会向濒死的旧 Electron 主进程发送 `activate` 导致空白黑屏窗口。
5. **Remote SSH 远端引导与窗口隔离约束**
   - `meter-ssh.js` 注入 `dist/remote/bootstrapScript.js` 的 POSIX `sh` 代码必须在 `set -u` 下安全运行，且**严禁向 stdout 打印任何内容**（否则会破坏 Antigravity 的 `parseBootstrapLine` 通信协议）；远端补丁日志统一写入 `$agy_datadir/hajimi-patch.log`，失败必须 fail-open 并写 `.hajimi_skip` 防止无限重启循环。
   - `meter-main.js` 与 `local-api.js` 必须通过 `windowBackends.remoteBackendOf` 严格区分本机窗口与 SSH 窗口：**禁止**让 SSH 窗口的 `127.0.0.1:<remotePort>` 写入 `local-api.setLastKnownOrigin()` 或被 `findOriginFromElectronWebContents()` 误选；`shouldInterceptWindowClose()` 必须对 SSH 窗口直接返回 `false`，避免关闭 SSH 窗口时被隐藏而无法触发 `disposeHost`。
6. **主目录 `~/.hajimi` 重定向与多开隔离约束**
   - `--home-dir <name>` 仅接受精确 7 字节 ASCII dotdir（`/^\.[A-Za-z0-9_-]{6}$/`，默认 `.hajimi`，支持 `.gemini` 回退），二进制补丁仅通过 Go `.gopclntab` 锚点函数定位 `adrp+add` / `lea` 引用（核心 + 沙盒位点，缺核心锚点时 CLI fail-closed），严禁触碰任何提示词字符串；构建后写入 `hajimi-build-meta.json` 并由应用内自更新自动继承。
   - `app.asar/dist/main.js` 注入必须在 `requestSingleInstanceLock()` 与 `electron-log/main` 之前将 Electron `userData` / 日志目录切换至 `~/Library/Application Support/Hajimi`（支持 `HAJIMI_USER_DATA_DIR` 覆盖），并将 `PROTOCOL` 重写为 `hajimi`；`local-api.js` 与各冷切换/冷更新 helper 均指向 `Hajimi`，不得回退读写 `Antigravity` 目录。
   - `rebrandMainExecutable()` 将主可执行文件 `Contents/MacOS/Antigravity` 重命名为 `Contents/MacOS/Hajimi`（刷新 inode 并更新 `CFBundleExecutable`），`rebrandHelperBundles()` 重命名 `Contents/Frameworks/Antigravity Helper*.app` 为 `Hajimi Helper*.app` 并同步更新其内部可执行文件与 `Info.plist`（Bundle ID 前缀 `com.hajimi.meow`）；生命周期脚本与脱离式冷切/冷更新 helper 同时兼容探测 `Hajimi` 与历史 `Antigravity` 主进程名；`app.asar/package.json` 仅更新 `description`，保留 `name`/`productName`（保证 `~/.hajimi/antigravity` 结构稳定）。

---

## 6. 上游同步规范（从 `antigravity-hakimi` 合并更新）

本仓库（`origin` → `cli117/antigravity-hakimi-renamed`）是上游 `upstream`（`cli117/antigravity-hakimi`）的 rebrand 衍生仓，长期在 `main` 上保留若干 rebrand 专属提交。

### 同步步骤（用户要求“同步 renamed / 同步上游 / 合并 hajimi 更新”时按此执行）

1. **前置检查**：确认本仓库位于 `main` 分支且工作区干净；确认 `upstream` remote 指向 `https://github.com/cli117/antigravity-hakimi.git`（若缺失则执行 `git remote add upstream https://github.com/cli117/antigravity-hakimi.git`）。如相邻 `../antigravity-hakimi` 有尚未推送到 `origin/main` 的新提交，先确认是否应推送上游后再同步。
2. **以 `merge` 合入上游**：
   ```bash
   git fetch upstream && git merge upstream/main
   ```
3. **冲突解决原则**：
   - 涉及本仓库 rebrand 差异的位置（默认产物路径 `/Applications/hajimi.app`、独立 Bundle ID `com.hajimi.meow` / 主程序与子进程名 `Hajimi` 及 `Hajimi Helper*.app` / URL Scheme `hajimi://` / `app.asar/package.json` 描述 / Electron `userData` 目录 `Hajimi`、默认数据根目录 `~/.hajimi` 与 `--home-dir <name>` 7 字节 dotdir 重定向及 `agy` CLI 联动、独立状态目录 `HajimiContextMeter`、图标、`package.json` 包名、`payload/dist/hajimi-builder.js` 的 `GITHUB_REPO`、`payload/dist/meter-core.js` 与 `src/renderer/main.js` 的仓库链接、`payload/dist/meter-account-cold-helper.js` 的独立账号池 `VAULT_KEYCHAIN_SERVICE` / `PROFILES_FILE_NAME` 及对应单测、README、本节文档等）**保留本仓库配置**；
   - 其余通用功能、修复与测试**完整采纳上游改动**；
   - 若合并涉及 `src/renderer/`，重新生成编译产物（`npm run build:renderer`）。
4. **校验并推送**：
   - 在本仓库运行 `npm test`。应用身份相关改动需校验中英文显示名、Bundle ID、`Hajimi` 主进程及嵌套 `Hajimi Helper*.app` 的名称与签名顺序；
   - 推送至本仓库远端：`git push origin main`。

### 同步红线

- **严禁对 `main` 执行 `git rebase upstream/main` + `git push --force`**：应用内自更新器（`payload/dist/hajimi-builder.js`）通过 `compare/<installedCommit>...<latestSha>.patch` 校验提交祖先关系，改写已推送的 `main` 历史会导致已安装用户被判为 `diverged` / `local_unpushed` 而无法接收更新。
- **严禁向 `upstream` 推送本仓库的 rebrand 提交**。
