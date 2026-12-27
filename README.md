# Canvas

**本地优先的 Windows 桌面 AI 图片创作画布**：把预设提示词、本地文件夹参考图和图片生成节点放到同一张无限画布上，生成结果自动落盘并成为图片节点；任意图片都可以一键送入 PhotoCraft 编辑，修改结果以**版本化子节点**回到画布，原图永不被覆盖。

> 本仓库按 [`plan.md`](./plan.md) 实现。经确认，桌面壳由计划中的 Tauri 2 + Rust 改为 **Electron 45 + TypeScript**（即 plan.md §3.2 给出的备选路线，见下方“技术栈变更”）；数据模型、素材库、PhotoCraft 适配层、双架构交付与安全约束保持不变。

---

## 目录

- [当前实现状态](#当前实现状态)
- [技术栈变更（为什么没有 Rust）](#技术栈变更为什么没有-rust)
- [快速开始](#快速开始)
- [仓库结构](#仓库结构)
- [功能清单（对照 plan.md §1.1）](#功能清单对照-planmd-11)
- [架构总览](#架构总览)
- [本地数据与安全模型](#本地数据与安全模型)
- [PhotoCraft 联动](#photocraft-联动)
- [图片生成](#图片生成)
- [测试与验证](#测试与验证)
- [打包与 CI（x64 / ARM64）](#打包与-cix64--arm64)
- [已知差异与待办](#已知差异与待办)
- [许可证](#许可证)

---

## 当前实现状态

| 阶段 | 状态 | 说明 |
|---|---|---|
| P0 技术验证 | 部分完成 | 控制协议客户端/服务、OpenAI 兼容适配器、SQLite、缩略图、文件夹监听均已有模拟服务与自动化测试；**真实 PhotoCraft 与真实模型渠道的手测、真实 ARM64 设备验收尚未执行**（见 [`docs/verification.md`](./docs/verification.md)） |
| P1 基础与画布 | 已实现 | 项目管理、SQLite 迁移与备份、内容寻址素材库、`asset://` 协议、`canvas-core` 文档/命令/撤销、React Flow 自定义节点、主题、快捷键、提示词库 |
| P2 文件夹参考与生成 | 已实现 | 文件夹扫描/索引/监听/缩略图、文件夹节点、渠道设置与密钥保护、生成队列、输入快照、失败分类与重试、崩溃恢复 |
| P3 PhotoCraft 集成 | 已实现（模拟验证） | 检测与设置、受管实例、challenge 认证、编辑会话、文件监听回传、手动取回、版本子节点、降级模式；在模拟 PhotoCraft 控制服务器上完整测试，真实软件待复核 |
| P4 加固与发布 | 部分完成 | 项目包导出/导入、素材 GC、双架构 CI 与 NSIS 配置已就绪；**代码签名证书、真实 ARM64 安装包验收、性能实机报告待完成** |

本地验证（Windows 11 ARM64 主机、x64 模拟运行的 Node 23 / Electron 45）：

- `pnpm lint`、`pnpm typecheck` 通过
- `pnpm test`：`canvas-core` 24 项、Electron 主进程 61 项、渲染层 15 项（含 jsdom 完整创作流程）全部通过
- `pnpm build:web`、`electron-vite build` 通过
- `pnpm --filter @canvas/e2e test`：Playwright（Chromium，真实 Web 构建产物 + Mock Bridge）2 项端到端流程通过
- `pnpm smoke:electron`：在**真实 Electron 45 运行时**启动已构建应用（临时数据目录）验证 preload 桥、项目新建与提示词节点、SQLite 保存、`asset://` 协议加载 sharp 缩略图、关闭后重启自动恢复项目与节点，全部通过且无页面错误
- **GitHub Actions CI（commit `877cae2`）全绿**：`quality`（lint / typecheck / 全部测试 / Electron 构建 / Playwright）、`Windows x64 installer`（`windows-latest`）、`Windows arm64 installer`（原生 `windows-11-arm` runner，含 ARM64 测试、PE 架构校验与 SHA256SUMS）；产物 `Canvas-x64-installer`（122.7 MB）与 `Canvas-arm64-installer`（116.4 MB）
- 本地还成功打包了未签名 x64 安装包 `Canvas-0.1.0-x64-setup.exe`（129,013,298 字节，SHA-256 `9c530c929d9903ea25c117387a7f27ad3a50b1854de5dad081fc36ce31169d1e`），`win-unpacked/Canvas.exe` 的 PE 架构校验为 x64
- **尚未完成**（需真实环境手测）：真实 PhotoCraft `v0.24.6` 控制通道与保存行为、真实模型渠道生图、代码签名、真实 ARM64 设备上的人工验收与性能实测。清单见 [`docs/verification.md`](./docs/verification.md)

---

## 下载（GitHub Release）

[`v0.2.0`](https://github.com/junglecola001/canvas/releases/tag/v0.2.0) 提供两个架构的按用户 NSIS 安装包（未签名构建）：

| 文件 | 架构 | 适用系统 |
|---|---|---|
| `Canvas-0.2.0-x64-setup.exe` | x64（`x86_64`） | Windows 10 22H2+ / Windows 11 x64 |
| `Canvas-0.2.0-arm64-setup.exe` | 原生 ARM64（`aarch64`） | Windows 11 ARM64 |
| `SHA256SUMS.txt` | — | 两个安装包的 SHA-256 校验值 |

v0.2.0 主要更新：存储清理与备份/日志/缓存自动回收；参考图文件夹按子文件夹分类浏览；左右边栏宽度可拖拽调整；生成图片保存到设置中选择的文件夹，PhotoCraft 修改写回同一源文件。

应用名、公司名、可执行文件名均为 **Canvas**，主程序（`Canvas.exe`）、安装器、卸载器和安装向导图标统一使用 Canvas 自有图标（`apps/desktop/build/icons/icon.ico`），不使用 Electron 默认图标与名称。

## 技术栈变更（为什么没有 Rust）

plan.md 原本选择 Tauri 2 + Rust。开发环境没有 Rust/MSVC 工具链，希望直接用一套 TypeScript 完成全部功能，因此按 plan.md §3.2 的备选方案改为 **Electron + TypeScript 主进程**：

| 计划（Tauri 路线） | 实际实现（Electron 路线） |
|---|---|
| Tauri 2 桌面壳 | **Electron 45**，渲染进程启用 `contextIsolation` + `sandbox`，通过最小化 preload 桥通信 |
| Rust 后端 | **TypeScript 主进程**（`apps/desktop/src/main`），运行在 Electron 自带的 Node 运行时中 |
| `rusqlite(bundled)` + WAL | Node 内置 **`node:sqlite`**（`DatabaseSync`）+ WAL、`user_version` 迁移、迁移前 `workspace.db.bak` 双备份 |
| `image` crate | **sharp**（libvips 预编译，支持 win32-x64 与 win32-arm64）+ `bmp-js`（BMP 转 PNG 入库） |
| `notify` 文件监听 | **chokidar 4**（Windows 下基于 ReadDirectoryChangesW），防抖 + 就绪后对账扫描 |
| `reqwest` + rustls | Node 全局 **fetch**（undici），生成请求与结果下载全部在主进程 |
| Windows 凭据库 / DPAPI | Electron **`safeStorage`**（Windows 上为 DPAPI）加密 `secrets.json` |
| 自定义 `asset://` 协议 | Electron `protocol.handle('asset', …)`，前端只持有能力 URL |
| 签名 NSIS 安装包 | **electron-builder 26** NSIS（按用户安装，x64 / arm64 矩阵见 CI） |

取舍：安装包更大（约 100 MB 级别，vs Tauri 约 10 MB）、常驻内存略高；换来零 Rust 工具链依赖、一套语言与更快的迭代速度。plan.md 中的数据模型、安全边界、PhotoCraft 适配层、双架构验证清单均未改变。

---

## 快速开始

**环境要求**：Windows 10 22H2+ / Windows 11（x64 或 ARM64），Node.js ≥ 22.12（CI 使用 Node 24，推荐），pnpm 11。

```bash
pnpm install          # 安装依赖（已通过 pnpm-workspace.yaml 的 allowBuilds 允许 electron / sharp / esbuild 安装脚本）

pnpm dev              # 启动 Electron 桌面端（开发模式，Vite HMR）
pnpm dev:web          # 仅浏览器演示模式（Mock Bridge，无 Electron，数据在 localStorage）

pnpm test             # canvas-core + 主进程 + 渲染层 全部 Vitest
pnpm test:e2e         # 构建 Web 包并运行 Playwright（需先 npx playwright install chromium）
pnpm lint             # ESLint（含 TypeScript 规则）
pnpm typecheck        # 所有包 tsc --noEmit
pnpm smoke:electron   # 真实 Electron 运行时冒烟（需先 pnpm build）

pnpm dist             # 构建当前架构的 NSIS 安装包（输出到 apps/desktop/release）
pnpm --filter @canvas/desktop dist:x64
pnpm --filter @canvas/desktop dist:arm64
```

> **浏览器演示模式**：`pnpm dev:web` 或 `pnpm build:web && pnpm --filter @canvas/desktop preview:web` 会进入 Mock Bridge，界面右上角会显示「浏览器演示模式」。示例渠道、示例文件夹图片（SVG data URL）、生成结果与 PhotoCraft 自动同步都是模拟的，仅用于演示与 Playwright 测试，与真实桌面端数据目录完全隔离。

数据目录：

| 位置 | 内容 |
|---|---|
| `%LOCALAPPDATA%\Canvas\workspace.db` | SQLite 主库（WAL）；迁移前生成 `workspace.db.bak`，更早一份为 `.bak.1` |
| `%LOCALAPPDATA%\Canvas\assets\sha256\ab\cd\<hash>.<ext>` | 内容寻址、不可变素材文件 |
| `%LOCALAPPDATA%\Canvas\thumbs\…` | 可重建的缩略图缓存 |
| `%LOCALAPPDATA%\Canvas\handoff\` | 与 PhotoCraft 交换文件的目录；`control\<instanceId>.token` 为受管实例 token（尽量收紧 ACL） |
| `%LOCALAPPDATA%\Canvas\logs\canvas.log` | 滚动日志（2 MB × 3），只记录事件与脱敏字段，不记录提示词、密钥、图片字节 |
| `%LOCALAPPDATA%\Canvas\secrets\secrets.json` | `safeStorage`（DPAPI）加密后的渠道 API Key |
| `%APPDATA%\Canvas\config.json` | 非敏感偏好：主题、PhotoCraft 路径、并发数、GC 保留期、最近项目等 |

---

## 仓库结构

```text
Canvas/
├─ apps/desktop/
│  ├─ src/main/                 # Electron 主进程（唯一可信边界，业务逻辑都在这里）
│  │  ├─ db/                    # node:sqlite、迁移、备份
│  │  ├─ projects/              # 文档保存（revision 乐观锁）、备份轮转、项目包
│  │  ├─ assets/                # 内容寻址素材库、缩略图、asset:// 协议、GC
│  │  ├─ folders/               # 注册、扫描、索引、监听、路径安全
│  │  ├─ prompts/               # 内置/导入/自定义提示词
│  │  ├─ providers/             # 渠道配置（密钥只进加密存储）
│  │  ├─ generation/            # OpenAI 兼容适配器、任务队列、恢复
│  │  ├─ photocraft/            # 检测、控制协议客户端、受管实例、编辑会话、监听回传
│  │  ├─ secrets/               # 密钥加密存储
│  │  ├─ settings/              # config.json
│  │  └─ ipc/                   # 类型化 IPC 注册（{ ok, data | error } 信封）
│  ├─ src/preload/              # contextBridge 最小桥（通道/事件白名单）
│  ├─ src/shared/api.ts         # IPC 通道、DTO 与事件类型（主进程 / 渲染层共享）
│  ├─ src/renderer/             # React 19 + Tailwind 4 前端
│  │  └─ src/
│  │     ├─ features/           # canvas（React Flow 节点/检查器/顶栏）、prompts、folders、photocraft、projects、settings
│  │     ├─ stores/             # Zustand：workspace（文档/历史/自动保存）、library、generation、ui
│  │     ├─ lib/                # ipc.ts（唯一 invoke 封装）、mockBridge.ts、格式化、版本显示
│  │     ├─ components/         # 基础组件、Modal、Toasts、Lightbox
│  │     └─ i18n/               # zh-CN 文案资源（所有界面文字从这里取）
│  ├─ test/main/                # 主进程集成测试（临时数据目录 + 本地 mock HTTP/TCP 服务）
│  ├─ test/renderer/            # 渲染层测试（jsdom + Mock Bridge 完整流程）
│  ├─ electron-builder.yml      # NSIS 打包配置
│  ├─ build/icons/              # 生成的应用图标
│  └─ scripts/make-icon.mjs     # 图标生成脚本
├─ packages/canvas-core/        # 文档 schema（Zod）、命令、连线规则、历史、布局、提示词包校验（纯 TS）
├─ packages/prompt-packs/       # 4 个原创内置提示词包（32 条）+ sources.json 来源登记
├─ tests/e2e/                   # Playwright（Web 包 + Mock Bridge）
├─ scripts/verify-pe-arch.mjs   # 校验构建出的 EXE 架构（x64 / arm64）
├─ .github/workflows/ci.yml     # 质量关卡 + x64/ARM64 安装包矩阵
├─ docs/verification.md         # 验证状态与待办验收清单
├─ plan.md                      # 原始开发计划（含实施变更说明）
└─ README.md
```

规则保持不变：`canvas-core` 不依赖 React / Electron / DOM；主进程不处理画布布局；渲染进程不直接读文件系统、不发模型 HTTP 请求。

---

## 功能清单（对照 plan.md §1.1）

| 能力 | 实现情况 |
|---|---|
| 项目管理 | 项目列表（新建、重命名、删除、导出/导入 `.canvas.zip` 项目包）；自动保存 800 ms 防抖；关闭前通过主进程握手强制落盘；保存带单调 `revision`，拒绝旧 revision 覆盖；每 10 分钟或每 50 次保存轮转备份，保留最近 5 份，可从备份恢复 |
| 无限画布 | `@xyflow/react`：平移/缩放（5%–400%）、框选、多选移动、复制/粘贴/副本/删除、撤销重做（100 步）、适应内容、100%、小地图、双击空白快速添加、拖入/粘贴/选择本地图片；节点可调整大小；文档 `viewport` 持久化 |
| 提示词 | 4 个内置只读包（人像 / 风景 / 产品 / 插画，共 32 条原创提示词，带来源登记）、分类与标签筛选、Unicode 不区分大小写搜索、收藏、自定义提示词 CRUD、导入/导出提示词包 JSON（≤ 2 MB、≤ 2000 条、严格校验） |
| 本地文件夹参考图 | 原生目录选择器注册文件夹；后台扫描 + 进度事件；分页条目与搜索；懒生成缩略图（并发受限）；chokidar 监听（400 ms 防抖、就绪后对账）；失效项标记 `missing` 并保留勾选；`folder-ref` 节点内勾选/全选当前页/清空/移除失效项/更换文件夹/包含子文件夹；双击面板缩略图创建单文件图片节点（引用本地文件，不复制） |
| 图片生成 | OpenAI 兼容 `/images/generations`（JSON）与 `/images/edits`（multipart，单图 `image` / 多图 `image[]`）；兼容 `b64_json` 与 `url`（后端下载带超时、重定向限制、50 MiB 上限）；队列并发可调（1–6）；取消；失败分类（config/auth/rate_limit/upstream/network/timeout/result_parse/storage）；重试与“相同输入再跑一次”；结果入库并经事件成为图片节点 |
| 生成输入固化与恢复 | 提交前把提示词、参考图（文件夹文件/素材）快照为内容寻址素材并记录在任务中；重启时 `queued` 任务继续执行，`preparing/submitting/running/downloading` 统一标记 `interrupted` 且不自动重发 |
| PhotoCraft 联动 | 检测（显式路径 → 注册表 App Paths → 常见目录）、设置页选择/重新检测/下载页；受管实例（`--control`、`--control-token-file`、读写根目录均为 handoff）；challenge + HMAC-SHA256 认证；`app.open` / `ui.focus` / `session.list` / `app.save`；会话目录监听回传（哈希去重、稳定化、完整解码校验）；「取回最新版本」；版本化子节点与版本切换；控制通道失败自动降级为直接打开 + 文件监听 |
| 设置 | 渠道管理（名称、Base URL、API Key、从 `/models` 拉取、能力表：图生图开关、最大参考图数、尺寸、画质、单次图片数）；PhotoCraft；通用（主题、并发、GC 保留期、数据目录、打开日志、清理未引用素材）；关于 |
| 安全 | 渲染层只通过白名单 IPC 通道通信；外部路径以 `folderId + relPath` / `assetId` 能力句柄传递；`..`、绝对路径、重解析点逃逸全部拒绝；API Key 仅存于加密存储；日志脱敏；生产 CSP 禁止远程脚本与内联脚本；导航/新窗口全部拦截 |

快捷键：空格+拖动 / 中键平移、滚轮缩放、`Ctrl+0` 适应内容、`Ctrl+1` 100%、`Ctrl+A` 全选、`Ctrl+C/X/V/D` 复制/剪切/粘贴/副本、`Delete/Backspace` 删除、`Ctrl+Z` 撤销、`Ctrl+Y` / `Ctrl+Shift+Z` 重做、`Ctrl+Enter` 运行选中的生成节点、`Ctrl+E` 在 PhotoCraft 编辑选中的图片、`Ctrl+S` 强制落盘、`Esc` 取消选择/关闭弹层；输入法组合期间不触发。

---

## 架构总览

```text
┌────────────────────────────── 渲染进程（WebView2，仅界面） ──────────────────────────────┐
│  React 画布（React Flow 自定义节点）· 提示词库 · 本地文件夹 · 检查器 · 设置 · 版本切换         │
│  Zustand（workspace 文档/历史/自动保存、library、generation、ui）· canvas-core（纯 TS）      │
└───────────────────────────────┬─────────────────────────────────────────────────────────┘
              preload 白名单桥：invoke(channel) → { ok, data | error }；on(event)
┌───────────────────────────────┴─────────────────────────────────────────────────────────┐
│                         Electron 主进程（唯一可信边界）                                    │
│  项目/备份/项目包 │ 素材库/缩略图/GC/asset:// │ 提示词 │ 文件夹索引与监听 │ 渠道与加密密钥      │
│  生成队列（输入快照、状态机、恢复）│ PhotoCraft 检测/控制客户端/受管实例/编辑会话/监听回传   │
└──────┬─────────────────┬──────────────────┬────────────────────┬──────────────────────┘
       │                 │                  │                    │
  SQLite + 素材目录   本地文件夹        模型服务 HTTPS       PhotoCraft（受管实例，127.0.0.1 控制 + handoff）
  (%LOCALAPPDATA%)   （只读、按授权）   （主进程直连）
```

**文档模型**（`packages/canvas-core`）完全不绑定渲染库：`ProjectDocument` 由 Zod 严格校验，节点类型 `prompt` / `folder-ref` / `image` / `generator`，连线规则：

- `prompt.prompt → generator.prompt`（每个生成节点最多 1 条）
- `image.image | folder-ref.refs → generator.references`（可多条并集，按素材/路径去重）
- `generator.result → image.image`（生成结果边，由程序创建）
- `image.image → image.image`（`edit`，PhotoCraft 子节点边，由程序创建）

撤销/重做基于不可变文档快照，仅覆盖文档编辑，不撤销已发生的网络调用、磁盘写入或版本入库。

---

## 本地数据与安全模型

- **能力句柄**：渲染进程对文件夹图片只有 `folderId + 相对路径`，对素材只有 `assetId`；`asset://local/...` 只识别 `asset` / `thumb` / `folder-file` / `folder-thumb` 四类路由，不接受的 URL 一律 404。
- **路径安全**：`assertSafeRelPath` 拒绝绝对路径、盘符、`..`、空段、Windows 保留名、控制字符与尾部点/空格；`resolveFolderFilePath` 还会做 `realpath` 二次校验，目录联接点（junction）指向根目录之外时拒绝读取，扫描器也不会跟随。
- **密钥**：`SecretStore` 用 `safeStorage.encryptString`（DPAPI）加密后写入 `secrets.json`；数据库、日志、导出包、渲染层状态中都不会出现明文密钥；对渲染层只返回 `hasKey` 与 `••••xxxx` 掩码提示。
- **日志**：`createLogger` 自动过滤敏感字段名并正则脱敏 `sk-…`、`Bearer …`、64 位十六进制 token、`data:image` 内容。
- **CSP**：生产构建注入 `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' asset: data: blob:; connect-src 'self'; object-src 'none'; …`（开发模式不注入，避免阻断 Vite HMR）。
- **项目包 `.canvas.zip`**：包含 `manifest.json`、`project.json`、引用素材（store 模式）、引用到的内置提示词包快照；**不包含** API Key、渠道配置、外部文件夹授权与选中路径（文件夹节点被替换为 `external_n` 占位并要求重新授权）；导入时过滤 zip 条目白名单与解压总大小，不落盘解压。

---

## PhotoCraft 联动

实现依据为 PhotoCraft 官方 `docs/control-protocol.md`（调研日 `main` 分支）：

- 控制服务器只监听 `127.0.0.1`，每条 TCP 连接一行 JSON；
- 首帧认证：`auth.challenge { clientNonce }` → 校验 `serverProof = HMAC-SHA256(token, "photocraft-control-v1 server\n<clientNonce>\n<serverNonce>")` → `auth { proof }`，其中 `proof = HMAC-SHA256(token, "photocraft-control-v1 client\n<clientNonce>\n<serverNonce>")`；**从不明文发送 token**；服务端证明不匹配时客户端立即断开；
- 只读/幂等请求（`session.list`、`ui.inspect`、`ui.focus`）在连接断开后最多自动重试一次；写请求（`app.open`、`app.save`）在“可能已发出但未收到回复”时抛出 `ambiguous` 错误、**绝不自动重发**；服务端回复 `timeout: not run` 才视为可安全重发；
- 受管实例启动参数：`PhotoCraft.exe --control <port> --control-token-file <handoff>\control\<id>.token --automation-read-root <handoff> --automation-write-root <handoff>`；应用退出只关闭控制连接，不结束受管 PhotoCraft，下次启动尝试重连；
- **一次编辑会话 = 来源节点 + 结果子节点**：`handoff/sessions/<id>/source.png` 由当前版本转 PNG 写入，原素材不变；用户 Ctrl+S 就地保存后由监听回传（稳定化 → 完整解码校验 → SHA-256 去重 → 入库 → 事件），若内容已存在不产生重复版本；
- **手动「取回最新版本」**：先 `session.list` 确认活动文档属于本会话（否则拒绝并提示先切回），再 `app.save` 导出到 `sessions/<id>/outbox/pull-<n>-<ts>.png`，读取入库；同一内容被监听与手动取回同时发现时按哈希去重；
- **降级**：启动失败/认证失败/启动超时（默认 20 s）时，改为直接以文件参数启动 `PhotoCraft.exe <abs source.png>`，仍依赖文件监听回传；此模式下「取回最新版本」禁用并解释原因；
- 未安装 / 路径无效 / 版本不兼容时，后端返回 `photocraft_not_installed | photocraft_invalid | photocraft_incompatible`，前端弹出引导（去设置选择路径 / 先另存为图片）。

> ⚠️ 控制协议细节（`app.open`/`app.save`/`session.list`/`ui.focus` 的返回结构）按公开文档实现并做了保守兼容解析，**尚未在真实 PhotoCraft 可执行文件上复核**；`session.list` 解析采用启发式，若真实返回结构不同，只需调整 `src/main/photocraft/controlClient.ts` 中的 `extractSessionsFromList` / `findActiveSessionPath`。请按 [`docs/verification.md`](./docs/verification.md) 的 P0 清单在目标机器上完成手测。

---

## 图片生成

- 首版只支持一种协议：OpenAI 兼容 Images API。
  - 无参考图：`POST {baseUrl}/images/generations`，JSON `{ model, prompt, n, size?, quality? }`；
  - 有参考图：`POST {baseUrl}/images/edits`，`multipart/form-data`；单张参考图字段名 `image`，多张为 `image[]`；GIF/TIFF/BMP 等非 PNG/JPEG/WebP 参考图在上传前由 sharp 转成 PNG；参考图总大小上限 60 MiB；
  - 结果兼容 `data[].b64_json` 与 `data[].url`；URL 下载限制为 http/https、最多 3 次重定向、60 s 超时、50 MiB 上限，最终仍要经过图片解码校验才能入库。
- 状态机：`queued → preparing → submitting → running → downloading → succeeded | failed | canceled | interrupted`。取消会中止进行中的 HTTP 请求；已提交给上游但晚到的结果不会入库也不会复活节点。
- 渠道能力表在提交前校验：缺 KEY、模型为空、渠道未开启图生图、参考图数量超限、尺寸/画质不支持、文件失效等都会给出明确错误，不创建任务。
- 任务失败的错误分类：`config`（缺 key/渠道或参考图不存在）、`auth`（401/403）、`rate_limit`（429）、`upstream`（其他 4xx/5xx，保留脱敏后的上游说明）、`network`、`timeout`、`result_parse`、`storage`、`canceled`、`interrupted`。

---

## 测试与验证

| 层次 | 位置 | 覆盖内容 |
|---|---|---|
| `canvas-core` 单元（24） | `packages/canvas-core/test` | 文档校验/迁移、连线规则、命令与撤销、复制粘贴重映射、版本链、输入解析、布局算法、提示词包校验 |
| 主进程集成（61） | `apps/desktop/test/main` | 项目/备份/恢复/导出导入、素材入库/去重/BMP/GC/协议、配置与密钥、提示词导入导出、渠道与密钥保护、文件夹扫描/失效/路径越权/junction 逃逸/监听、提示词与渠道、生成（本地 mock HTTP：JSON/multipart/url 下载/失败分类/取消/重启恢复/重跑）、控制协议客户端（模拟 TCP：challenge、写不重试、读重试、timeout 语义）、PhotoCraft 服务（模拟受管实例与文件回传、手动取回、降级、未安装）、检测逻辑 |
| 渲染层（15） | `apps/desktop/test/renderer` | 格式化与文案资源完整性、Mock Bridge IPC 契约、jsdom 下完整 UI 流程：新建项目 → 提示词生成 → PhotoCraft 自动同步/版本切换/取回/撤销重做 → 文件夹添加/勾选/连接/带参考图生成 → 保存 |
| Web E2E | `tests/e2e` | Playwright（Chromium）跑真实 Vite 构建产物 + Mock Bridge：完整创作流程、刷新恢复、导出/删除、文件夹参考图流程 |
| 真实环境手测 | 待执行 | 真实 PhotoCraft、真实模型渠道、签名安装包、真实 ARM64 设备等见 [`docs/verification.md`](./docs/verification.md) |

---

## 打包与 CI（x64 / ARM64）

- `.github/workflows/ci.yml`：
  - `quality`（`windows-latest`）：`pnpm install --frozen-lockfile` → `lint` → `typecheck` → `test` → `electron-vite build` → `build:web` → Playwright；
  - `dist` 矩阵：`windows-latest` 构建 x64、`windows-11-arm` 原生构建 ARM64 → `electron-builder --win --<arch>` → `scripts/verify-pe-arch.mjs` 校验 `win-unpacked/Canvas.exe` 的 PE 架构 → 生成 `SHA256SUMS-<arch>.txt` → 上传安装包与校验文件。
- 安装包：`Canvas-<version>-<arch>-setup.exe`，按用户安装（`perMachine: false`），无需管理员权限；WebView2 使用在线引导。
- 本地可运行 `pnpm --filter @canvas/desktop dist:x64` / `dist:arm64`（需在对应架构的 Windows 上安装依赖，`sharp` 的预编译二进制按宿主架构安装）。
- **代码签名尚未配置**：当前产物为未签名内部测试包。发布前需配置 Authenticode 证书（主程序、卸载器、安装包 + 时间戳）。签名不能保证绕过 SmartScreen 声誉提示，请在 Release Notes 中说明。

---

## 已知差异与待办

- CI 已在 `windows-latest`（x64）与 `windows-11-arm`（原生 ARM64）上完成测试、构建与 PE 架构校验，但 **真实 PhotoCraft 联动、真实模型渠道、代码签名、真实 ARM64 设备上的人工 UI 验收与性能实测** 尚未完成（见 `docs/verification.md`）。
- 内置提示词包为项目原创示例内容（32 条），如有正式提示词清单请替换 `packages/prompt-packs/packs/*.json` 并登记来源。
- PhotoCraft 会话目录中的 `.psd` 保存结果目前只记录日志、不导入素材库（位图 PNG/JPEG/WebP/TIFF/BMP 支持）；分层 `.pcraft` 往返属于 plan.md §13 的后续演进。
- 自动更新（Tauri updater 对应物）按计划留到 P1 之后，本期未实现。
- 大文件夹性能目标（5,000 张 10 秒内索引、300 节点 ≥ 50 fps 等）尚未在目标硬件上实测校准。
- 本地文件夹单图节点在「另存为」时提示先用「另存为」/参考/生成（本地文件未入素材库时无法直接导出）——计划内 MVP 行为，可后续补一个 `folders → exportFile` 命令。
- Electron 方案的安装包体积与常驻内存高于 Tauri 方案，这是改用 Electron 的既定取舍。

---

## 许可证

[MIT](./LICENSE) © 2026 Canvas contributors。内置提示词为原创内容（CC0-1.0，随应用分发），来源登记见 `packages/prompt-packs/sources.json`。
