# Message Gateway

轻量、模块化、支持三容器独立部署与单文件二进制运行的个人信息聚合与智能转发平台（Bun Workspace Monorepo）。

## 架构概览

平台拆分为三个独立模块与一个共享契约包，详见 [`docs/architecture.md`](docs/architecture.md) 与完整计划书 [`docs/plan.md`](docs/plan.md)：

- **`apps/mail-collector`** (`:3100`) — 邮箱采集层（IMAP 轮询、UID 游标、本地 Outbox）
- **`apps/webhook-hub`** (公网 `:3000` / 管理与内部 `:3001`) — 双端口物理隔离的统一接收、本地脱敏、可降级旁路 AI 与路由中枢
- **`apps/chat-gateway`** (`:3200`) — 多平台推送网关（腾讯官方 QQ Bot HTTP API + Telegram Bot HTTP API + 引导式绑定 + 重试/死信队列）
- **`apps/launcher`** — 单文件二进制启动器（支持 `--mode=all|collector|hub|gateway`）
- **`packages/shared`** (`@mg/shared`) — 共享 Zod 契约、版本 SSOT 与静态托管基础设施

## 快速开始

### 前置依赖

- [Bun](https://bun.sh/) `>= 1.4.4`

### 安装依赖与激活本地 Git Hooks

```bash
bun install --frozen-lockfile
bun run hooks:install
```

### 根级常用命令

所有构建、运行、日志与守护进程状态统一归拢于根目录 `out/`：

```bash
# 运行统一质量门禁（拓扑与版本一致性 + Prettier + tsc + ESLint/LSP 语义检查 + 测试 + Vite 构建）
bun run quality

# 开发模式（HMR）：端口与 bun run start 完全一致——mail-collector :3100 / webhook-hub :3001 / chat-gateway :3200
# 页面由 Vite 热更新，/api 与 /internal 代理到隐藏的后端进程；支持 --only mail-collector|webhook-hub|chat-gateway
# chat-gateway 以 --local 模式运行，自动生成并持久化本机密钥
bun run dev

# 前台启动（托管已构建的 out/dist 静态产物，无 HMR）
bun run start

# 后台守护进程管理（状态写入 out/run/*.json，日志写入 out/logs/*.log）
bun run start -- --daemon
bun run status
bun run stop
bun run restart -- --daemon

# 仅构建三个前端管理后台至 out/dist/<service>/
bun run build

# 运行单元测试
bun run test

# 自动格式化
bun run format
```

### 启用本地隐私识别

在 Webhook Hub 管理端的隐私脱敏页找到 **AstrLink Guard**，选择一种安装方式。安装完成后才能打开检测开关。

- **自动下载**。服务端从 [Hugging Face](https://huggingface.co/QuantumNous/astrlink-guard) 获取约 39 MB 的固定版本文件。
- **手动安装**。按卡片中的链接下载 `tokenizer.json`、`model_int8.onnx`、`model_int8.onnx_data`，保留文件名，将三者放到卡片显示的服务器目录中，点击「检测并安装」。远程管理时，目录位于运行 Webhook Hub 的主机上。

两种方式都会校验文件长度和 SHA-256。启用后立即加载模型，显示「运行中」即可使用「测试识别」检查脱敏结果。测试文本由 Webhook Hub 本地处理，无需配置 AI 服务。

高级设置中的置信度阈值默认为 80%，调低可能增加误报。默认空闲 5 分钟后释放会话并显示「待命」，下次需要检测时自动加载。选择常驻内存可避免空闲卸载。关闭检测会保留文件，删除模型会同时关闭检测。

在高级设置的「忽略的 Guard 实体标签」中点击快捷标签，或输入 `url`、`ip_address`、`private_date` 等标签后按回车，再保存设置。忽略列表默认为空。被忽略的内容可能以原文发送给 AI，独立的正则脱敏规则仍然生效。

模型缺失、校验失败或推理异常时，消息仍按现有正则规则脱敏并继续处理。此时姓名、住址等依赖上下文的信息可能传给 AI 服务。如需暂停外发，请关闭全局 AI 开关。

自行编译单文件程序时，用两个 `--asset` 参数分别嵌入 `onnxruntime-web/dist/` 下的 `ort-wasm-simd-threaded.wasm` 和 `ort-wasm-simd-threaded.mjs`，或将 `MG_ORT_WASM_DIR` 指向包含这两个文件的目录。模型权重单独保存在数据目录的 `models/astrlink-guard/<revision>/` 下。

## 文档导航

- [`docs/plan.md`](docs/plan.md) — 产品蓝图、接口契约、SQLite 表设计与分阶段里程碑
- [`docs/architecture.md`](docs/architecture.md) — 模块边界、Core File Map 与硬约束
- [`docs/quality.md`](docs/quality.md) — 统一质量门禁能力矩阵、版本选型依据与验证记录
- [`AGENTS.md`](AGENTS.md) — 面向 AI Coding Agent 的工程契约
