<div align="center">

# Message Gateway

轻量、单进程、隐私优先的个人通知聚合与智能转发平台。  
将 **邮件采集 · Webhook 接入 · 可逆隐私脱敏 · AI 摘要分流 · 多端推送** 收敛进一个 Bun 服务与单个 SQLite 数据库。

[![License: MIT](https://img.shields.io/badge/License-MIT-black.svg)](LICENSE)
[![CI](https://github.com/ygq-future/message-gateway/actions/workflows/ci.yml/badge.svg)](https://github.com/ygq-future/message-gateway/actions/workflows/ci.yml)
[![Bun >=1.4](https://img.shields.io/badge/Bun-%3E%3D1.4-fbf0df?logo=bun&logoColor=000)](https://bun.sh/)
[![TypeScript 7.1](https://img.shields.io/badge/TypeScript-7.1-3178c6?logo=typescript&logoColor=fff)](https://www.typescriptlang.org/)

</div>

---

## 核心特性

- **双端口安全隔离**：`:3000` 仅暴露健康检查与 Webhook 接入（`/health`、`/hooks/:sourceKey`），可放心映射公网；`:3001` 托管完整管理控制台与 `/api/*`，默认仅监听本机回环地址；支持通过 `WEBHOOK_HUB_ADMIN_BASE_PATH` 将控制台与 API 挂载到反向代理子路径。
- **统一消息源**：支持多邮箱 IMAP 实时/轮询采集（按需仅拉取正文文本段、不下载附件二进制，并在推送中汇总附件信息；HTML 正文清洗后保留主要链接；含跨账号正文去重，并可从原邮箱按 UID 完整重放单封邮件）与通用 Webhook / Shoutrrr（Beszel 等）接入，共用同一套通知规则与审计链路；路由规则可按 Webhook 适配器格式（JSON / Form / Text / Android SMS）细分过滤；Webhook Key 支持重命名并自动同步关联规则与记录。
- **可逆隐私脱敏**：在发往 AI 前于本地完成正则与可选 **AstrLink Guard**（INT8 ONNX，按需下载约 39 MB、空闲自动卸载）敏感实体替换；超长 URL 在检测与窗口切分前压缩、投递前还原；Guard 支持多线程 WASM 并在正则已覆盖全文时跳过推理；占位符映射仅驻留请求内存、绝不落盘，AI 返回后在本地还原再投递。
- **AI 分析与快判分流**：支持 OpenAI 兼容节点按紧急度筛选与摘要生成，并内置可选的 **System One** 双门控快判服务；Dry-Run 与生产共用同一评估管线；AI 失败时自动回退原文转发 / 暂停 / 丢弃，绝不静默丢消息。
- **代理健康监控与告警**：持续探测全局与各模块自定义代理，控制台实时展示健康状态并支持测试；不可用代理会被阻止保存；代理故障/恢复、邮箱采集异常/持续无法连接与投递死信会通过直连回退直接告警。
- **多端机器人推送**：支持 **Telegram Bot** 与 **QQ 官方 Bot**；同一机器人可绑定多个私聊与群聊目标，提供一键复制 `BIND` 口令的临时监听绑定、接收组批量投递与失败重试。
- **极致轻量的双轨交付**：
  - **Docker 镜像**：无 `node_modules` 的 bundle 运行时，冷启动约 `271 ms`、空闲内存约 `50 MiB`。
  - **单文件可执行程序**：支持 Windows / Linux / macOS；Windows `.exe` 为无终端窗口的原生 HiDPI 系统托盘应用，双击即自动打开浏览器控制台。
- **安全与备份**：TOTP 两步验证（2FA）与恢复码、AES-256-GCM 加密凭据与原始报文、可设口令的加密配置导出/预览/导入；导入前自动探测备份全局代理，支持代理重配/归一化，合并导入在备份代理不可达时保留当前可用主机代理。

## 架构概览

```mermaid
flowchart LR
  Mail[IMAP 邮箱] --> Core[Message Gateway\n单进程 Bun + SQLite]
  WH[Webhook / Shoutrrr :3000] --> Core
  Core --> Redact[本地可逆脱敏\nRegex + 可选 Guard]
  Redact --> AI[可选 AI / System One]
  AI --> Restore[本地还原占位符]
  Restore --> Bot[Telegram / QQ Bot]
  UI[管理控制台 :3001] <--> Core
```

## 快速开始

### 方式一：Docker Compose（推荐服务端部署）

```bash
git clone https://github.com/ygq-future/message-gateway.git
cd message-gateway
cp .env.example .env   # 填入 ADMIN_PASSWORD / SESSION_SECRET / ENCRYPT_KEY
docker compose up -d --build
```

- 预构建镜像（GHCR）：
  - 默认 `slim`（保留 `sh` 便于排障）：`ghcr.io/ygq-future/message-gateway:latest`
  - 极简 `distroless`（无 shell、无包管理器与开发工具）：`ghcr.io/ygq-future/message-gateway:distroless`
- 公网 Webhook 入口：`http://<server>:3000/health`（仅放行 `:3000` 到公网）
- 管理后台：`http://127.0.0.1:3001`
- 数据持久化：单卷 `./data:/app/data`（包含 `message-gateway.db` 与按需下载的模型文件）

> 本机自用时也可在 `.env` 中设置 `MG_LOCAL_MODE=1` 跳过固定密钥，首次打开网页直接设置管理员密码。

### 方式二：单文件可执行程序（Windows 桌面便携 / Linux / macOS）

从 [GitHub Releases](https://github.com/ygq-future/message-gateway/releases) 下载对应平台产物，或从源码构建：

```bash
bun install --frozen-lockfile
bun run build
bun run build:binary                        # 构建当前宿主平台至 out/bin/
bun run build:binary -- --target=bun-linux-x64
```

- **Windows**：直接双击 `message-gateway-bun-windows-x64.exe` 即可——无黑框终端、自动打开浏览器、常驻右下角高分屏系统托盘；数据默认保存于同目录 `data/`。
- **Linux / macOS**：

```bash
chmod +x ./message-gateway-bun-linux-x64
./message-gateway-bun-linux-x64 --local --data-dir=./data
```

常用启动参数：`--local`（本地首次设密模式）、`--data-dir=<path>`、`--no-open`、`--no-tray`、`--version`。

### 方式三：本地开发

前置依赖：[Bun](https://bun.sh/) `>= 1.4`

```bash
bun install --frozen-lockfile
bun run hooks:install
bun run dev
```

打开 `http://127.0.0.1:3001` 首次设置管理员密码即可使用（密钥保存于 `data/.secrets.json`）。

## 常用命令

所有构建产物、缓存、守护进程 PID 与日志统一位于根目录 `out/`：

| 命令                                              | 说明                                                       |
| :------------------------------------------------ | :--------------------------------------------------------- |
| `bun run dev`                                     | 启动热更新开发服务器（控制台 `:3001` + Webhook `:3000`）   |
| `bun run build`                                   | 构建管理后台静态产物至 `out/dist/console/`                 |
| `bun run build:binary`                            | 使用 `bun build --compile` 构建独立可执行文件至 `out/bin/` |
| `bun run start` / `start -- --daemon`             | 前台或后台守护进程启动（托管 `out/dist/console/`）         |
| `bun run status` / `stop` / `restart -- --daemon` | 守护进程生命周期管理                                       |
| `bun run test`                                    | 运行全量单元测试                                           |
| `bun run format`                                  | 使用 Prettier 自动格式化代码                               |
| `bun run quality`                                 | 运行统一质量门禁（`-- --full` 强制全仓扫描）               |

## 实测参考指标

| 交付方式                         |                产物体积                |      冷启动至双端口就绪      |    空闲内存    |
| :------------------------------- | :------------------------------------: | :--------------------------: | :------------: |
| Docker 镜像（`distroless` 极简） | `192 MB`（CI 实测，无 shell/开发工具） |              —               |       —        |
| Docker 镜像（`slim` 默认）       | `291 MB`（CI 实测，含 `sh` 便于排障）  | `271 ms`（本地 debian 基准） |  `50.35 MiB`   |
| Windows x64 托盘 `.exe`          |              `114.49 MiB`              |         `300–383 ms`         | `77.04 MiB` WS |
| Linux x64 交叉编译单文件         |              `108.88 MiB`              |              —               |       —        |

## 进阶说明

### 代理与局域网接入

- 在「系统设置 → 网络与代理」配置全局 HTTP/HTTPS 代理，每个邮箱、AI 节点与机器人账号可独立选择「跟随全局 / 直连 / 自定义代理」。
- 后台定期探测全局与各模块自定义代理，在设置页显示健康状态并支持手动测试；探测失败的代理（含自定义代理）无法保存。
- 代理连续失败/恢复、邮箱采集异常与投递死信会作为系统告警直接经已配置机器人发送；代理故障、邮箱重连退避耗尽或非 IDLE 账号持续失败超过 5 分钟时优先经直连渠道（或直连绕过代理）发送，并带冷却去重。
- 备份导入会先探测备份中的全局代理；可在导入前重配全局代理或将导入的自定义代理归一化为「跟随全局」，合并导入遇到不可达备份代理时保留主机当前可用代理。
- 设置 `WEBHOOK_HUB_ADMIN_BASE_PATH=/console` 后，管理控制台、`/api/*`、会话 Cookie 与健康检查都会挂载到该子路径，供反向代理统一前缀转发。
- Webhook 监听支持绑定指定网卡 IPv4 或 `0.0.0.0`，通过 `http://<IP>:3000/health` 验证局域网可达性。

### 按需启用 AstrLink Guard 本地隐私识别

- Docker 镜像与单文件程序均**不内置** 39 MB 模型权重与 14.2 MB ORT WASM 运行时，保持交付包最小。
- 在「系统设置 → 隐私脱敏」中选择：
  1. **自动下载**：拉取固定版本文件（校验长度与 SHA-256）至 `<dataDir>/models/astrlink-guard/<revision>/`，ORT WASM 自动落盘至 `<dataDir>/models/ort/<version>/`。
  2. **手动安装**：按页面提示路径放入 `tokenizer.json`、`model_int8.onnx`、`model_int8.onnx_data` 后点击「检测并安装」。
  3. **远程服务**：直连自建 AstrLink Guard `/health` 与 `/detect`。
- 默认空闲 5 分钟后自动释放 ONNX 会话（可设为常驻内存）；模型异常时自动平滑降级为正则脱敏。

### 账号恢复与紧急解锁

```bash
bun scripts/ctl.mjs unlock-auth   # 解除登录锁定
bun scripts/ctl.mjs reset-2fa     # 重置两步验证
```

### 环境变量

完整模板见 [`.env.example`](.env.example)：

- `ADMIN_PASSWORD` / `SESSION_SECRET` / `ENCRYPT_KEY`：生产与 Docker 模式必填（缺失时 fail-fast 退出）
- `MG_LOCAL_MODE=1`：启用本机密钥模式（网页首次设置管理员密码）
- `MG_DATA_DIR`：覆盖数据目录（默认 `data/`，Windows `.exe` 默认为 `<exe 目录>/data/`）
- `WEBHOOK_HUB_PUBLIC_PORT`（默认 `3000`）/ `WEBHOOK_HUB_ADMIN_PORT`（默认 `3001`）
- `WEBHOOK_HUB_ADMIN_BASE_PATH`：可选，管理控制台与 API 的 URL 子路径前缀（如 `/console`）
- `MG_WEBHOOK_MAX_BODY_BYTES`（默认 `1 MiB`，范围 `4 KiB`–`32 MiB`）/ `MG_IMAP_MAX_MESSAGE_BYTES`（默认 `10 MiB`，范围 `64 KiB`–`100 MiB`）
- `MG_GUARD_WASM_THREADS`：可选，Guard ONNX WASM 线程数（默认逻辑核数一半、上限 4，范围 1–16；受限环境自动回退单线程）
- `MG_ORT_WASM_DIR`：可选，指定本地 `ort-wasm-simd-threaded.{wasm,mjs}` 目录

## 文档导航

- [`docs/plan.md`](docs/plan.md) — 产品蓝图、接口契约、SQLite 表设计与里程碑
- [`docs/architecture.md`](docs/architecture.md) — 模块边界、Core File Map 与工程约束
- [`docs/quality.md`](docs/quality.md) — 统一质量门禁能力矩阵与验证记录
- [`AGENTS.md`](AGENTS.md) — 面向 AI Coding Agent 的协作规范

## License

基于 [MIT License](LICENSE) 开源。
