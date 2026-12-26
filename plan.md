# 画布应用开发计划（Windows x64 / ARM64）

> 状态：**已按 Electron 方案实施 P1–P3 主体**（见 §0.1 实施变更记录）；P0 的真实 PhotoCraft / 真实模型渠道手测、P4 的签名与真实 ARM64 设备验收待完成，清单见 `docs/verification.md`。
> 工作代号 `Canvas`，正式产品名待定。
> 调研基线：2026-12-26。参考项目迭代很快，尤其是 PhotoCraft，实现前需按文末链接重新核对。

## 0.1 实施变更记录（2026-12-26）

经确认，桌面壳不采用 Rust，改用本计划 §3.2 明确给出的备选路线：**Electron 45 + TypeScript 主进程**。下文其余章节保留原始规划作基线，按下表映射理解：

| 原计划（Tauri 路线） | 实际实现 |
|---|---|
| Tauri 2 桌面壳 | Electron 45（`contextIsolation` + `sandbox`，preload 白名单桥） |
| Rust 后端模块 `db/ projects/ assets/ folders/ prompts/ generation/ photocraft/ secrets/` | 同名 TypeScript 模块位于 `apps/desktop/src/main/` |
| `rusqlite` bundled + WAL | Node 内置 `node:sqlite`（`DatabaseSync`）+ WAL、`user_version` 迁移、迁移前双备份 |
| `image` crate / `notify` / `reqwest`+rustls | `sharp` + `bmp-js` / `chokidar` / Node 全局 `fetch` |
| Windows 凭据库或 DPAPI | Electron `safeStorage`（DPAPI）加密的 `secrets.json` |
| Tauri `asset://` 自定义协议、capabilities 最小权限 | Electron `protocol.handle('asset', …)` + CSP + preload 通道白名单 |
| 签名 NSIS 安装包（x64 / ARM64） | electron-builder NSIS 按用户安装包（x64 / ARM64 矩阵见 `.github/workflows/ci.yml`），签名待配置 |
| Tauri updater | 未实现（按计划留到后续） |

不变量未变：`canvas-core` 文档模型与命令、SQLite 表结构、素材库内容寻址规则、文件夹只读与路径安全、PhotoCraft 控制协议与降级路径、双架构交付要求、安全与隐私约束、测试层次与验收场景。

## 0. 一页结论

做一个**本地优先的 Windows 桌面 AI 图片创作画布**。首版只把一条创作闭环做深：

1. 从**预设提示词库**把提示词节点放到画布上。
2. 把**本机文件夹**作为参考图来源放到画布上，在画布里直接挑选文件夹中的图片。
3. 在画布上把提示词和参考图连接到**生成节点**，调用已配置的模型渠道生成图片，结果自动落盘并成为图片节点。
4. 在任意生成图片上点**「在 PhotoCraft 编辑」**，图片进入 PhotoCraft；用户修改后，结果回到画布并保留版本关系，原图不被覆盖。

技术路线：**Tauri 2 + Rust 后端 + React/TypeScript 前端 + SQLite + 内容寻址素材库**。画布交互层使用 `@xyflow/react`，但画布文档模型由项目自己定义，不绑定渲染库。

交付形态：签名的 **NSIS 按用户安装包**，分别提供 x64 和 ARM64；数据保存在本机，不依赖自建服务端。

两个最大风险都在第一阶段做技术验证，而不是留到集成时才发现：

- PhotoCraft 仍处 early alpha，控制协议可能变化，且没有文档变更推送。先验证「打开 → 修改 → 取回」链路，并准备不依赖控制协议的「直接打开文件 + 监视保存」降级路径。
- 所有依赖必须在 `x86_64-pc-windows-msvc` 和 `aarch64-pc-windows-msvc` 两端都能构建和运行；禁止 x64 专用辅助进程和未经确认的 ARM64 原生库。

---

## 1. 目标、范围与前提

### 1.1 MVP 必须交付

| 能力 | MVP 范围 |
|---|---|
| 项目管理 | 新建、重命名、删除、自动保存、手动备份；单个项目一张无限画布 |
| 无限画布 | 平移、缩放、框选、多选移动、复制/粘贴/删除、撤销/重做、适应内容、缩略小地图、连线 |
| 预设提示词 | 内置提示词包、搜索与分类、添加到画布；自定义提示词；提示词包 JSON 导入/导出 |
| 本地文件夹参考图 | 文件夹注册、增量索引、缩略图、文件监听、在画布内多选/全选图片、拖入参考或连接生成节点 |
| 图片生成 | OpenAI 兼容 Images API（文生图、图生图/参考图编辑）；后端任务队列；取消、失败重试；结果入素材库 |
| PhotoCraft 联动 | 检测/配置安装路径；一键在 PhotoCraft 打开；编辑结果取回为版本化子节点；失败时有明确降级路径 |
| 其他图片入口 | 拖入/粘贴/选择本地图片，作为参考图或普通图片节点 |
| 基础设置 | 模型渠道、PhotoCraft 路径、数据目录信息、提示词库管理 |

### 1.2 明确不做（MVP 非目标）

- 视频、音频生成，画布 Agent / 对话助手，MCP 服务端，插件市场，多人协作，云同步。
- 内置完整图片编辑器。**PhotoCraft 就是外部编辑环节**，本应用不重复实现图层编辑。
- 在应用内任意脚本化模型调用、渠道风控/号池调度；首版只支持一种清晰的图片 API 协议。
- 运行时从第三方提示词仓库在线抓取内容；首版只带内置包和本地导入。
- macOS、Linux、Windows 32 位 x86（`i686`）。（见 1.3）
- 把 PhotoCraft 安装包捆绑进本应用。

### 1.3 前提与术语

- **「x86」按 x64 / `x86_64` 理解**，即常见 64 位 Intel/AMD Windows 电脑。若实际需要 32 位 `i686`，需单独立项评估，不纳入本计划。
- 目标系统：**Windows 10 22H2 及以上（x64）**、**Windows 11（ARM64）**。ARM64 机器通常可模拟运行 x64 应用，但仍各自提供原生包。
- PhotoCraft 由用户另行安装，本应用负责检测与联动，不随安装包分发。截至调研日，PhotoCraft `v0.24.6` 的 Release 同时提供 Windows x64 和 ARM64 的 MSI / 便携 ZIP；其 `releasing.md` 的表格未完整列出 ARM64 行，P0 须以实际 Release 资产为准。
- 模型渠道首版限定为 **OpenAI 兼容的 Images API**（`/images/generations` 与带 multipart 参考图的 `/images/edits`）。兼容程度取决于具体中转或服务实现，不承诺所有「OpenAI 兼容」渠道都可用。
- 单用户、单机、本地优先；界面首版为简体中文，文案从第一天放入 i18n 资源，方便后续加英文。
- 内置提示词包必须是原创、已授权或明确开放许可的内容，并登记来源；不直接搬运来源不明的提示词集合。

---

## 2. 参考项目研究结论

### 2.1 infinite-canvas：借鉴什么，不照搬什么

它是功能很完整的 AI 创作工作台：多画布项目、节点拖拽缩放与连线、小地图、撤销重做、AI 生图/参考图编辑/视频/音频、提示词库、素材管理、插件体系、Agent 与 MCP。许可证为 MIT，可作为产品参考；若直接复用代码，必须保留版权与许可声明。

**借鉴：**

- 本地工作区的产品思路：作品、素材、渠道凭据都在本机，打开即用。
- 节点式创作：提示词、参考图、生成配置、生成结果都是画布上的可见对象，结果与输入保持可追溯关系。
- 提示词库作为侧边入口，点按即进入当前创作流，不打断画布。
- 视觉上轻量、扁平，工具栏与状态信息不抢画布空间；浅色/深色主题一致；操作反馈和空状态清楚。
- 图片节点保持原始宽高比；生成中、失败、无参考图等状态直接在节点上可见。

**不照搬：**

- 不在首版追求功能数量对等。视频、Agent、插件市场、自定义调用脚本、多 Agent 协同等均延后。
- 不沿用「渠道适配器 + 浏览器/本地双运行模式」的双端复杂度。本应用只做桌面端，模型调用统一由 Rust 后端完成。
- 不复制它的数据层。其文档明确提示本地存储结构仍在变化；本项目从第一版起定义自己的版本化 schema 和迁移规则。
- 不复制品牌、Logo、截图或文案。界面按自己的工作流重新设计。

### 2.2 PhotoCraft：集成接口的确定性结论

PhotoCraft 是纯 Rust 的原生图片编辑器，支持图层、蒙版、调整图层、文字、PSD 等，处于 early alpha；许可为 MIT 或 Apache-2.0 双许可。它最吸引本应用的不是源码复用，而是**已经提供自动化控制通道**。

从官方 `docs/control-protocol.md`、`docs/mcp.md`、`docs/development.md` 确认的事实：

| 事实 | 对本项目的含义 |
|---|---|
| 桌面程序可用 `photocraft --control <port> --control-token-file <file> --automation-read-root <dir> --automation-write-root <dir>` 启动 | 本应用可以启动一个**自己管理的 PhotoCraft 实例**，把文件读写限定在专用 handoff 目录 |
| 控制服务器只监听 `127.0.0.1`；TCP 上每条 JSON 一行；支持 challenge 认证（HMAC 证明，不明文发送 token） | 优先实现 challenge 认证；token 文件只给当前用户 ACL |
| 常用方法：`app.open`、`app.save`、`session.list`、`ui.focus`、`ui.inspect` 等 | 集成只需要少量方法；图片字节**不走**控制通道，走文件交换 |
| 限流与超时：请求行上限 1 MiB、回复上限 8 MiB、socket 空闲 30 秒、服务端等待回复最多 60 秒 | 只传路径和 JSON；长操作按超时与「可能已执行」处理，读操作才自动重连重试 |
| 读写根目录相同（同一目录同时作为 read/write root）时共享能力，打开的文件具备隐式保存目标 | 让用户直接在 PhotoCraft 里 Ctrl+S 就能写回 handoff 文件，文件监听捕获改动 |
| 没有文档变更通知 / 资源订阅 | 不能等推送；用**文件监视 + 手动「取回最新版本」**两条路径 |
| 每次带 `--control` 的启动是独立实例，不并入用户已打开的普通 PhotoCraft | 不干扰用户日常实例，也不会抢占它的标签页 |
| 打开、保存、导出等 UI 命令有模态和焦点约束；自动化错误码与文字会变化 | 集成层要校验当前活动文档、处理错误、锁定已测试的 PhotoCraft 版本范围 |

**结论：** PhotoCraft 是外部协作者，不是可随意改动的内部模块。先写一个独立的 `photocraft` 适配模块，通过控制协议 + 文件系统契约通信；控制不可用时退化为直接打开文件 + 监视保存。是否 fork PhotoCraft 不在 MVP 考虑范围内。

---

## 3. 技术选型

### 3.1 选型表

| 层 | 选择 | 说明 |
|---|---|---|
| 桌面壳 | Tauri 2.x | 安装包小、Windows 使用系统 WebView2；Rust 侧天然适合文件扫描、缩略图、密钥、PhotoCraft 控制通道 |
| 前端 | React 19 + TypeScript + Vite + pnpm | 与参考项目同类生态，组件和人才供给充足 |
| 样式与组件 | Tailwind CSS + 少量自建基础组件（可参考 shadcn/ui 模式） | 统一主题变量；不引入完整重型 UI 框架 |
| 画布渲染 | `@xyflow/react` + 自定义节点 | 直接用现成的平移缩放、框选、连线、小地图、节点缩放；业务文档模型独立 |
| 前端状态 | Zustand + Zod | 编辑状态与临时 UI 状态分离；IPC 边界和导入数据用 Zod 校验 |
| 后端 | Rust（stable，MSVC 工具链） | 业务逻辑集中在这里，前端不直接碰 SQL、任意路径和密钥 |
| 数据库 | SQLite（`rusqlite`，bundled，WAL） | 项目、素材元数据、文件夹索引、任务、编辑会话；单机足够 |
| 图片处理 | Rust `image` 及纯 Rust 编解码器 | 缩略图、尺寸识别、格式校验/转码；避免 Sharp 等可能缺 ARM64 预编译包的依赖 |
| 文件监听 | `notify`（Windows 上走 ReadDirectoryChangesW） | 文件夹节点与 PhotoCraft handoff 共用封装；带防抖、溢出重扫 |
| HTTP | `reqwest` + rustls | 模型请求全部在后端；不依赖系统 OpenSSL |
| 密钥 | Windows Credential Manager 或 DPAPI 保护的本地密钥 | 渠道 API Key、PhotoCraft 控制 token 不进普通配置、不进日志、不回传前端 |
| 测试 | Vitest + Testing Library、Playwright（Web 层）、`cargo test`、Node/Rust 模拟服务 | 关键路径同时覆盖模拟和真实 PhotoCraft 手测 |

### 3.2 为什么不用 Electron

参考项目已用 Electron 证明可以做，但本项目有大量本地系统交互（文件夹监听、缩略图、PhotoCraft 子进程、token ACL、SQLite），Rust 后端比 Node 主进程更合适；Tauri 安装包和常驻内存也更小。代价是团队需要能维护 Rust，并且所有原生依赖都要检查 ARM64。

若团队完全没有 Rust 能力、且首要目标是两个月内出 Demo，可改用 Electron 复用 infinite-canvas 的部分桌面经验；但**数据模型、PhotoCraft 适配层和双架构验证清单不变**。本计划默认走 Tauri。

### 3.3 建议仓库结构

```text
Canvas/
├─ apps/desktop/
│  ├─ src/                     # React 前端
│  │  ├─ features/canvas/      # 画布页面、节点、工具栏
│  │  ├─ features/prompts/     # 提示词库
│  │  ├─ features/folders/     # 本地文件夹面板与节点
│  │  ├─ features/generation/  # 生成面板、任务状态
│  │  ├─ features/photocraft/  # 编辑入口、版本、设置
│  │  ├─ components/           # 通用 UI
│  │  └─ lib/ipc.ts            # 类型化 IPC 封装（唯一调用 Tauri invoke 的地方）
│  └─ src-tauri/
│     ├─ src/
│     │  ├─ db/                # 迁移、查询
│     │  ├─ projects/          # 文档保存、备份
│     │  ├─ assets/            # 内容寻址素材、缩略图、asset 协议
│     │  ├─ folders/           # 注册、扫描、监听、文件夹索引
│     │  ├─ prompts/           # 提示词包加载与校验
│     │  ├─ generation/        # 渠道、适配器、队列
│     │  ├─ photocraft/        # 检测、进程、控制客户端、会话、监听
│     │  └─ secrets/           # 凭据存储
│     └─ capabilities/         # Tauri 最小权限配置
├─ packages/canvas-core/       # 文档类型、命令、序列化/迁移、布局算法（纯 TS，无 DOM）
├─ packages/prompt-packs/      # 内置提示词 JSON 与来源登记
├─ tests/e2e/                  # Playwright 浏览器层用例
├─ plan.md
└─ README.md
```

规则：`canvas-core` 不依赖 React、不依赖 Tauri；Rust 不处理画布布局；前端不直接读文件系统、不发起模型 HTTP 请求。新增原生 npm 依赖或 C/C++ crate 前，必须先证明两个 MSVC 目标都能构建。

---

## 4. 总体架构

```text
┌──────────────────────────── WebView2（仅界面） ─────────────────────────────┐
│  React 画布 / 提示词库 / 文件夹面板 / 生成面板 / PhotoCraft 版本视图          │
│  Zustand 编辑状态  ·  canvas-core（schema / commands / undo）               │
└───────────────────────────────┬─────────────────────────────────────────────┘
                   Tauri IPC：类型化 command + 事件（无任意路径、无密钥）
┌───────────────────────────────┴─────────────────────────────────────────────┐
│                          Rust 本地核心（唯一可信边界）                       │
│  项目与文档  │ 素材库/缩略图 │ 提示词包 │ 文件夹索引与监听 │ 生成队列         │
│  凭据库      │ PhotoCraft 控制客户端与文件监听 │ 日志（脱敏）                 │
└──────┬─────────────────┬──────────────────┬────────────────────┬────────────┘
       │                 │                  │                    │
  SQLite + 素材目录   本地文件夹        模型服务 HTTPS      PhotoCraft 进程
  (app data)       （只读、按授权）    （后端直连）      127.0.0.1 控制 + handoff 目录
```

四条约束：

1. **前端只处理 UI 状态。** 项目内容、素材、文件夹选择、模型调用、PhotoCraft 会话都由后端管理；前端刷新/崩溃不丢已提交的数据。
2. **外部路径以「能力句柄」传递。** 前端对文件夹图片只持有 `folderId + 相对路径`，对素材只持有 `assetId`；任意绝对路径不能直接作为 IPC 参数读取。用户通过系统对话框或拖放授予的路径先注册，再使用。
3. **所有修改走命令。** 画布编辑由前端 `canvas-core` 的命令规划成事务，再原子提交到后端保存；生成和 PhotoCraft 同步由后端命令产生事件，前端应用为文档修改。撤销/重做只覆盖文档编辑，不撤销已发生的网络调用和磁盘写入。
4. **耗时操作异步化。** 文件夹扫描、缩略图、模型请求、PhotoCraft 启动都返回任务/会话标识，通过事件汇报状态；关闭窗口或切换项目不阻塞。

---

## 5. 数据模型与本地存储

### 5.1 本机目录

| 位置 | 内容 |
|---|---|
| `%LOCALAPPDATA%\<AppId>\workspace.db` | SQLite 主库（WAL 模式） |
| `%LOCALAPPDATA%\<AppId>\assets\sha256\ab\cd\<hash>.<ext>` | 不可变、内容寻址的素材文件（生成结果、导入图片、PhotoCraft 版本、任务输入快照） |
| `%LOCALAPPDATA%\<AppId>\thumbs\...` | 可重建的缩略图缓存，按源指纹命名 |
| `%LOCALAPPDATA%\<AppId>\handoff\` | 与 PhotoCraft 交换文件的目录（`sessions\<id>\source.png` 等） |
| `%LOCALAPPDATA%\<AppId>\logs\` | 滚动日志，只记录事件与错误分类；不记录提示词正文、图片内容或任何密钥 |
| `%APPDATA%\<AppId>\config.json` | 非敏感偏好：语言、主题、窗口状态、PhotoCraft 路径、最近项目 |
| Windows 凭据库 / DPAPI 保护文件 | 模型渠道 API Key；PhotoCraft token 按会话放在 handoff 父目录并设置仅当前用户 ACL |

不把素材和数据库放在 `Documents` 或 `Pictures` 下。项目导出包（`.canvas.zip`）由用户选择目的地，包含 `project.json`、提示词包引用、本项目引用的素材和清单，不包含 API Key、渠道凭据、外部文件夹授权。

### 5.2 画布文档（`ProjectDocument`）

一个项目 = 一个文档；文档以 JSON 存在 SQLite 的 `projects.document_json` 字段中，图片本体永远不进 JSON。

```jsonc
{
  "schemaVersion": 1,
  "id": "prj_01...",
  "name": "春季人像探索",
  "createdAt": "2026-12-26T08:00:00Z",
  "updatedAt": "2026-12-26T08:12:31Z",
  "viewport": { "x": 120, "y": 80, "zoom": 1 },
  "nodes": [
    {
      "id": "n_prompt_1", "type": "prompt",
      "x": 0, "y": 0, "width": 300, "height": 180,
      "data": {
        "text": "窗边自然光人像，浅景深，柔和色调",
        "origin": { "kind": "pack", "packId": "builtin.studio", "promptId": "window-portrait" }
      }
    },
    {
      "id": "n_folder_1", "type": "folder-ref",
      "x": 0, "y": 260, "width": 340, "height": 300,
      "data": { "folderId": "fld_01...", "selectedPaths": ["looks/coat-01.jpg", "looks/coat-03.jpg"] }
    },
    {
      "id": "n_gen_1", "type": "generator",
      "x": 460, "y": 100, "width": 360, "height": 420,
      "data": {
        "promptMode": "connected",
        "inlinePrompt": "",
        "providerId": "prov_01...", "model": "gpt-image-1",
        "params": { "size": "1024x1536", "n": 2 }
      }
    },
    {
      "id": "n_img_1", "type": "image",
      "x": 940, "y": 100, "width": 320, "height": 420,
      "data": {
        "assetId": "sha256:...", "origin": "generated", "generationId": "gen_01...",
        "versions": [], "currentVersion": 0
      }
    }
  ],
  "edges": [
    { "id": "e_1", "kind": "prompt", "from": { "nodeId": "n_prompt_1", "port": "out" }, "to": { "nodeId": "n_gen_1", "port": "prompt" } },
    { "id": "e_2", "kind": "references", "from": { "nodeId": "n_folder_1", "port": "refs" }, "to": { "nodeId": "n_gen_1", "port": "references" } }
  ]
}
```

**节点类型（MVP）**

| 类型 | 作用 | 端口与说明 |
|---|---|---|
| `prompt` | 提示词卡片 | 输出 `prompt`；可编辑副本，不反写提示词库 |
| `folder-ref` | 本地文件夹参考图 | 绑定 `folderId`，保存当前选中的相对路径和顺序；输出 `refs`（所选图片集合） |
| `image` | 单张图片 | 输入/输出 `image`；`origin` 为 `upload` / `generated` / `photocraft-edit`；PhotoCraft 版本保存在 `versions` |
| `generator` | 生成配置与运行入口 | 输入 `prompt`（最多 1 条边）、`references`（可多条）；无提示词连线时使用 `inlinePrompt` |
| 预留 | `note`、`group` | 后续再加，MVP 不实现自由分组 |

图片节点尺寸默认由图片宽高比决定，用户可手动调整显示尺寸，但在布局与适应视图时回到原始比例。文档只保存素材引用、显示尺寸与坐标，不保存 base64 或临时 `blob:` URL。

**连线规则**

- 只允许类型匹配的连接：`prompt → generator.prompt`、`image|folder-ref → generator.references`、`generator.result → image`。
- `generator.prompt` 最多 1 条输入边；`generator.references` 可有多条并集，提交任务时按路径/哈希去重。
- 生成成功时，后端创建素材，前端在生成节点右侧创建 `image` 结果节点与 `result` 边。一次重跑追加新结果节点，不覆盖旧结果。
- PhotoCraft 编辑不直接改原图节点，而是创建一个 `origin: "photocraft-edit"` 的子节点，并保留 `derivedFromAssetId` / 会话记录。

**撤销/重做**

- 仅记录文档修改命令：增删节点/边、移动、改文案、换素材、版本切换等；用 `canvas-core` 的逆命令或 Immer patches 实现，历史限制 100 步，不持久化。
- 运行中的生成节点被删除时，能取消则取消；无法取消而结果晚到的，只进入项目素材库的「最近生成」，不自动在画布上复活节点，避免和用户的撤销意图冲突。
- 后端写入素材库不可撤销；删除节点只是解除引用，物理清理由 GC 完成。

### 5.3 SQLite 主要表

| 表 | 关键字段 | 说明 |
|---|---|---|
| `projects` | `id`, `name`, `document_json`, `schema_version`, `thumbnail_asset_id`, `created_at`, `updated_at` | 文档唯一权威副本；列表页可另存缩略图引用 |
| `assets` | `id`（哈希）, `sha256`, `mime`, `width`, `height`, `bytes`, `original_name`, `source_kind`, `created_at` | 素材元数据；同一内容只存一份 |
| `folders` | `id`, `path`, `path_canonical`, `recursive`, `created_at`, `last_scan_at`, `status` | 用户授权的本地文件夹根 |
| `folder_entries` | `folder_id`, `rel_path`, `size`, `mtime_ns`, `width`, `height`, `thumb_key`, `status` | 文件夹索引缓存，可重建；不复制原文件 |
| `prompts` | `id`, `pack_id`, `title`, `text`, `tags_json`, `category`, `favorite`, `created_at`, `updated_at` | 仅存用户自建/覆盖项；内置包只读，从 bundle 加载 |
| `providers` | `id`, `name`, `base_url`, `models_json`, `capabilities_json`, `key_ref`, `created_at` | 不存 API Key 明文；`key_ref` 指向凭据库条目 |
| `generation_jobs` | `id`, `project_id`, `node_id`, `provider_id`, `request_json`（脱敏）, `status`, `error_json`, `provider_request_id`, `created_at`, `finished_at` | 队列与历史；输入快照以 asset id 记录 |
| `edit_sessions` | `id`, `project_id`, `source_node_id`, `result_node_id`, `handoff_rel_dir`, `status`, `managed_doc_path`, `last_version`, `created_at`, `updated_at` | PhotoCraft 会话与版本映射 |

启动时执行带版本号的 SQL migration；升级前自动生成一份 `workspace.db.bak`（保留最近两份）。若迁移失败，拒绝写入并提示恢复备份，不能静默清库。

### 5.4 素材库规则

- **写入**：先写到 `assets/tmp/`，校验图片头与可解码性，计算 SHA-256，再原子移动到最终路径，最后在 SQLite 中登记。重复哈希直接复用。
- **读取**：前端只拿 `asset://local/<assetId>` 形式的自定义协议 URL；后端按 asset id 查路径并流式返回，不接受 URL 里带任意路径。缩略图单独走 `thumbs` 缓存。
- **外部源**：本地文件夹里的文件在被用于生成或 PhotoCraft 编辑前**不复制**。提交任务时把参考图复制为内容寻址的「输入快照」，记录在每个生成任务中。这样文件夹后来被改动不影响历史任务追溯；新的生成则读取文件夹当前内容。
- **GC**：删除节点不立即删文件。周期性标记「当前文档、版本历史、历史生成记录、PhotoCraft 版本」仍引用的素材，未引用且超过保留期（默认 7 天，设置可改）的才清理；运行中任务和编辑会话引用的素材永不清理。删除项目时提供「仅删项目」或「同时删除专属素材」。

### 5.5 自动保存与崩溃恢复

- 前端文档变更后 800 ms 防抖保存；切换项目、窗口失焦、关闭前强制 flush。保存请求带单调递增的 `revision`，后端拒绝旧 revision 覆盖新 revision。
- 画布内容保存在 SQLite 事务内；素材文件先落盘再更新引用。应用异常退出后，重新打开项目读取最后一次成功保存的 revision，素材文件仍可访问。
- 单实例运行（Tauri single-instance）：再次启动只激活已有窗口。若数据库被其他进程占用，提示并停止写入，不退回浏览器缓存或静默另存。
- 每个项目每 10 分钟或每 50 次保存轮转一份最近 5 份文档备份，可从项目设置恢复。

---

## 6. 核心功能设计

### 6.1 无限画布

- `@xyflow/react` 负责视口平移/缩放、节点拖放、框选、边渲染、小地图；业务节点是自定义 React 组件，位置/尺寸/业务字段都以 `ProjectDocument` 为准。
- 交互：滚轮以指针为中心缩放（5%–400%），空格 + 左键或中键拖动画布，双击空白处打开快速添加菜单，`Ctrl+0` 适应全部内容。
- 节点选择后右侧出现检查器；图片/生成节点提供悬浮操作条（运行、在 PhotoCraft 编辑、另存为、复制、用作参考、删除）。按钮仅在 hover/选中时出现，不用大面积底色常驻。
- 新增节点时放在当前视口中心附近，自动寻找不重叠位置；从提示词库插入且当前选中生成节点时，可直接创建连线。
- 性能策略：仅渲染视口附近节点的缩略图；图片节点统一使用缩略图，预览/导出时加载原图；超过约 300 个节点时开启边简化（非选中边不计算动态路径）和 memo 化。若实测仍不达标，再替换视口渲染层，文档模型不变。

### 6.2 预设提示词

**提示词包格式（`schemaVersion: 1`）**

```json
{
  "schemaVersion": 1,
  "id": "builtin.studio",
  "name": "影棚与自然光人像",
  "version": "1.0.0",
  "license": "原创内容，随应用分发",
  "prompts": [
    {
      "id": "window-portrait",
      "title": "窗边自然光人像",
      "text": "窗边自然光人像，浅景深，柔和色调，皮肤质感自然",
      "category": "人像",
      "tags": ["自然光", "浅景深"]
    }
  ]
}
```

- 内置包以只读 JSON 放在 `packages/prompt-packs/`，启动时由后端校验（id 唯一、字段长度上限、总条数上限、无未知必填字段）并载入；每条记录登记作者与许可。
- 用户可在「提示词库」里新建、编辑、删除、收藏自己的提示词；导入 JSON 时先校验再入库，必须有大小限制（如单文件 ≤ 2 MB、最多 2000 条），不执行其中任何脚本或 HTML。
- 侧边面板支持分类、标签筛选，以及标题/正文/标签的包含搜索（先用简单的 Unicode 不区分大小写匹配；数据量增长后再考虑 FTS）。
- 点击提示词卡片上的「添加到画布」创建 `prompt` 节点；卡片上「用此提示词生成」创建 Prompt → Generator 并定位到该处，参数沿用上次选择。插入后的节点是可编辑副本，带来源标记但不与库保持同步。
- 提示词文本在节点和预览中一律按纯文本渲染。首版不做 `{{变量}}` 模板替换；这是后续增强，避免与模型自身的花括号语法混淆。

### 6.3 本地文件夹作为参考图

这是本应用相对参考项目的重点增量，必须处理好权限、变更和大目录。

**用户流程**

1. 在左/右侧「本地文件夹」面板点「添加文件夹」，用系统原生目录选择器选一个目录；应用登记为 `FolderSource`，开始后台扫描。
2. 面板按图片文件列表显示缩略图、文件名、尺寸、状态。用户可在此浏览，也可点「添加到画布」创建 `folder-ref` 节点绑定该文件夹。
3. `folder-ref` 节点显示文件夹名、图片数量和缩略图网格（例如每页 24 张），每张图可勾选；勾选集合按相对路径存入节点 `selectedPaths`。节点上可「全选当前页」「清空」「更换文件夹」「刷新」。
4. 将 `folder-ref` 的 `refs` 端口连到 `generator.references`，或在生成节点检查器里把文件夹节点选为参考。生成时后端取勾选集合的**当前文件内容**；不存在或已不是有效图片的文件给出明确错误。
5. 双击文件夹里的缩略图可额外生成一个普通 `image` 节点（引用同一个本地文件），适合只想用单张图或想直接查看大图的场景。

**扫描与索引**

- 支持格式：JPEG、PNG、WebP、BMP、GIF（首帧）、TIFF；AVIF/HEIC 视 `image` 编解码能力与平台测试结果再列入。默认不递归子目录，节点设置中可勾选「包含子文件夹」。不跟随符号链接/重解析点，避免循环和越权读取。
- 忽略隐藏/系统文件、临时文件（如 `~$*`、`.tmp`、Office 锁文件），跳过解码失败的项并记录原因，不因单张坏图中断整个扫描。
- 首次扫描写入 `folder_entries`，大目录分页返回（每页 100–200 条）。缩略图**按可见性懒生成**，后台并发度受限（默认 2–4 个任务，避免占满机械硬盘）；指纹用 `rel_path + size + mtime`，文件变化即失效旧缩略图。
- 图片尺寸读取与 EXIF 方向修正由后端完成，前端只收元数据。默认跳过超大文件（例如 > 64 MiB 或单边 > 12000 px，可在设置中调整）并在列表中标明「不处理」，避免用户误选后生成失败。

**监听与变化**

- 使用 `notify` 监听每个已注册文件夹，事件防抖约 400 ms；新增/修改的文件重新入索引并懒生成缩略图，删除/重命名的条目标记为 `missing`。
- Windows 的 `ReadDirectoryChangesW` 缓冲区溢出或网络盘/部分同步盘不报事件时，触发一次对账扫描。前台重新聚焦该节点或用户点「刷新」也可手动对账。
- 文件夹权限丢失、盘符下线、文件夹被移动：节点保留已有勾选路径并显示「文件夹不可用」，不自动删除用户的选择；恢复后可继续使用。
- 生成前校验所有选定路径仍位于该文件夹根内，防止通过相对路径（`..`、符号链接）逃逸。用规范化路径与文件 ID（如可用）做二次校验。

**性能目标（需实测校准）**

- 5,000 张图片的文件夹首次索引在 10 秒量级完成元数据登记，缩略图不阻塞 UI；打开节点后首屏缩略图在 1 秒内出现（热缓存更快）。
- 应用关闭或崩溃后不保留监听句柄；重启时对标记为「正在使用」的文件夹做一次轻量对账。

### 6.4 图片生成

**渠道配置**

- 设置页新增渠道：名称、Base URL、API Key、模型列表（手动添加或从兼容的 `/models` 拉取）、能力标记：是否支持图生图/编辑、最多参考图数、支持的尺寸/数量。
- API Key 保存后前端只拿得到 `hasKey + 掩码提示`；更换/删除是单独命令。后端日志只打印渠道 id、模型、耗时、状态码，不打印 Authorization，也不把完整错误响应原样写入日志文件（可在 UI 中展示脱敏后的上游错误）。
- 首版实现 `OpenAICompatibleImagesProvider`：
  - 无参考图：`POST {baseUrl}/images/generations`，JSON 请求；
  - 有参考图：`POST {baseUrl}/images/edits`，multipart；图片由后端读取本地文件/素材，必要时按渠道能力转成 PNG/JPEG，限制总大小。
  - 兼容不同的响应形态（`data[].b64_json` 或 `data[].url`）；下载结果 URL 由后端完成，设超时与大小上限，不把远程 URL 直接当永久素材引用。
- 不在首版支持用户自定义脚本、浏览器直连或任意请求模板。`ImageProvider` trait + 渠道能力表为后续接入其他协议留出口。

**任务状态机**

```text
queued → preparing → submitting → running → downloading → succeeded
                     │             │           │
                     └─────────────┴───────────┴──→ failed / canceled / interrupted
```

- 任务由生成节点上的「生成」触发；后端先固化输入：提示词快照、参考图素材快照（内容寻址）、模型与参数、渠道 id，写入 `generation_jobs` 后再入队。应用重启后，`queued` 且尚未提交的可继续；处于 `submitting/running/downloading` 的统一标记为 `interrupted`，**不自动重发**，因为可能已经计费但结果未知，由用户手动重试。
- 并发默认 2（设置可调）；同一节点运行中不可再次触发；不同节点可并行。取消操作尽量中止连接，已提交给上游的请求无法撤回时在 UI 中说明，晚到结果不创建节点。
- 失败错误分类：配置错误（缺 key、模型不支持编辑/多图）、上游拒绝（4xx，尽量保留上游说明）、网络/超时、结果解析失败、磁盘写入失败。UI 在生成节点内显示可操作的简短原因，并提供「重试」。
- 成功后为每张图写素材并创建结果节点；任务记录 `inputSnapshotAssetIds` 与 `outputAssetIds`，支持「用相同输入再跑一次」，但会生成新任务与新素材，不复用旧结果。
- 结果节点可「另存为」导出原图；导出走系统保存对话框。

### 6.5 PhotoCraft 双向链路

**检测与设置**

- 设置页「PhotoCraft」：显示状态（未检测到 / 已就绪 / 版本不兼容 / 路径无效）、路径、版本、「选择 PhotoCraft 可执行文件」与「重新检测」。
- 检测顺序：用户显式设置 → 注册表 App Paths 与常见安装目录 → 都不行则由用户选择可执行文件。保存前检查文件存在、是 PE 可执行文件且文件名/版本信息符合预期。允许用户手动指定，不自动从网上下载安装。
- 记录兼容性：优先测试最新稳定 Release（当前为 `0.24.6`）的 x64 与 ARM64 包；适配层通过 `engine.commands` / `session.list` 等探测所需能力，不支持时进入降级模式而不是卡死。

**核心概念：一次「编辑会话」= 一个来源节点 + 一个结果节点**

- 用户选中一张图片（生成结果、上传图或已有 PhotoCraft 版本），点击「在 PhotoCraft 编辑」，后端创建 `edit_session`：
  - `handoff/sessions/<sessionId>/source.png`：从当前选中版本复制而来，**永不修改画布素材库中的原素材**；
  - `handoff/sessions/<sessionId>/outbox/`：供手动取回时写入新导出；
  - 数据库记录会话、源素材哈希、结果节点、已知文件指纹和 PhotoCraft 文档路径。
- 一次会话对应画布上的一个子节点「PhotoCraft 修改」；每次成功取回向该节点的 `versions` 追加一个版本（新素材），`currentVersion` 指向最新。用户可切回旧版本预览、再次编辑或另存。来源节点不变。
- 用户从当前版本再次点「在 PhotoCraft 编辑」会开启新会话/新子节点，形成可追溯的编辑链。原始生成记录始终可查。

**受管 PhotoCraft 实例**

```text
PhotoCraft.exe
  --control <空闲回环端口>
  --control-token-file <handoff 父目录>\control\<instanceId>.token
  --automation-read-root  <handoff 目录>
  --automation-write-root <handoff 目录>
```

- 优先使用**本应用自己启动并管理的实例**，与用户平时打开的 PhotoCraft 分开；应用不关闭、不重启、不杀用户自己启动的 PhotoCraft，也不读取用户普通实例的配置目录和 token。退出本应用时不强制结束受管 PhotoCraft，以免丢用户未保存的编辑；保存连接描述（pid、port、token 文件路径）供下次启动时尝试重连。
- 一个受管实例服务当前应用的所有编辑会话（多个标签页）；handoff 根目录同时授予读写，且只包含本应用生成的文件。每个会话的路径都经过 `sessions/<uuid>/...` 白名单校验。
- 启动后轮询 TCP 可连接并完成 challenge 认证（超时约 15–20 秒；启动慢时可延长并显示进度）。每条连接首帧认证，优先使用 `auth.challenge` + HMAC，不采用明文 token 认证；请求 id 单调递增；空闲超过约 30 秒的连接主动丢弃后重连。
- 只读请求（`session.list`、`ui.inspect`）在连接断开后可安全重试一次；写请求（`app.open`、`app.save`）在「可能已发出但未获回复」时**不自动重发**，先重新查询会话状态再决定。

**启动编辑（`begin_edit`）**

1. 前端 `invoke("photocraft_begin_edit", { nodeId, version })`。
2. 后端确认 PhotoCraft 可用，复制源素材到会话 `source.png`（临时文件 + 原子重命名），登记会话。
3. 若受管实例未运行：启动它并等待认证。若实例已有本会话文档：`session.list` 检查后 `ui.focus`；否则发送 `app.open { "path": "sessions/<id>/source.png" }`（相对 handoff 读写根）。
4. 发送 `ui.focus` 把窗口带到前台。前端显示「已在 PhotoCraft 打开」及「回到本应用后会自动同步」的提示。
5. 后端开始监听该会话目录内 `.png/.jpg/.jpeg/.webp/.tif/.tiff/.psd` 等受支持保存结果的文件变化，只处理会话目录内、事件发生后稳定下来的文件。

**结果同步：两条路径**

- **主路径（自动）：** PhotoCraft 打开的是 handoff 目录中的文件，且该目录同时是读写根，用户在 PhotoCraft 中 Ctrl+S 应写回同一目录。文件监听检测到变化后，防抖并等待文件可读、大小/mtime 稳定，校验能完整解码后，写入素材库、追加版本、更新子节点，并发出前端事件。监听覆盖 `source.*`、`outbox/*` 及会话目录中实际打开的文档路径，不假设 `app.save` 后文档路径一定不变。P0 必须验证 PhotoCraft 对 PNG 的就地保存行为及是否出现格式选项对话框。
- **手动路径（保底，UI 必须有）：** 图片编辑节点和版本视图提供「取回最新版本」。后端先用 `session.list` 确认活动文档属于本会话（按路径/文档名匹配）并尝试 `ui.focus`；然后调用 `app.save { "path": "sessions/<id>/outbox/pull-<n>.png" }`，再由后端读取该文件入素材库。若当前活动文档不是本会话（用户切到别的标签页），返回可理解的错误并提示先切回，不导出错图。该操作会把 PhotoCraft 当前内存中的修改（即使还没保存）导出成新版本。
- 同一份内容被监听与手动取回同时发现时，以内容 SHA-256 去重，不产生重复版本。
- 如果用户用「另存为」保存到 handoff 之外，自动监听无法发现；UI 提示使用「取回最新版本」，或直接另存后拖回画布。不要扫描用户全盘找文件。

**降级模式**

- 如果受管实例启动失败、认证失败或版本探测显示控制接口不兼容：仍可通过系统 Shell 用 PhotoCraft 打开 `source.png`（普通启动会走 PhotoCraft 自己的单实例机制，把文件交给已运行实例或启动新实例）。此时只依赖文件监听完成回传，「取回最新版本」按钮禁用并解释原因。
- 如果 PhotoCraft 未安装：按钮不隐藏，点击后弹出安装/选择路径引导；允许用户先复制或另存图片。

**时序示意**

```text
Canvas 后端                    handoff 目录                     PhotoCraft（受管实例）
    │  写 source.png  ───────────────▶ │                                  │
    │  app.open("sessions/x/source.png") ────────────────────────────────▶ │
    │                                                                      │ 用户编辑
    │ ◀──── ReadDirectoryChangesW：source.png / outbox 变化 ── 写文件 ────── │ Ctrl+S
    │  校验、哈希、入素材库 → 追加版本                                        │
    │                                                                      │
    │  「取回最新版本」：session.list 确认活动文档                           │
    │  app.save("sessions/x/outbox/pull-n.png") ─────────────────────────▶ │
    │ ◀──────────── 读取 outbox/pull-n.png，入素材库，追加版本 ────────────── │
```

**安全与生命周期细节**

- token 文件预创建在仅当前用户可访问的 `handoff\control\` 目录并收紧 ACL；控制端口只绑定 `127.0.0.1`，不暴露到局域网；连接前验证 pid/进程名仍为受管 PhotoCraft。
- 每次 `app.open` / `app.save` 的路径都限制在 `handoff/sessions/<当前会话>/` 内，拒绝绝对路径、`..`、重解析点逃逸。不调用任何接受环境路径的 `file.*` 引擎命令。
- 应用崩溃后残留的 handoff 会话：重启时根据 `edit_sessions` 恢复关联；超过 30 天且对应节点版本均已被删除的会话目录可清理。素材库已有版本副本，不依赖 handoff 长期存在。
- 图像可能很大：入素材库前检查解码尺寸，防止解压炸弹；保留 PNG 透明通道，JPEG 导出转为 RGB；不在文件仍被 PhotoCraft 写入时读取半成品。

---

## 7. 界面与交互

### 7.1 主界面布局

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ 项目名 ▾   提示词库   本地文件夹        撤销 重做        设置  在 PhotoCraft 编辑 │
├───────────────┬──────────────────────────────────────────┬─────────────────┤
│ 左侧面板       │                                          │ 右侧检查器        │
│ 提示词 / 文件夹 │              无限画布                     │ 当前节点属性       │
│ 搜索、分类     │   [Prompt] ──▶ [Generator] ──▶ [Image]    │ 模型、参数、版本    │
│ 列表 / 缩略图  │        [Folder Ref] ──┘                  │ 状态与操作         │
├───────────────┴──────────────────────────────────────────┴─────────────────┤
│ 最近保存状态 · 生成任务数 · 缩放比例 · 小地图                                  │
└────────────────────────────────────────────────────────────────────────────┘
```

- 左侧面板可折叠，提示词库与本地文件夹为两个标签页；空项目时直接展示三个入口：「从提示词开始」「添加本地文件夹」「直接生成」。
- 右侧检查器随选中对象变化；生成节点参数尽量精简，首屏只露出模型、尺寸/比例、数量、参考图摘要，其余放「更多」。
- 顶栏与画布工具栏遵循参考项目的轻量原则：扁平、透明底、弱边界，选中态才使用底色；全部图标用统一图标库，不用 emoji 代替。
- 浅色/深色主题均使用语义色变量；节点类型有低饱和度识别色，但正文对比度达到 WCAG AA。

### 7.2 快捷键

| 操作 | 快捷键 |
|---|---|
| 平移画布 | 空格 + 拖动，或中键拖动 |
| 缩放 / 适应内容 / 100% | 滚轮；`Ctrl+0`；`Ctrl+1` |
| 选择全部 / 复制 / 粘贴 / 复制副本 | `Ctrl+A` / `Ctrl+C` / `Ctrl+V` / `Ctrl+D` |
| 删除选中 | `Delete` / `Backspace`（输入框聚焦时不触发） |
| 撤销 / 重做 | `Ctrl+Z` / `Ctrl+Y` 或 `Ctrl+Shift+Z` |
| 运行选中的生成节点 | `Ctrl+Enter` |
| 在 PhotoCraft 编辑选中的图片 | `Ctrl+E` |
| 保存 / 关闭弹层 | `Ctrl+S`（强制落盘）/ `Esc` |

输入法组合期间不触发画布快捷键；菜单、弹窗、图片预览内不触发画布快捷键。

### 7.3 关键状态与反馈

- 生成节点：未配置模型 → 缺提示词/参考图提示 → 排队中 → 生成中 → 成功/失败/已中断。状态在节点内和检查器中都能看到。
- 文件夹节点：扫描中（进度）→ 可用 → 部分图片失效 → 文件夹不可用；失效项保留勾选但标红，并提供「移除失效项」。
- PhotoCraft 节点：编辑中（PhotoCraft 已打开）→ 已同步新版本（带时间与版本序号）→ 取回失败（保留错误与重试）；Toast 只做短暂提示，持久状态留在节点上。
- 破坏性操作（删除项目、清空选择、移除文件夹）有确认；删除单个节点可撤销，不需要确认。

---

## 8. Windows 双架构交付

### 8.1 构建矩阵

| 渠道 | Rust 目标 | 系统要求 | 产物 | 构建 runner |
|---|---|---|---|---|
| x64 | `x86_64-pc-windows-msvc` | Windows 10 22H2+ / 11 x64 | NSIS 安装包、便携 ZIP（可选） | `windows-latest` / `windows-2025` |
| ARM64 | `aarch64-pc-windows-msvc` | Windows 11 ARM64 | NSIS 安装包、便携 ZIP（可选） | `windows-11-arm` 原生 runner；或 x64 交叉编译 + 真机验证 |

- 构建机需要 VS 2022/2026 的 MSVC 桌面 C++ 工具链及对应 ARM64 生成工具，`rustup target add aarch64-pc-windows-msvc`。Tauri 文档说明 ARM64 的 NSIS 安装器本身可能以 x86 运行在模拟层，但安装出的**应用二进制是原生 ARM64**；CI 要校验最终主程序与 Rust 库的 PDB/PE 架构。
- 以 NSIS 为主：默认按用户安装（`currentUser`），无需管理员权限；数据放 `%LOCALAPPDATA%`。MSI 作为可选项，不在 MVP 阻塞发布。
- WebView2 使用在线引导（download/embed bootstrapper）。Windows 10 1803+ 与 Windows 11 通常已带运行时；离线环境另提供带离线运行时的安装变体或文档说明。安装前检测 WebView2 缺失时给出清晰提示。
- 应用 Manifest 声明 `longPathAware`；测试长路径、中文路径、带空格路径和 OneDrive 占位文件（后者若同步占位导致读取失败，要有可理解的错误）。

### 8.2 依赖与 ARM64 规则

- 所有 Rust crate 必须能对两个 MSVC 目标编译。`rusqlite(bundled)` 的 C 编译、`ring`/rustls 的加密后端、`image` 的纯 Rust 编解码器在引入时都要过双架构 CI。
- 不允许假设「x64 的 DLL/EXE 可以直接被 ARM64 进程加载」。PhotoCraft 是独立进程，x64 版可在 ARM64 上模拟运行，但优先检测并使用 ARM64 版。
- CI 的 ARM64 job 必须实际启动应用、运行核心 Rust 集成测试并做冒烟；只交叉编译不算通过。发布前至少在真实 Windows 11 ARM64 设备和 Snapshot/VM 上手动验收一次。

### 8.3 签名、更新与发布

- 使用 Authenticode 证书签名主程序、卸载器与安装包，并加时间戳；未签名产物只用于内部测试。签名能提升信任度但不能保证绕过 SmartScreen 声誉，发布说明里要提醒。
- 自动更新放在 P1：Tauri updater 使用独立签名密钥，更新清单按架构分文件，禁止 x64 包更新 ARM64 应用。首版可先做「检查新版本 → 打开下载页」。
- 版本号遵循 SemVer；升级数据库 schema 前先备份。发布渠道分 `stable` 与内部 `beta`，beta 用来验证 PhotoCraft 新版本兼容性。
- 发布产物同时提供 `SHA256SUMS`，并把测试所用 PhotoCraft 版本写进 Release Notes。

### 8.4 CI 关卡

1. `pnpm lint`、`pnpm typecheck`、`vitest`；`cargo fmt --check`、`cargo clippy -D warnings`、`cargo test`。
2. x64 与 ARM64 两端 `pnpm tauri build` 成功，生成安装包与 SHA-256。
3. Web 层 Playwright 关键流程（使用模拟 IPC）通过；Rust 侧模拟模型服务与模拟 PhotoCraft 控制服务器用例通过。
4. 手动发布清单：两端安装/卸载/升级、文件夹监听、真实 PhotoCraft 打开/保存/取回、渠道真实生图、凭据未泄露、断网与崩溃恢复。

---

## 9. 安全与隐私

| 风险 | 措施 |
|---|---|
| 越权读取本地文件 | 前端只传 `folderId + relPath` / `assetId`；后端规范化并校验根目录；不跟随重解析点；IPC 不提供任意路径读取命令 |
| Tauri 权限过宽 | capabilities 最小化，只开放必要窗口与插件能力；禁用不需要的 shell/HTTP 插件；CSP 禁止远程脚本，只允许本地资源和 `asset:` 图片 |
| API Key 泄露 | 凭据库存储；只在 Rust 请求中使用；前端只返回是否已配置；不写日志、不进导出包、不进崩溃报告 |
| PhotoCraft 控制通道被冒用 | 端口仅绑定回环；challenge 认证优先；token 文件收紧 ACL；连接前校验 pid/进程；写路径严格限制在会话 handoff 目录 |
| 不可信提示词/导入 JSON | 按纯文本渲染；Zod/手写校验拒绝超大、字段非法、重复 id 的数据；不执行脚本、不自动打开链接 |
| 远程图片 URL / 上游响应过大 | 后端下载有超时、重定向限制、最大字节数和解压尺寸上限；验证是图片后才入库 |
| 上游错误或日志含敏感信息 | UI 展示经过长度限制和脱敏的错误；落盘日志不写 Authorization、完整提示词和图片字节；提供「打开日志目录」而非自动上传 |
| 崩溃与数据损坏 | WAL + 事务保存 + 迁移备份 + 项目备份；启动时校验最近文档与引用素材，发现缺失引用显示占位而不是清空节点 |

默认不收集遥测。若未来加入崩溃上报或使用统计，必须显式同意、说明内容，并提供本地关闭开关。

---

## 10. 测试与验收

### 10.1 测试层次

- **纯逻辑（Vitest，`canvas-core`）**：文档解析/迁移、连线规则、撤销重做、复制粘贴重映射 id、节点放置、提示词包校验。
- **Rust 单元/集成**：素材原子写入与去重、GC 保留规则、SQLite 迁移与备份、文件夹扫描/过滤/对账（临时目录）、缩略图、路径越权拒绝、生成适配器（本地 mock HTTP：JSON 生图、multipart 编辑、b64/url 两种响应、超时/429/畸形响应）、PhotoCraft 控制客户端（模拟 TCP 服务器验证 challenge、超时、重连，不发送半成品位图）。
- **前端交互**：Testing Library 覆盖提示词插入、文件夹多选、生成状态；Playwright 用 mock IPC 跑完整画布流程和键盘操作。
- **真实集成（手动 + 可选夜间任务）**：真实 PhotoCraft + 临时 handoff 目录完成「打开 → 修改 → Ctrl+S / 取回 → 新版本」；真实渠道各跑一次文生图与参考图编辑。
- **Windows 专项**：中文/空格/长路径、只读文件、文件被占用、文件夹删除与恢复、盘符断开、系统缩放 125%/150%、浅深主题、ARM64 原生进程确认。

### 10.2 验收场景（MVP 完成标准）

1. 在干净的 x64 与 ARM64 机器上安装并启动；创建项目、添加提示词、添加本地文件夹、勾选两张图、连接生成节点并成功生成，重启应用后节点、图片和参数完整恢复。
2. 删除/重命名文件夹中一张已选图片，节点显示失效标记；重新放入同名有效图片或重新勾选后可以继续生成；失效图片不会让整个任务静默只用剩余图片。
3. 生成任务运行中关闭应用再打开：未提交的任务可继续，已提交状态显示「已中断」，不会自动重复扣费。
4. 对生成图片点击「在 PhotoCraft 编辑」：已安装时能打开正确图片；在 PhotoCraft 修改并保存后，画布子节点出现新版本且原节点不变；切换版本可预览；「取回最新版本」在没有 Ctrl+S 的情况下也能拿到当前修改。
5. 卸载/指定错误 PhotoCraft 路径时，点击编辑给出清晰引导；控制协议失败时仍可用直接打开 + 文件监听完成手工回传。
6. 渠道 API Key 在数据库、导出包、前端状态和日志中均不以明文出现；删除 Key 后需要重新输入。
7. 通过系统导出的项目包在另一台机器导入后，提示词、画布结构、素材与版本可用；外部文件夹引用在目标机器显示为「需重新授权」而不泄露原路径内容。
8. 两端安装包均通过签名校验；ARM64 包主程序为 ARM64，基本流程在实体 ARM64 设备上通过。

### 10.3 性能目标（首轮实测后校准）

- 300 个节点、400 条边、约 100 张可见缩略图时，平移缩放无明显卡顿（目标 ≥ 50 fps，参考级硬件）。
- 5,000 张图片文件夹不阻塞 UI；缩略图任务并发受限；滚动列表不重复解码已缓存缩略图。
- 应用冷启动到可操作 < 3 秒（不含首次 WebView2 安装）；打开 50 个节点的项目 < 1 秒。
- 以上以 x64 中端机和 Windows 11 ARM64 设备各一台实测记录，结果写入版本测试报告。

---

## 11. 里程碑与任务拆分

估算前提：单人全职、已有基础前端/Rust 能力、不含 UI 视觉设计外包；单位为粗略人周，仅用于排期参考。

| 阶段 | 时间 | 主要交付 | 退出条件 |
|---|---|---|---|
| **P0 技术验证** | 3–5 天 | ① Tauri 空壳在 x64 + ARM64 构建启动，SQLite/缩略图/文件夹监听最小样例；② 真实 PhotoCraft 控制通道实验：启动、认证、打开 PNG、Ctrl+S 行为、`app.save` 取回、单实例与降级；③ 一个 OpenAI 兼容渠道文生图/参考图编辑连通；④ 确认 PhotoCraft x64/ARM64 安装包与可执行文件名 | 四条链路均有可复现记录；PhotoCraft 保存行为、退出码/端口/文档路径等未知项关闭；若控制协议不可用，确定降级为主路径 |
| **P1 基础与画布** | 2 周 | 项目管理、SQLite 迁移/备份、素材库与 asset 协议、`canvas-core` 文档/命令/撤销、画布节点渲染、主题与快捷键、提示词库与节点 | 能创建/保存/恢复含提示词与图片节点的项目；文档单元测试通过 |
| **P2 文件夹参考与生成** | 2 周 | 文件夹扫描/索引/监听/缩略图/文件夹节点、渠道设置与凭据库、生成适配器与队列、结果落盘与节点状态、输入快照 | 验收场景 1、2、3、6 通过，双架构构建通过 |
| **P3 PhotoCraft 集成** | 1.5 周 | 检测与设置、受管实例生命周期、challenge 客户端、编辑会话、文件监听同步、手动取回、版本子节点、降级模式、错误处理 | 验收场景 4、5 通过；真实 PhotoCraft 在 x64 与 ARM64 上完成编辑链路 |
| **P4 加固与发布** | 1.5 周 | 性能优化与虚拟化、GC、导出/导入项目包、安装包与签名、CI 双架构、ARM64 真机验收、文档与发布说明 | 验收场景 1–8 全部通过；签名安装包可交付 |

建议先做 P0，再决定是否调整后续范围。P0 若发现 PhotoCraft 在 ARM64 或控制通道上有阻断问题，MVP 仍可交付「直接打开 + 文件监听 + 手动取回」的弱联动版本，不阻塞其他模块。

---

## 12. 风险与应对

| 风险 | 影响 | 应对 |
|---|---|---|
| PhotoCraft 处于 early alpha，控制方法/参数/错误结构变化 | 联动失效 | 独立适配层、能力探测、兼容版本表；文件监听 + 直接打开为不依赖控制协议的保底；P0 与每次升级前跑契约测试 |
| PhotoCraft 就地保存行为与文档不一致（格式选项弹窗、另存路径变化、不写回原文件） | 自动回传失败 | P0 实测；监听整个会话目录；手动「取回最新版本」通过 `app.save` 导出；最坏情况提示用户另存并拖回画布 |
| 某些 OpenAI 兼容渠道不支持 `/images/edits`、多参考图或返回格式不同 | 生成失败/体验落差 | 渠道能力表、启动前校验、清晰错误；首版只承诺标准协议；后续按真实渠道补适配器 |
| ARM64 原生依赖缺包或运行时崩溃 | 无法交付 ARM64 | 从 P0 起双目标 CI；禁止 x64-only 辅助程序；ARM64 runner + 真机验收；对原生依赖设准入门槛 |
| 大文件夹扫描/缩略图拖慢应用 | 卡顿、耗电 | 后台分页索引、懒缩略图、并发限制、可取消任务、事件对账；性能目标实测 |
| 用户误以为应用会修改或上传整个文件夹 | 信任问题 | 文件夹只读、按选择使用、界面明确显示「仅读取所选图片」；提交前显示将上传的参考图数量；文档说明数据去向 |
| 生成任务重复提交导致重复计费 | 费用/投诉 | 运行中禁用重复触发；「结果未知」状态不自动重发；重试由用户确认；UI 显示任务状态 |
| 文件锁/权限/磁盘满导致素材或版本丢失 | 数据损坏 | 临时文件 + 原子提交 + 哈希校验；失败保留任务与错误；启动校验引用；迁移/项目备份 |
| MVP 范围膨胀成 infinite-canvas 全功能复刻 | 延期 | 以第 1.1 节为唯一范围基线；视频、Agent、插件、云同步进入后续路线图，不插入 P1–P4 |

---

## 13. 后续演进（不进入 MVP）

1. **更多模型渠道**：异步任务型 API、更多图片模型协议、渠道健康检查与模型能力自动探测；再评估可视化自定义请求模板（需解决安全与调试成本）。
2. **提示词增强**：变量表单、版本历史、团队共享包、从用户已授权来源定期更新；中文分词全文检索。
3. **画布增强**：多画布标签、分组/框架、对齐吸附、自动布局、评论标记、提示词链式批处理；按性能数据决定是否换 WebGL 渲染层。
4. **PhotoCraft 深度联动**：分层 `.pcraft` 工作文件往返、把画布参考图送入已有图层、在 PhotoCraft 保存后把 PSD 版本留在素材库；仍以外部协议为准，不强行 fork。
5. **更多创作类型**：视频/音频节点、Agent 助手、MCP/插件体系——只有在前四条闭环稳定并验证用户需求后再做。
6. **平台扩展**：macOS / Linux；Windows 32 位仅在确有需求时评估。
7. **发布工程**：自动更新、灰度渠道、可选且合规的崩溃报告。

---

## 14. 需要产品确认的事项

以下按默认值推进，若与预期不符请在开发前调整：

1. **「x86」是否就是 x64？** 本计划按 64 位 Intel/AMD 处理，不含 32 位 x86。
2. **PhotoCraft 是否接受「用户自行安装、应用检测联动」？** 还是希望安装包内置/代装？（内置会带来体积、升级与商标/分发责任，不建议 MVP 做。）
3. **首版模型渠道是否只做 OpenAI 兼容 Images API？** 是否有必须优先支持的特定服务商/协议？
4. **内置提示词包由谁提供内容并确认授权？** 计划中只放少量示例/原创包；如果已有目标提示词清单，需要在 P1 前给出并确认许可。
5. **界面语言只做简体中文是否可接受？** 是否需要在首版同时提供英文？
6. **是否有真实 Windows 11 ARM64 测试设备？** 若没有，需要在 P0 安排云主机/借用设备，否则 ARM64 只能做到「构建通过」，不能算可发布。

---

## 附录：参考资料

- infinite-canvas：<https://github.com/basketikun/infinite-canvas>（MIT；README、`AGENTS.md`、`apps/docs`、`packages/workbench`，调研日 `main`）。
- PhotoCraft：<https://github.com/storytold/photocraft>（MIT 或 Apache-2.0 双许可；README、`docs/architecture.md`、`docs/control-protocol.md`、`docs/mcp.md`、`docs/development.md`、`docs/releasing.md`）。
- PhotoCraft 最新 Release（调研日为 `v0.24.6`，含 `windows-x64` 与 `windows-arm64` 的 MSI/便携 ZIP）：<https://github.com/storytold/photocraft/releases>。
- Tauri Windows 安装器与 ARM64 构建：<https://v2.tauri.app/distribute/windows-installer/>。
- Tauri 前置条件与 WebView2：<https://v2.tauri.app/start/prerequisites/>。
- GitHub Actions Windows ARM64 runner（`windows-11-arm`）：<https://docs.github.com/en/actions/reference/runners/github-hosted-runners>。

### 调研事实核对提示

PhotoCraft 的集成细节来自其仓库文档，不是本项目的承诺。进入 P0/P3 时请重新检查：

- 已安装的 PhotoCraft 版本是否仍支持 `--control`、`--control-token-file`、`--automation-read-root`、`--automation-write-root`；
- `app.open`、`app.save`、`session.list`、`ui.focus` 的参数与返回结构；
- challenge 认证、限流、超时、空闲断开时间是否变化；
- 对 PNG 就地保存、`app.save` 导出后活动文档路径的行为；
- Windows x64 / ARM64 的 Release 资产与可执行文件名。
