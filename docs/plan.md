# Message Gateway — 架构设计与开发计划书

> 本文档记录平台的整体蓝图、接口契约、数据模型规划与分阶段演进里程碑。当前仓库处于**空壳与质量门禁初始化阶段**，具体业务需求细化与任务拆解将在需求最终敲定后落入 `docs/tasks/`。

## 1. 项目愿景与核心原则

打造一套**轻量、模块化、支持三容器独立部署与单文件二进制运行**的个人信息聚合与智能转发平台，实现「多源采集 → 隐私边界脱敏 → 可降级 AI 旁路分析 → 抽象频道路由 → 多平台可靠推送」的完整闭环。

### 核心硬约束

1. **三层解耦**：`Mail Collector`（纯采集）、`Webhook Hub`（纯接入/脱敏/AI/路由）、`Chat Gateway`（纯推送/重试），模块间仅通过标准 HTTP JSON 契约通信，零共享数据库。
2. **隐私边界**：本地规则脱敏**强制执行于任何云端 AI 调用之前**，原始验证码、密钥、银行卡/凭证绝不出网发送给第三方大模型。
3. **主链路高可用**：旁路 AI 严格限时（默认 8s）且异常/超时自动降级直发；推送层内置 SQLite 持久化重试队列与死信重发机制。
4. **物理安全隔离**：全平台仅 `Webhook Hub` 的公网接入端口暴露外网，三模块管理后台与模块间内网 API 独立监听内网端口。
5. **双轨交付**：以「三模块独立 Docker 容器」为生产一等公民，同时原生兼容 `bun build --compile` 跨平台单文件二进制（Linux / Windows / macOS）。
6. **单产物根与工程纪律**：所有构建产物、二进制、覆盖率、守护进程 PID（`out/run/`）与日志（`out/logs/`）统一输出至根目录 `out/`；所有项目文档归拢于 `docs/`。

---

## 2. 技术栈与 Workspace 组织

| 层级                   | 选型                                                  | 说明                                                                                                                                                          |
| :--------------------- | :---------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 运行时与语言           | Bun `>=1.4` + TypeScript 6.0.x（strict）              | 原生 `bun:sqlite`、`fetch`、`bun build --compile` 跨平台单文件打包                                                                                            |
| HTTP 框架              | Hono                                                  | 轻量路由与中间件，统一适配磁盘静态资源与单文件内嵌资源                                                                                                        |
| 契约与校验             | Zod v4                                                | `@mg/shared` 跨模块共享 Schema，配置 fail-fast                                                                                                                |
| 数据持久化（业务阶段） | `bun:sqlite` + Drizzle ORM (`drizzle-orm/bun-sqlite`) | 每模块独立 SQLite（`WAL` + `busy_timeout=5000` + `foreign_keys=ON`）+ 标准 SQL 迁移                                                                           |
| 邮件采集（业务阶段）   | `imapflow` + `mailparser`                             | 纯 JS 实现（无 `.node` 原生插件，兼容 `--compile`），支持 `UIDVALIDITY`                                                                                       |
| 推送通道（业务阶段）   | 原生 `fetch` + `telegramify-markdown`                 | 腾讯官方 QQ Bot HTTP API（单聊/群聊主动推送 1000 条/天）+ Telegram Bot HTTP API（3800 字智能分片 + 纯文本降级）；OneBot v11 作为可选扩展 Provider（默认关闭） |
| 前端后台               | React 19 + Vite 8 + Tailwind CSS v4                   | 独立单页应用构建至 `out/dist/<service>/`，由对应 Bun 后端直接托管                                                                                             |

### Workspace 结构

- `packages/shared` (`@mg/shared`)：共享契约、版本 SSOT、安全/表达式/运行时工具（零业务耦合）
- `apps/mail-collector` (`@mg/mail-collector`)：邮箱采集服务 + Web 后台（默认端口 `:3100`）
- `apps/webhook-hub` (`@mg/webhook-hub`)：双端口 Webhook 中枢（公网 `:3000` / 管理与内部 `:3001`）+ Web 后台
- `apps/chat-gateway` (`@mg/chat-gateway`)：多平台推送网关 + Web 后台（默认端口 `:3200`）
- `apps/launcher` (`@mg/launcher`)：单文件二进制极薄启动器（支持 `--mode=all|collector|hub|gateway`）
- `scripts/ctl.mjs`：根目录原生运维与质量门禁入口（`start`/`stop`/`restart`/`status`/`build`/`quality`/`commit-msg`/`commit-range`）

---

## 3. 模块间 HTTP 契约规划

### 3.1 统一鉴权与追踪头

- **模块间内网接口**：`Authorization: Bearer <INTERNAL_API_TOKEN>` + `X-Request-Id: <uuid>`。
- **公网 Webhook 接口**（仅 `Webhook Hub :3000`）：`ALL /hooks/:sourceKey`，支持按接入源配置 IP 限流与 `none | token(header/query/bearer) | hmac(sha256/sha1/sha512 + timestamp anti-replay)`。
- **管理后台认证**（仅内网端口）：`ADMIN_PASSWORD` 登录签发 HMAC-SHA256 `HttpOnly` Cookie；生产/Docker 模式下 `SESSION_SECRET`/`ENCRYPT_KEY`/`INTERNAL_API_TOKEN` 缺失时 fail-fast。

### 3.2 内部标准事件（`CanonicalEvent v1`）

核心字段：`schemaVersion`, `eventId`, `idempotencyKey`, `sourceType` (`email`/`sms`/`webhook`/`custom`), `sourceKey`, `occurredAt`, `receivedAt`, `sender` (`name`, `address`, `platformId`), `title`, `content`, `tags`, `metadata`。

### 3.3 模块间端点

- **Collector → Hub**：`POST /internal/v1/events`（`202 Accepted`，按 `idempotencyKey` 去重）
- **Hub → Gateway（频道同步）**：`GET /internal/v1/channels`
- **Hub → Gateway（推送投递）**：`POST /internal/v1/dispatch`（`202 Accepted`，按 `(dispatchId, bindingId)` 幂等）

---

## 4. 数据模型规划（独立 SQLite + WAL）

### 4.1 `mail-collector.db`

- `mail_accounts`：多邮箱 IMAP 凭据（`secret_enc` AES-256-GCM 加密）、服务商预设、轮询周期、初始化策略、预留 `auth_type`/`oauth_config_enc`。
- `mailbox_cursors`：`UNIQUE(account_id, folder)`，持久化 `uid_validity` 与 `last_uid`。
- `push_outbox`：本地出站缓冲，Hub 临时不可达时自动退避补推。
- `poll_logs`：轮询执行记录。

### 4.2 `webhook-hub.db`

- `sources`：接入源、入站验签、Adapter 映射配置（预设 + dot-path）、`pipeline`/`reply` 模式。
- `redaction_rules`：本地规则/正则脱敏，三态作用域（`apply_to_ai` / `apply_to_push` / `apply_to_audit`）。
- `ai_providers`：OpenAI 兼容 Chat Completions 多节点配置与超时阈值。
- `routing_rules`：优先级排序条件规则、AI 旁路策略与降级动作、目标频道别名、消息模板。
- `event_audits`：全链路审计日志（支持一键导入 Dry-Run 重放）。

### 4.3 `chat-gateway.db`

- `provider_accounts`：QQ 官方 Bot / Telegram Bot /（可选）OneBot v11 凭证与代理。
- `channel_aliases`：抽象频道别名（如 `otp_fast`、`daily_digest`）。
- `channel_bindings`：别名到具体平台目标的一对多绑定关系。
- `delivery_jobs`：持久化投递队列、退避重试与死信箱（`dead_letter`），支持后台一键重发。

---

## 5. 核心能力与交互设计要点

### 5.1 本地脱敏 + 可降级旁路 AI + Dry-Run 模拟台

1. 入站校验 → Adapter 归一为 `CanonicalEvent` → **本地正则脱敏生成 `aiSafeEvent`**（绝不向云端模型发送原始验证码/密钥/证件号）。
2. Fast-Path 规则（如高优先级验证码）可直接跳过 AI 零延迟推送。
3. 需要 AI 分析时限时调用（默认 8s `AbortController`），返回结构化 `{ summary, category, urgency, shouldNotify, tags }`；超时/异常/格式校验失败时立即按规则降级直发并记录 `ai_status`。
4. **Dry-Run 模拟台**：输入原始报文或导入审计样本，内存模拟 5 个阶段并高亮脱敏 Diff，不落库、不真实发送。

### 5.2 QQ 官方 Bot & Telegram 引导式配置向导

摒弃手动修改 JSON 与翻日志查 OpenID 的复杂方式，在 Chat Gateway 后台提供 **4 步引导向导**：

1. 填入 `AppID` + `AppSecret`（或 TG `Bot Token`），点击「验证凭证」实时校验。
2. 点击「开始绑定（120 秒）」生成一次性 6 位绑定码（如 `BIND 482910`），后端按需拉起临时 QQ Gateway WebSocket（或 TG 短时 `getUpdates`），用户发消息后自动捕获 `user_openid`/`group_openid`/`chat_id` 并立即关闭临时连接（日常推送纯 HTTP、零常驻长连接）；也保留专家模式直接手填。
3. 关联抽象频道别名。
4. 点击「发送测试推送」实时校验主动消息可达性并输出中文错误排查提示。

---

## 6. 双轨交付方案

1. **Docker Compose（生产推荐）**：三模块各自独立多阶段 `Dockerfile`（`oven/bun:1` → `oven/bun:1-slim`），统一接入私有桥接网络 `mg-internal`；仅 `webhook-hub:3000` 暴露给公网反代，其余管理端口绑定 `127.0.0.1`。
2. **跨平台单文件二进制（`bun build --compile`）**：通过 `apps/launcher` + `--asset` 内嵌三份 `out/dist/<service>` 与 SQL 迁移文件，支持 `--target=bun-windows-x64 | bun-darwin-arm64 | bun-darwin-x64 | bun-linux-x64 | bun-linux-arm64`，运行支持 `--mode=all|collector|hub|gateway` 与 `--data-dir`。

---

## 7. 演进里程碑规划（待需求最终确认后再拆解具体任务切片）

- **M0（当前已完成初始化）**：空壳 Workspace、统一 `out/` 产物根、根级生命周期控制器、`project-quality` 统一质量门禁、Git Hooks、CI/Release 工作流与基线文档。
- **M1**：Chat Gateway MVP（QQ 官方 Bot + Telegram 推送、引导式绑定向导、频道别名映射、重试队列与死信箱、管理后台）。
- **M2**：Webhook Hub MVP（双端口隔离、接入源与 Adapter、本地三态脱敏、可降级旁路 AI、路由规则、审计日志、Dry-Run 调试台、管理后台）。
- **M3**：Mail Collector MVP（IMAP 轮询、UID/UIDVALIDITY 游标、本地 Outbox 断线缓冲、连接与文件夹探测、管理后台）。
- **M4**：双轨交付闭环（三模块 `Dockerfile`、`docker-compose.yml`、单文件二进制打包与全链路联调）。
- **M5（Phase 2）**：Gmail / Microsoft 365 OAuth2、OneBot v11 可选 Provider、定时汇总 Digest、勿扰时段（DND）与配置导入导出。
