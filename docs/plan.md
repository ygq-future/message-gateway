# Message Gateway — 架构设计与开发计划书

## 1. 项目愿景与核心原则

打造一套**轻量、模块化、支持单容器部署与单文件二进制运行**的个人信息聚合与智能转发平台，实现「多源采集 → 出网 AI 隐私脱敏与本地还原 → 可控可降级模块化 AI → 抽象频道路由 → 多平台可靠推送」的完整闭环。

### 核心硬约束

1. **模块化单体**：采集、接入、处理和投递共享同一个进程、管理入口和数据库。
2. **隐私防火墙与可逆还原**：脱敏的核心定位是**出网 AI 隐私防火墙**。任何离开内网发给外部大模型的文本必须先替换为一次性内存占位符（`HMAC-SHA256` 确定性派生）；AI 返回结果后在本地内存还原为真实值再推送给用户本人，映射表绝不落盘。关闭 AI 或走直通路由时零脱敏干预，保证个人验证码与原文完整送达。
3. **AI 完全可控且高可用**：支持全局总开关、来源/路由级开关及限时熔断降级（默认 8s 超时或异常自动按策略直发原文）；推送层内置 SQLite 持久化退避重试队列与死信箱。
4. **公网隔离**：仅暴露 Webhook 接入端口（`:3000`），管理后台（`:3001`）限制在受信网络。
5. **双轨交付**：同一应用可打包为容器或桌面程序。
6. **统一界面**：管理后台使用 `@mg/ui`，支持明暗主题、中英双语与响应式布局。
7. **单产物根与工程纪律**：所有构建产物、二进制、覆盖率、守护进程 PID（`out/run/`）与日志（`out/logs/`）统一输出至根目录 `out/`；所有项目文档归拢于 `docs/`。

---

## 2. 技术栈与 Workspace 组织

| 层级                   | 选型                                                  | 说明                                                                                                                                                             |
| :--------------------- | :---------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 运行时与语言           | Bun `>=1.4` + TypeScript 6.0.x（strict）              | 原生 `bun:sqlite`、`fetch`、`bun build --compile` 跨平台单文件打包                                                                                               |
| HTTP 框架              | Hono 5                                                | 轻量路由与中间件，统一适配磁盘静态资源与单文件内嵌资源                                                                                                           |
| 契约与校验             | Zod v4                                                | `@mg/shared` 跨模块共享 Schema，配置 fail-fast                                                                                                                   |
| 数据持久化（业务阶段） | `bun:sqlite` + Drizzle ORM (`drizzle-orm/bun-sqlite`) | 统一 SQLite 数据库，开启 WAL                                                                                                                                     |
| 邮件采集（业务阶段）   | `imapflow` + `mailparser`                             | 纯 JS 实现（无 `.node` 原生插件，兼容 `--compile`），支持 `UIDVALIDITY`                                                                                          |
| 脱敏与隐私保护         | 自研零依赖确定性引擎 + 可选 AstrLink Guard (WASM)     | MVP 内置 Gitleaks 精选密钥 + 中文个人隐私规则（含 GB 11643 / Luhn 校验）与 `HMAC-SHA256` 确定性可逆占位符还原；M2.5 扩展可选 `QuantumNous/astrlink-guard`（39M） |
| AI 接入                | 原生 `fetch` 薄封装（OpenAI 兼容协议）+ Zod 容错提取  | 零重型 SDK 体积负担，支持多节点、`AbortController` 限时降级、自动剥离 Markdown 代码块；预留 `AiModule` 与自定义 `SearchProvider` 扩展位                          |
| 推送通道               | 原生 `fetch` + `telegramify-markdown`                 | 腾讯官方 QQ Bot HTTP API（单聊/群聊主动推送 1000 条/天，默认 `msg_type: 2` Markdown 并自动降级纯文本）+ Telegram Bot API（3800 字分片降级）；OneBot 可选         |
| 前端与共享 UI          | React 19 + Vite 8 + Tailwind CSS v4 + `@mg/ui`        | `@base-ui/react` + `lucide-react` + `tw-animate-css` + 按需 `motion`，独立于 `apps/console/` 并统一构建至 `out/dist/console/`                                    |

### Workspace 结构

- `packages/shared` (`@mg/shared`)：共享 HTTP 契约、版本 SSOT、安全/加解密/HMAC/dot-path/运行时工具（零业务耦合）
- `packages/ui` (`@mg/ui`)：共享前端设计系统（OKLCH 明暗三态、强类型 `zh-CN`/`en-US` i18n、响应式 `AppShell` 与 Base UI 基础组件库）
- `apps/console` 负责统一 Web 管理后台（独立 Vite + React 应用，仅依赖 `@mg/shared` 和 `@mg/ui`）。
- `apps/server` 负责统一后端服务（邮件采集 `mail/`、消息处理与公网 Webhook 入口、多平台投递 `chat/` 及应用装配 `index.ts`/`database.ts`）。
- `scripts/ctl.mjs`：根目录原生运维与质量门禁入口

---

## 3. 认证与事件契约

管理员统一登录。本机模式保存密钥至数据目录，生产配置见 [使用说明](../README.md)。

### 内部标准事件（`CanonicalEvent v1`）

核心字段：`schemaVersion`, `eventId`, `idempotencyKey`, `sourceType` (`email`/`sms`/`webhook`/`custom`), `sourceKey`, `occurredAt`, `receivedAt`, `sender` (`name`, `address`, `platformId`), `title`, `content`, `tags`, `metadata`。

## 4. 统一 SQLite 数据库

### 4.1 邮件采集

所有模块表均位于同一 SQLite 文件 `message-gateway.db` 中，迁移账本各自隔离：

- `mail_accounts` / `mailbox_cursors` / `push_outbox` / `poll_logs` / `mail_collector_system_settings`：多邮箱 IMAP 凭据（`secret_enc` AES-256-GCM 加密，编辑留空沿用）、服务商预设、IDLE/轮询调度、UID/UIDVALIDITY 游标、出站交接与轮询记录。
- `sources` / `source_notification_states`：接入源配置、入站验签、IP 限流、Adapter 预设/dot-path 映射、`pipeline`/`reply` 模式与来源通知状态。
- `dedup_keys` / `mail_body_claims`：Webhook 持久化幂等去重键与跨账号邮件标准化正文去重认领。
- `redaction_rules`：本地脱敏规则（Gitleaks 精选密钥 / 中文个人隐私 / 自定义正则）、启用开关、占位符类型前缀、校验器标识（请求级占位符映射仅驻留内存，不落盘；历史 `redaction_mappings` 表已移除）。
- `ai_providers` / `ai_failures`：OpenAI 兼容多节点配置（含连通性探测结论、累计用量，不随审计清理丢失）以及失败分析/探测请求的加密详情记录（默认保留 7 天）。
- `routing_rules` / `event_audits` / `webhook_hub_system_settings`：路由规则（优先级、AI 策略、降级策略、多目标派发、模板）、统一消息记录（默认 30 天滚动清理，加密回放数据随记录同周期销毁），以及全局 AI/System One/AstrLink Guard/消息记录保留/出网代理/管理员 2FA 与防爆破锁状态。
- `provider_accounts` / `channel_aliases` / `channel_bindings` / `delivery_jobs` / `quota_counters` / `chat_gateway_system_settings`：推送机器人凭证（加密）与代理、抽象频道与接收位置/接收组绑定、持久化投递队列（指数退避重试，最多 5 次转死信）及 QQ 每日配额计数。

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
  - **M2.5 可选增强**：**AstrLink Guard**（`QuantumNous/astrlink-guard`，Apache-2.0，约 39 MB int8 ONNX 中英双语 10 类上下文 PII 识别），支持本地 WASM 推理（`onnxruntime-web` 内存传参，官方源下载或手动安装并校验 SHA-256，支持空闲卸载/常驻内存）与自定义外部服务 URL 远程推理（`/health` + `/detect`），均可在管理端探测与测试。
- **快判与安全增强**：支持始终启用的本地三态 OTP 预筛、可选 **System One** 双门控快判协议（`POST /v1/systemone`），以及管理员 TOTP 2FA、防爆破退避锁与会话吊销（配 `unlock-auth` / `reset-2fa` 恢复命令）。
- **模块化 AI 扩展位**：统一 `AiModule` 接口与 `aiEnrichment` 扩展结构；MVP 仅内置 `triage` 模块（垃圾过滤 + 紧急度评级 + 摘要）；Phase 2 支持按窗口多封聚合整理、GitHub/链接核实、以及后台可配置的自定义 `SearchProvider`（SearXNG / Tavily / Brave / Exa / 自定义 HTTP 搜索源）。
- **边界防护**：5 分钟幂等去重窗口（支持自定义 Header 或内容指纹）、AI 输入 4000 字头尾保留截断（3200 头 + 800 尾）、单 IP 限流与推送退避死信保护。

### 5.2 统一管理后台

消息源、接收位置、通知规则、消息记录、AI 设置和系统设置共用同一管理会话。
---

## 6. 双轨交付方案

1. **容器**：一个镜像运行完整应用，挂载一个持久化数据目录。
2. **桌面程序**：打包同一应用、管理后台资源和 SQL 迁移。

---

## 7. 演进里程碑规划

- **M0（已完成）**：空壳 Workspace、统一 `out/` 产物根、根级生命周期控制器、`project-quality` 统一质量门禁、Git Hooks、CI/Release 工作流与基线文档。
- **M1（共享底座）**：`@mg/shared` 核心基础设施（契约、加密、HMAC、dot-path、SQLite WAL、会话与双模式密钥初始化）+ `@mg/ui` 响应式设计系统（明暗主题、中英 i18n、Base UI 封装组件、动效规范与移动端 `AppShell`）。
- **M2（推送层 MVP）**：Chat Gateway（腾讯官方 QQ Bot `msg_type: 2` Markdown + 自动纯文本降级、Telegram Bot 3800 字分片降级、4 步引导绑定向导、频道别名、持久化重试与死信箱、每日配额预警、响应式管理后台）。
- **M3（中枢层 MVP）**：Webhook Hub（双端口隔离、接入源与 `android_income_sms_gateway_webhook` 预设、`HMAC-SHA256` 确定性占位符的可逆脱敏引擎、OpenAI 兼容可降级 `triage` AI、路由规则、5 段脱敏审计日志、Dry-Run 模拟台、响应式管理后台）。
- **M4（采集层 MVP）**：Mail Collector（IMAP 轮询、UID/UIDVALIDITY 游标、本地 Outbox 断线缓冲、连接与文件夹探测、响应式管理后台）。
- **M5（隐私增强与双轨交付）**：可选本地隐私模型、单容器与桌面程序。
- **M6（Phase 2 模块化扩展）**：Gmail / Microsoft 365 OAuth2、多封重复信息自动聚合整理（Window Digest）、自定义 WebSearch 源（SearXNG / Tavily / Brave / 自定义 HTTP）与 GitHub 链接核实插件、OneBot v11 可选扩展、勿扰时段（DND）与配置导入导出。
