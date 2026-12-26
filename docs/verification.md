# 验证状态与待办验收清单

> 更新日期：2026-12-26。本文件记录哪些链路已经通过自动化验证、哪些必须在真实环境（真实 PhotoCraft、真实模型渠道、真实签名与 ARM64 设备）上补充手测。

## 本机环境

- 操作系统：Windows 11 家庭版，**ARM64 主机**（`OSArchitecture = Arm64`）
- 本地 Node.js `v23.9.0`（x64，在 ARM64 上模拟运行）、pnpm `11.15.1`
- Electron 45.8.2（x64 包，模拟运行）、sharp 0.35.6（win32-x64 预编译）
- 没有 Rust / MSVC 工具链 → 采用 plan.md §3.2 的 Electron + TypeScript 路线

## 已通过自动化验证的链路

| 链路 | 验证方式 | 证据 |
|---|---|---|
| 画布文档、连线、撤销重做、版本链、布局 | Vitest（`packages/canvas-core`） | 24 项通过 |
| 项目保存 revision 冲突、备份轮转、项目包导出导入（不含密钥/外部路径） | Vitest + 临时数据目录 | `test/main/projects.test.ts` |
| 素材入库去重、BMP 转 PNG、缩略图、`asset://` 协议、GC 保留规则 | Vitest + sharp | `test/main/assets.test.ts` |
| 文件夹扫描过滤、分页搜索、失效/恢复、监听、路径越权与 junction 逃逸 | Vitest + 临时目录 + chokidar | `test/main/folders.test.ts` |
| 提示词包校验/导入/导出/只读、渠道与 API Key 保护（DB/WAL/密文文件均无明文） | Vitest | `test/main/prompts-providers.test.ts` |
| OpenAI 兼容生成：JSON 文生图、multipart 编辑（单图 `image`/多图 `image[]`）、`b64_json` 与 `url` 下载、失败分类、取消、重启恢复、重跑 | Vitest + 本地 mock HTTP 服务 | `test/main/generation.test.ts` |
| PhotoCraft 控制客户端：challenge + HMAC、服务端证明校验失败即断开、写请求不自动重试、只读重试、`timeout: not run` 与 `timeout: no reply` 语义 | Vitest + 模拟 TCP 服务器 | `test/main/controlClient.test.ts` |
| PhotoCraft 服务：受管实例参数与 token 文件、`app.open`、监听回传、哈希去重、`app.save` 手动取回、活动文档校验、降级直接打开、未安装引导错误码、检测顺序 | Vitest + 模拟受管 PhotoCraft 控制服务器 | `test/main/photocraftService.test.ts`、`test/main/detect.test.ts` |
| 前端完整创作流程（提示词 → 生成 → PhotoCraft 子节点/版本/取回/撤销重做 → 文件夹参考连接 → 带参考图生成 → 保存） | Vitest + jsdom + Mock Bridge | `test/renderer/app-flow.test.tsx` |
| Mock IPC 契约、格式化与 zh-CN 文案资源完整性 | Vitest + jsdom | `test/renderer/mockBridge.test.ts`、`utils.test.ts` |
| Web 构建产物端到端流程 | Playwright（Chromium，Mock Bridge，2 项通过） | `tests/e2e/specs/canvas.spec.ts`：提示词生成 → PhotoCraft 子节点/版本/取回/撤销重做 → 刷新恢复 → 导出/删除；本地文件夹参考图勾选、连接、带参考图生成 |
| 真实 Electron 运行时（开发机，x64 模拟） | `pnpm smoke:electron`（Playwright `_electron`） | preload 白名单桥、窗口标题、新建项目、从提示词库添加提示词节点、自动保存、`assets:importBuffer` + `assets:get`（SQLite 登记）、`asset://` 协议加载 sharp 生成的缩略图（`<img>` 加载成功）、关闭并重启后自动恢复项目与节点；全程无页面错误 |
| GitHub Actions CI（commit `877cae2`） | `quality`、`Windows x64 installer`、`Windows arm64 installer` 全部成功 | 质量关卡在 `windows-latest` 通过（lint / typecheck / 主进程 + 渲染层测试 / Electron 构建 / Playwright）；x64 与原生 `windows-11-arm` 上的 ARM64 构建均生成 NSIS 安装包，`scripts/verify-pe-arch.mjs` 校验解包后的 `Canvas.exe` 为目标架构，并上传 `Canvas-x64-installer`（122.7 MB）与 `Canvas-arm64-installer`（116.4 MB）及 `SHA256SUMS-<arch>.txt` |
| 本地 NSIS 打包（x64） | `electron-builder --win --x64` | 生成未签名 `Canvas-0.1.0-x64-setup.exe`（129,013,298 字节，SHA-256 `9c530c929d9903ea25c117387a7f27ad3a50b1854de5dad081fc36ce31169d1e`）；`win-unpacked/Canvas.exe` PE machine = x64 |
| GitHub Release `v0.1.0`（tag 运行 `51930195443`，全部成功） | `quality` + `Windows x64 installer` + `Windows arm64 installer` + `Publish GitHub Release` | 发布 <https://github.com/junglecola001/canvas/releases/tag/v0.1.0>：`Canvas-0.1.0-x64-setup.exe`（129,035,680 字节，SHA-256 `8402eb1808161ae473f3903bc8f74b210ccb7f20da347f6f005005f9160ae69d`）、`Canvas-0.1.0-arm64-setup.exe`（122,453,600 字节，SHA-256 `146d3f7af0af00217d6b1f35e7ea3b057a12cd4774ea285306469ec9ff7f1764`）与 `SHA256SUMS*.txt`；下载后本地复核校验值一致 |
| 安装包品牌与架构复核（2026-12-26） | 7z 解包两个 Release 安装包 + PE 校验 + 图标提取 + 打包后启动冒烟 | 安装器版本信息：`ProductName=Canvas`、`CompanyName=Canvas`、`LegalCopyright=Copyright © 2026 Canvas`、`FileVersion=0.1.0`；安装器与安装后的 `Canvas.exe` 图标均为 Canvas 自有橙色画布图标（非 Electron 默认）；解包后应用目录只含 `Canvas.exe`（x64 包 PE machine=x64，arm64 包 PE machine=arm64），`resources/app.asar.unpacked` 含 sharp 原生模块；从 x64 安装包解出的 `Canvas.exe` 实际启动成功（标题 `Canvas`、`app:info` 返回 `name=Canvas, version=0.1.0, arch=x64`、preload 桥可用、无页面错误） |

## P0 待关闭事项（真实环境）

| # | 事项 | 状态 | 说明 / 操作建议 |
|---|---|---|---|
| 1 | 真实 PhotoCraft 控制通道：`--control <port> --control-token-file … --automation-read-root … --automation-write-root …` 启动、challenge 认证、`app.open`、`ui.focus` | ⏳ 待手测 | 安装 PhotoCraft `v0.24.6`（x64 或 ARM64 包），在设置中选择 `PhotoCraft.exe`；新建图片节点点「在 PhotoCraft 编辑」；检查 `handoff/sessions/<id>/source.png` 是否打开 |
| 2 | 真实 PhotoCraft 对 PNG 的 Ctrl+S 就地保存行为（是否弹出格式选项、是否写回原路径） | ⏳ 待手测 | 在 PhotoCraft 修改后 Ctrl+S，观察画布是否出现「PhotoCraft 修改 v1」子节点与 Toast |
| 3 | 真实 `app.save` 取回与活动文档校验（`session.list` 返回结构） | ⏳ 待手测 | 修改后不保存直接点「取回最新版本」。若返回结构不同，调整 `controlClient.ts` 的 `extractSessionsFromList` / `findActiveSessionPath` 并补一份真实返回样例到测试 |
| 4 | 受管 PhotoCraft 与用户普通实例互不干扰；退出本应用不结束受管实例；重启后重连 | ⏳ 待手测 | 分别启动普通实例与受管实例，退出 Canvas 后确认受管 PhotoCraft 仍在；重新打开 Canvas 再编辑同一会话 |
| 5 | 控制通道失败时的降级路径（直接打开 + 文件监听） | ✅ 模拟验证 / ⏳ 真机手测 | 可在设置中填一个不存在的控制端口/临时改名 exe 的 `--control` 行为模拟；真实场景下可用防火墙规则或旧版 PhotoCraft 验证 |
| 6 | 真实 OpenAI 兼容渠道文生图与参考图编辑各跑一次（含 429 / 401 的错误展示） | ⏳ 待手测 | 设置 → 模型渠道 → 添加（Base URL / API Key / 拉取模型 / 开启图生图与参考图上限）→ 画布生成；确认日志与数据库中没有 API Key 明文 |
| 7 | PhotoCraft x64 / ARM64 Release 资产与可执行文件名确认 | 部分完成 | 调研日 GitHub Release 同时提供 `windows-x86_64` 与 `windows-arm64`（最新为 nightly `v0.24.6-nightly.*`）；真实安装包文件名以 Release 资产为准，检测逻辑当前期望文件名包含 `PhotoCraft` 且为 `.exe` |

## 发布前待办（P4）

- [ ] **代码签名**：配置 Authenticode 证书，签名主程序、卸载器、NSIS 安装包并加时间戳；在 Release Notes 中说明 SmartScreen 声誉提示。
- [x] **x64 安装包构建**：CI `windows-latest` 与本机均已生成 NSIS 安装包；PE 架构校验通过。安装/卸载/升级的人工验证仍建议在干净的 x64 机器上做一遍。
- [x] **ARM64 原生安装包构建**：CI `windows-11-arm` 原生 runner 上 `pnpm test`、Electron 构建、`electron-builder --win --arm64` 与 `verify-pe-arch.mjs arm64` 全部通过（`Canvas-arm64-installer` 116.4 MB）。
- [ ] **真实 ARM64 设备人工验收**：本机为 Windows 11 ARM64，但本地依赖以 x64 模拟运行；CI 的原生 ARM64 runner 已自动化验证构建与测试，仍需在实体 ARM64 设备上安装 `Canvas-0.1.0-arm64-setup.exe` 并走一遍验收场景 1、4、5。
- [ ] **Windows 专项手测**：中文/空格/长路径、只读文件、文件被占用、文件夹删除与恢复、盘符断开、系统缩放 125%/150%、浅色/深色主题、单实例与双开。
- [ ] **性能实测**：5,000 张图片文件夹首次索引耗时、300 节点/400 边平移缩放帧率、冷启动到可操作时间、打开 50 节点项目耗时；结果写入版本测试报告并校准 README 中的目标值。
- [ ] **真实项目包跨机导入**：导出 `.canvas.zip` 在另一台机器导入，确认提示词、节点结构、素材与版本可用，外部文件夹节点显示「需重新授权」。
- [ ] **NSIS 按用户安装**在无管理员权限账户下的安装/卸载路径验证；WebView2 缺失时的在线引导提示。

## 已知限制（MVP 范围内接受）

- PhotoCraft 保存的 `.psd` 暂不入素材库（只记录日志）；PNG/JPEG/WebP/TIFF/BMP 支持。
- 内置提示词为原创示例（4 包 32 条），正式内容需产品确认授权后替换。
- 本地文件夹单图节点（`localRef`）暂不支持直接「另存为」，需先入素材库（用作参考/生成后再另存）。
- 自动更新、`.pcraft` 分层往返、视频/音频节点、Agent/MCP、插件市场不在 MVP 范围。
