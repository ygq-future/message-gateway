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

## 文档导航

- [`docs/plan.md`](docs/plan.md) — 产品蓝图、接口契约、SQLite 表设计与分阶段里程碑
- [`docs/architecture.md`](docs/architecture.md) — 模块边界、Core File Map 与硬约束
- [`docs/quality.md`](docs/quality.md) — 统一质量门禁能力矩阵、版本选型依据与验证记录
- [`AGENTS.md`](AGENTS.md) — 面向 AI Coding Agent 的工程契约
