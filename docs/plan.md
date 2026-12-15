# Message Gateway — 架构设计与开发计划书

> 本文档记录经过需求澄清与技术实证后敲定的完整架构蓝图、接口契约、脱敏与 AI 流水线、三模块后台功能及演进里程碑（页面交互细节允许在开发迭代中按实际体验微调）。具体垂直开发切片将在确认拆解后落入 `docs/tasks/`。

## 1. 项目愿景与核心原则

打造一套**轻量、模块化、支持三容器独立部署与单文件二进制运行**的个人信息聚合与智能转发平台，实现「多源采集 → 出网 AI 隐私脱敏与本地还原 → 可控可降级模块化 AI → 抽象频道路由 → 多平台可靠推送」的完整闭环。

### 核心硬约束

1. **三层解耦**：`Mail Collector`（纯采集）、`Webhook Hub`（纯接入/脱敏/AI/路由）、`Chat Gateway`（纯推送/重试），模块间仅通过标准 HTTP JSON 契约通信，零共享数据库。
2. **隐私防火墙与可逆还原**：脱敏的核心定位是**出网 AI 隐私防火墙**。任何离开内网发给外部大模型的文本必须先替换为一次性内存占位符（`HMAC-SHA256` 确定性派生）；AI 返回结果后在本地内存还原为真实值再推送给用户本人，映射表绝不落盘。关闭 AI 或走直通路由时零脱敏干预，保证个人验证码与原文完整送达。
3. **AI 完全可控且高可用**：支持全局总开关、来源/路由级开关及限时熔断降级（默认 8s 超时或异常自动按策略直发原文）；推送层内置 SQLite 持久化退避重试队列与死信箱。
4. **物理安全隔离**：全平台仅 `Webhook Hub` 的公网接入端口（`:3000`）暴露外网，三模块管理后台与模块间内网 API 独立监听内网端口。
5. **双轨交付**：以「三模块独立 Docker 容器」为生产一等公民，同时原生兼容 `bun build --compile` 跨平台单文件二进制（Linux / Windows / macOS）。
6. **响应式统一 UI 底座**：三个管理后台共享 `packages/ui`（`@mg/ui`），首日即内置明暗三态主题、强类型中英双语（`zh-CN`/`en-US`）、Linear/Vercel 高密度桌面风格与**完整移动端响应式适配**（详见 [`docs/ui-design-system.md`](ui-design-system.md)）。
7. **单产物根与工程纪律**：所有构建产物、二进制、覆盖率、守护进程 PID（`out/run/`）与日志（`out/logs/`）统一输出至根目录 `out/`；所有项目文档归拢于 `docs/`。

---

## 2. 技术栈与 Workspace 组织

| 层级                   | 选型                                                  | 说明                                                                                                                                                             |
| :--------------------- | :---------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 运行时与语言           | Bun `>=1.4` + TypeScript 6.0.x（strict）              | 原生 `bun:sqlite`、`fetch`、`bun build --compile` 跨平台单文件打包                                                                                               |
| HTTP 框架              | Hono 5                                                | 轻量路由与中间件，统一适配磁盘静态资源与单文件内嵌资源                                                                                                           |
| 契约与校验             | Zod v4                                                | `@mg/shared` 跨模块共享 Schema，配置 fail-fast                                                                                                                   |
| 数据持久化（业务阶段） | `bun:sqlite` + Drizzle ORM (`drizzle-orm/bun-sqlite`) | 每模块独立 SQLite（`WAL` + `busy_timeout=5000` + `foreign_keys=ON`）+ 标准 SQL 迁移                                                                              |
| 邮件采集（业务阶段）   | `imapflow` + `mailparser`                             | 纯 JS 实现（无 `.node` 原生插件，兼容 `--compile`），支持 `UIDVALIDITY`                                                                                          |
| 脱敏与隐私保护         | 自研零依赖确定性引擎 + 可选 AstrLink Guard (WASM)     | MVP 内置 Gitleaks 精选密钥 + 中文个人隐私规则（含 GB 11643 / Luhn 校验）与 `HMAC-SHA256` 确定性可逆占位符还原；M2.5 扩展可选 `QuantumNous/astrlink-guard`（39M） |
| AI 接入                | 原生 `fetch` 薄封装（OpenAI 兼容协议）+ Zod 容错提取  | 零重型 SDK 体积负担，支持多节点、`AbortController` 限时降级、自动剥离 Markdown 代码块；预留 `AiModule` 与自定义 `SearchProvider` 扩展位                          |
| 推送通道               | 原生 `fetch` + `telegramify-markdown`                 | 腾讯官方 QQ Bot HTTP API（单聊/群聊主动推送 1000 条/天，默认 `msg_type: 2` Markdown 并自动降级纯文本）+ Telegram Bot API（3800 字分片降级）；OneBot 可选         |
| 前端与共享 UI          | React 19 + Vite 8 + Tailwind CSS v4 + `@mg/ui`        | `@base-ui/react` + `lucide-react` + `tw-animate-css` + 按需 `motion`，三端独立构建至 `out/dist/<service>/`                                                       |

### Workspace 结构

- `packages/shared` (`@mg/shared`)：共享 HTTP 契约、版本 SSOT、安全/加解密/HMAC/dot-path/运行时工具（零业务耦合）
- `packages/ui` (`@mg/ui`)：共享前端设计系统（OKLCH 明暗三态、强类型 `zh-CN`/`en-US` i18n、响应式 `AppShell` 与 Base UI 基础组件库）
- `apps/mail-collector` (`@mg/mail-collector`)：邮箱采集服务 + 响应式 Web 后台（默认 `:3100`）
- `apps/webhook-hub` (`@mg/webhook-hub`)：双端口 Webhook 中枢（公网 `:3000` / 管理与内部 `:3001`）+ 响应式 Web 后台
- `apps/chat-gateway` (`@mg/chat-gateway`)：多平台推送网关 + 响应式 Web 后台（默认 `:3200`）
- `apps/launcher` (`@mg/launcher`)：单文件二进制极薄启动器（`--mode=all|collector|hub|gateway`、`--data-dir`、`--local`）
- `scripts/ctl.mjs`：根目录原生运维与质量门禁入口

---

## 3. 安全隔离、认证与模块间 HTTP 契约

### 3.1 认证与部署启动策略

- **模块间内网接口**：`Authorization: Bearer <INTERNAL_API_TOKEN>`（恒定时间校验）+ `X-Request-Id: <uuid>`。
- **公网 Webhook 接口**（仅 `Webhook Hub :3000`）：`ALL /hooks/:sourceKey`，默认强制开启鉴权（Bearer/Header/Query Token 或通用 HMAC-SHA256/SHA1/SHA512 + 时间戳防重放 + 单 IP 限流）；仅显式勾选「仅内网信任源」时允许无鉴权。
- **管理后台认证**（仅内网端口）：管理员密码登录签发 HMAC-SHA256 `HttpOnly; SameSite=Lax` Cookie。
- **双模式密钥初始化**：
  - **Docker / 标准生产模式**：严格 fail-fast，缺少 `ADMIN_PASSWORD`、`SESSION_SECRET`、`ENCRYPT_KEY` 或 `INTERNAL_API_TOKEN` 直接拒绝启动；
  - **单机本地模式**（`apps/launcher` 启动且开启 `--local` 或本地双击）：首次启动自动生成高强度随机密钥持久化至 `data/.secrets.json`，并在首次打开后台时引导设置管理员密码（零硬编码默认密钥）。

### 3.2 内部标准事件（`CanonicalEvent v1`）

核心字段：`schemaVersion`, `eventId`, `idempotencyKey`, `sourceType` (`email`/`sms`/`webhook`/`custom`), `sourceKey`, `occurredAt`, `receivedAt`, `sender` (`name`, `address`, `platformId`), `title`, `content`, `tags`, `metadata`。

### 3.3 模块间端点

- **Collector → Hub**：`POST /internal/v1/events`（`202 Accepted`，按 `idempotencyKey` 去重）
- **Hub → Gateway（频道同步）**：`GET /internal/v1/channels`
- **Hub → Gateway（推送投递）**：`POST /internal/v1/dispatch`（`202 Accepted`，按 `(dispatchId, bindingId)` 幂等）

---

## 4. 数据模型规划（独立 SQLite + WAL）

每模块数据库启动统一开启 `journal_mode=WAL`、`busy_timeout=5000`、`synchronous=NORMAL`、`foreign_keys=ON`。

### 4.1 `mail-collector.db`

- `mail_accounts`：多邮箱 IMAP 凭据（`secret_enc` AES-256-GCM 加密，编辑留空沿用）、服务商预设、轮询周期、监听文件夹、首次同步策略、预留 `auth_type`/`oauth_config_enc`。
- `mailbox_cursors`：`UNIQUE(account_id, folder)`，持久化 `uid_validity` 与 `last_uid`。
- `push_outbox`：本地出站缓冲队列，Hub 临时不可达时自动退避补推。
- `poll_logs`：轮询执行状态与耗时记录。

### 4.2 `webhook-hub.db`

- `sources`：接入源、入站验签、IP 限流、Adapter 预设/dot-path 映射、`pipeline`/`reply` 模式、去重窗口、可选加密保留原文开关（7 天过期）。
- `redaction_rules`：本地脱敏规则（Gitleaks 精选密钥 / 中文个人隐私 / 自定义正则）、启用开关、占位符类型前缀、校验器标识。
- `ai_providers`：OpenAI 兼容多节点配置（`baseUrl`、`apiKey_enc`、`model`、`timeoutMs`、`maxInputChars`、系统提示词、默认节点标记），并保存节点累计用量（`analysis_count`、`success_count`、`failure_count`、`prompt_tokens`、`completion_tokens`、`total_tokens`、`stats_updated_at`）：只统计真实流水线中实际发出的分析请求，Token 取供应商返回值（缺失时输入 + 输出相加），累计数不随审计日志清理而丢失。
- `routing_rules`：优先级顺序、匹配条件、AI 策略（`inherit` / `force_on` / `skip_fast_path`）、降级策略、目标频道别名、推送模板。
- `event_audits`：5 段全链路审计日志（默认仅保存占位符脱敏态文本，不含内存还原映射表；按接入源可选 `raw_payload_enc` 密文留存 7 天；总体默认 30 天自动滚动清理，单条正文截断 64KB）。
- `system_settings`：全局 AI 总开关、审计保留天数、AstrLink Guard 检测开关、置信度阈值及空闲卸载策略等。

### 4.3 `chat-gateway.db`

- `provider_accounts`：腾讯官方 QQ Bot / Telegram Bot /（可选）OneBot v11 凭证（加密）与出网代理配置。
- `channel_aliases`：抽象频道别名（如 `otp_fast`、`important_alert`、`daily_digest`）。
- `channel_bindings`：别名到具体平台目标（`user_openid`/`group_openid`/`chat_id`）的一对多绑定关系。
- `delivery_jobs`：持久化投递队列、指数退避重试（最多 5 次）与死信箱（`dead_letter`），支持单条/批量手动重发。
- `quota_counters`：按日统计 QQ 官方 Bot 各目标已发条数，用于 `1000 条/天` 上限预警。

---

## 5. 核心流水线与关键机制

### 5.1 出网 AI 隐私防火墙（可逆脱敏）+ 模块化 AI 流水线

```mermaid
flowchart LR
  IN["入站校验 / 去重 / Adapter<br/>originalEvent (仅内网)"] --> DEC{"AI 总开关 & 规则开关"}
  DEC -->|"关闭 / Fast-Path 直通<br/>(如短信验证码)"| PUSH["渲染并推送到 QQ/TG<br/>(完整原文)"]
  DEC -->|"开启 AI 分析"| RED["本地脱敏引擎 (Detector[])<br/>内存 PlaceholderVault → aiSafeEvent"]
  RED -->|"仅脱敏副本 + 4000字截断出网"| AI["可插拔 AiModule 管线<br/>MVP: triage (过滤/评级/摘要)<br/>Phase2+: 多封聚合 / 链接核实 / 自定义WebSearch"]
  AI -->|"所有候选筛选规则均拒绝通知"| DROP["静默归档并记录筛选原因"]
  AI -->|"存在匹配的派发规则"| RESTORE["本地内存还原占位符<br/>{{OTP_xxx}} → 真实值 (销毁 Vault)"]
  AI -->|"超时 / 异常降级"| FALLBACK["标记 aiStatus 并按策略直发原文"]
  RESTORE --> PUSH
  FALLBACK --> PUSH
```

- **类型级隐私隔离**：以 TypeScript 品牌类型 `AiSafeEvent` 强制隔离，确保当前及未来所有 AI 模块在编译期都无法接收未脱敏的 `originalEvent`。
- **可逆占位符保护**：非流式 JSON 响应天然免疫流式占位符截断；还原阶段若发现模型意外改坏占位符，自动附带安全原文兜底；占位符由 `HMAC-SHA256(每次请求随机密钥, 类型 + 原文)` 派生并截断为固定长度十六进制（同值必同符，低熵验证码亦无法离线枚举），内存 `PlaceholderVault` 连同密钥请求结束立即释放、永不落盘。
- **分层检测器（`Detector[]`）**：
  - **MVP**：确定性正则 + 算法校验检测器（Gitleaks MIT 精选 ~25–30 条高信噪比密钥规则 + 中文验证码上下文 + GB 11643 身份证校验 + Luhn 银行卡校验 + 大陆手机号 + URL 敏感查询参数 + 用户自定义正则）。
  - **M2.5 可选增强**：**AstrLink Guard**（`QuantumNous/astrlink-guard`，Apache-2.0，约 39 MB int8 ONNX 中英双语 10 类上下文 PII 识别），通过 `onnxruntime-web`（WASM 内存传参，兼容单文件二进制与 Docker）和 `tokenizer.json` 分词器实现。权重独立于基础镜像和二进制，支持官方源下载和手动安装，统一校验 SHA-256。启用时加载，支持空闲卸载后自动唤醒或常驻内存，可在管理端本地测试识别结果。
- **模块化 AI 扩展位**：统一 `AiModule` 接口与 `aiEnrichment` 扩展结构；MVP 仅内置 `triage` 模块（垃圾过滤 + 紧急度评级 + 摘要）；Phase 2 支持按窗口多封聚合整理、GitHub/链接核实、以及后台可配置的自定义 `SearchProvider`（SearXNG / Tavily / Brave / Exa / 自定义 HTTP 搜索源）。
- **边界防护**：5 分钟幂等去重窗口（支持自定义 Header 或内容指纹）、AI 输入 4000 字头尾保留截断（3200 头 + 800 尾）、单 IP 限流与推送退避死信保护。

### 5.2 三模块管理后台页面清单（均支持桌面高密度 + 移动端响应式）

- **Mail Collector (`:3100`)**：总览、邮箱账号（服务商预设 + 测试连接并探测文件夹）、轮询与补推日志（Outbox 手动补推）、系统设置。
- **Webhook Hub (`:3001`)**：总览（含全局 AI 总开关）、接入源（含 `android_income_sms_gateway_webhook` 开箱预设与配置指引）、隐私脱敏（分组开关 + 即时正则测试条 + AstrLink Guard 状态卡）、AI 节点（连通与 JSON 测试）、路由规则、**Dry-Run 全链路模拟台**（5 阶段诊断 + 字符级脱敏/还原 Diff）、审计日志与系统设置。
- **Chat Gateway (`:3200`)**：总览（含 QQ Bot 每日 `1000` 配额进度条）、推送平台与 **4 步引导式绑定向导**（验证凭证 → 120s 一次性绑定码临时监听自动抓取 OpenID/ChatID → 绑定别名 → 测试推送与中文报错排障）、频道别名、投递队列与死信箱、系统设置。
- **跨模块快捷导航**：三套 SPA 保持完全独立，顶栏内置可选 `ModuleSwitcher`（单机 `--mode=all` 自动显示本地三端口直达入口，Docker 模式按环境变量可选配置，未配置自动隐藏）。

---

## 6. 双轨交付方案

1. **Docker Compose（生产推荐）**：三模块各自独立多阶段 `Dockerfile`（`oven/bun:1` → `oven/bun:1-slim`），统一接入私有桥接网络 `mg-internal`；仅 `webhook-hub:3000` 暴露给公网反代，其余管理端口绑定 `127.0.0.1`。
2. **跨平台单文件二进制（`bun build --compile`）**：通过 `apps/launcher` + `--asset` 内嵌三份 `out/dist/<service>` 与 SQL 迁移文件，支持 `bun-windows-x64` / `bun-darwin-arm64` / `bun-darwin-x64` / `bun-linux-x64` / `bun-linux-arm64`，运行支持 `--mode=all|collector|hub|gateway`、`--data-dir` 与 `--local`。

---

## 7. 演进里程碑规划（待确认后拆分垂直切片至 `docs/tasks/`）

- **M0（已完成）**：空壳 Workspace、统一 `out/` 产物根、根级生命周期控制器、`project-quality` 统一质量门禁、Git Hooks、CI/Release 工作流与基线文档。
- **M1（共享底座）**：`@mg/shared` 核心基础设施（契约、加密、HMAC、dot-path、SQLite WAL、会话与双模式密钥初始化）+ `@mg/ui` 响应式设计系统（明暗主题、中英 i18n、Base UI 封装组件、动效规范与移动端 `AppShell`）。
- **M2（推送层 MVP）**：Chat Gateway（腾讯官方 QQ Bot `msg_type: 2` Markdown + 自动纯文本降级、Telegram Bot 3800 字分片降级、4 步引导绑定向导、频道别名、持久化重试与死信箱、每日配额预警、响应式管理后台）。
- **M3（中枢层 MVP）**：Webhook Hub（双端口隔离、接入源与 `android_income_sms_gateway_webhook` 预设、`HMAC-SHA256` 确定性占位符的可逆脱敏引擎、OpenAI 兼容可降级 `triage` AI、路由规则、5 段脱敏审计日志、Dry-Run 模拟台、响应式管理后台）。
- **M4（采集层 MVP）**：Mail Collector（IMAP 轮询、UID/UIDVALIDITY 游标、本地 Outbox 断线缓冲、连接与文件夹探测、响应式管理后台）。
- **M5（隐私增强与双轨交付）**：AstrLink Guard（39M WASM）可选本地隐私模型插件 + 三模块 `Dockerfile` / `docker-compose.yml` + 跨平台单文件二进制构建脚本与全链路联调。
- **M6（Phase 2 模块化扩展）**：Gmail / Microsoft 365 OAuth2、多封重复信息自动聚合整理（Window Digest）、自定义 WebSearch 源（SearXNG / Tavily / Brave / 自定义 HTTP）与 GitHub 链接核实插件、OneBot v11 可选扩展、勿扰时段（DND）与配置导入导出。
