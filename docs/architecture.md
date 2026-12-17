# Architecture Overview

Message Gateway 采用 **Bun Workspace Monorepo + 三层解耦微服务 + 共享前端设计系统**架构，兼顾三容器独立部署与单文件二进制分发。当前处于基础空壳与质量门禁基线阶段。

## 1. 模块分层与通信边界

```mermaid
flowchart LR
  MC["apps/mail-collector<br/>(:3100 内网)"] -->|"HTTP Bearer /internal/v1/events"| HUB_INT["apps/webhook-hub<br/>(:3001 内网管理与内部 API)"]
  HUB_INT -->|"HTTP Bearer /internal/v1/event-status"| MC
  EXT["公网 Webhook 来源"] -->|"HTTPS /hooks/:sourceKey"| HUB_PUB["apps/webhook-hub<br/>(:3000 公网入口)"]
  HUB_INT -->|"HTTP Bearer /internal/v1/dispatch"| CG["apps/chat-gateway<br/>(:3200 内网)"]
  HUB_PUB -.->|"同进程共享流水线"| HUB_INT
  SHARED["packages/shared<br/>(@mg/shared)"] -.-> MC
  SHARED -.-> HUB_INT
  SHARED -.-> CG
  UI["packages/ui<br/>(@mg/ui)"] -.-> MC
  UI -.-> HUB_INT
  UI -.-> CG
  LAUNCHER["apps/launcher<br/>(单文件二进制入口)"] -.-> MC
  LAUNCHER -.-> HUB_INT
  LAUNCHER -.-> CG
```

### 硬边界约束

1. **禁止跨模块直接耦合**：`apps/mail-collector`、`apps/webhook-hub`、`apps/chat-gateway` 之间禁止直接互相导入内部实现（`apps/launcher` 仅用于单文件模式装配各模块启动函数）。
2. **数据隔离**：三个服务各自持有独立的 SQLite 数据库文件（WAL 模式），零共享表。
3. **双端口物理隔离**：`apps/webhook-hub` 严格拆分公网入口服务器（`:3000`，仅暴露健康探针与 `/hooks/:sourceKey`）与管理/内部服务器（`:3001`，承载管理后台与 `/api/*`、`/internal/*`）。
4. **出网 AI 隐私防火墙**：任何外部 AI 调用仅允许接收经本地可逆占位符脱敏后的 `AiSafeEvent`（类型级隔离）；本地还原映射表仅存在于单次请求内存，绝不落盘。
5. **响应式独立前端**：三模块 Web 后台共用 `@mg/ui`（明暗三态主题、强类型 `zh-CN`/`en-US` i18n、桌面高密度 + 移动端响应式适配），但各自独立打包至 `out/dist/<service>/` 并由本模块 Bun 后端托管。
6. **单一产物根 (`out/`)**：
   - 前端构建产物：`out/dist/<service>/`
   - 编译二进制产物：`out/bin/`
   - 守护进程状态锁：`out/run/<service>.json`
   - 服务日志：`out/logs/<service>.log`（全量）、`out/logs/<service>.error.log`（WARN/ERROR 独立文件）、`out/logs/<service>.console.log`（daemon 原始输出），均按大小滚动保留（`MG_LOG_MAX_BYTES` / `MG_LOG_MAX_FILES`）
7. **版本单一真相源（SSOT）**：根目录 `package.json` 的 `version` 字段为应用版本唯一权威来源，所有子包 `package.json` 与 `@mg/shared` 的 `APP_VERSION` 必须保持一致并由质量门禁强制校验。

## 2. Core File Map

| Area                          | File                                                                                                     | Responsibility                                                                                                 |
| :---------------------------- | :------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------- |
| Root Lifecycle & Gate         | `scripts/ctl.mjs`                                                                                        | 唯一原生运维与质量门禁入口（`dev`/`start`/`stop`/`restart`/`status`/`build`/`quality`/`commit-*`）             |
| Development Server            | `scripts/dev.mjs`、`scripts/dev-worker.mjs`                                                              | Vite 在各管理端口提供页面和热更新，通过进程内 Worker 处理管理与内部请求。Hub 的 Webhook 监听独立使用 3000。    |
| Shared Contracts              | `packages/shared/src/version.ts`                                                                         | 应用版本导出与统一健康检查 Zod Schema（`healthPayloadSchema`）                                                 |
| Shared Static Hosting         | `packages/shared/src/static.ts`                                                                          | 兼容源码磁盘（`out/dist/<svc>`）与单文件内嵌资源的 Hono 静态托管工厂                                           |
| Shared HTTP Contracts         | `packages/shared/src/contracts/index.ts`、`deliveries.ts`                                                | 跨模块 Zod v4 契约（`CanonicalEvent`、投递状态查询、目的地/组元信息、`PushDispatchRequest`）                   |
| Shared Security               | `packages/shared/src/security/`                                                                          | AES-256-GCM 密文加解密、scrypt 口令哈希、通用入站 HMAC 验签、Bearer/Cookie 会话鉴权中间件与登录端点助手        |
| Module Trust                  | `packages/shared/src/federation/`                                                                        | 模块地址、健康状态、一次性邀请、配对与解除信任                                                                 |
| Console Login                 | `packages/shared/src/security/sso.ts`                                                                    | 各后台独立会话、短时单次登录授权与全局退出                                                                     |
| Shared Runtime & DB           | `packages/shared/src/runtime/`                                                                           | 双模式密钥加载器、结构化脱敏日志与 HTTP 请求日志中间件（`logger.ts`）、`bun:sqlite` WAL 初始化与 Drizzle 迁移  |
| Shared Background Tasks       | `packages/shared/src/runtime/task-worker.ts`                                                             | 独立线程的请求响应、异常传递和关闭，Mail 用于邮件解析和指纹计算，Hub 用于 Guard 加载和推理                     |
| Shared Expression             | `packages/shared/src/expr/index.ts`                                                                      | 零依赖 `getByPath`（点路径/数组下标安全读取）与单趟 `{{ path }}` 模板渲染器                                    |
| Shared UI Tokens              | `packages/ui/src/tokens.css`                                                                             | OKLCH 明暗双色设计令牌、Tailwind v4 `@theme` 映射与动效/滚动条基线                                             |
| Shared UI Theme               | `packages/ui/src/theme.tsx`                                                                              | `light`/`dark`/`system` 三态主题管理、`mg-theme` 持久化、`<meta name="color-scheme">` 同步与防 FOUC 脚本       |
| Shared UI i18n                | `packages/ui/src/i18n/`（含 `hub-notifications.ts`）                                                     | 零依赖强类型 `zh-CN`/`en-US` 词典与 `mg-locale` / `<html lang>` 同步                                           |
| Shared Defaults               | `packages/shared/src/defaults.ts`                                                                        | 服务监听地址与端口、模块通信、会话与数据库默认值，启动脚本和浏览器通过纯配置入口读取                           |
| Service Defaults              | `apps/*/src/defaults.ts`                                                                                 | 各服务的业务配置默认值，表单、API 和数据库定义共用                                                             |
| AI Configuration              | `apps/webhook-hub/src/ai-config.ts`                                                                      | AI 节点回复超时、探测时限、语言、优先级和校验范围                                                              |
| AI Analysis Policy            | `apps/webhook-hub/src/ai-policy.ts`                                                                      | 分析提示词默认值、标准分类标识和历史分类别名                                                                   |
| Shared UI Primitives          | `packages/ui/src/components/`                                                                            | 基于 `@base-ui/react` 与 `LazyMotion` 的表单、浮层、反馈、数据展示、响应式 `AppShell` 及登录/首次初始化视图    |
| Module Navigation             | `packages/ui/src/federation/`                                                                            | 模块目录、连接管理、直接跳转及经共同配对模块的跨站跳转                                                         |
| Form Drafts                   | `packages/ui/src/components/drawer-drafts.ts`                                                            | 表单关闭确认、草稿与离开保护                                                                                   |
| Shared UI Router              | `packages/ui/src/router.ts`                                                                              | History API 页面级路由（`useSectionRoute`）：URL 即当前页面，刷新/深链/前进后退保持视图，非法路径回落默认页    |
| Mail Collector Entry          | `apps/mail-collector/src/server/index.ts`                                                                | 邮箱采集 HTTP 入口（`:3100`）、会话鉴权、管理 API 装配与静态托管                                               |
| Mail Collector Runtime        | `apps/mail-collector/src/server/runtime.ts`                                                              | 采集运行时装配（DB、双模式密钥、IMAP 工厂、轮询调度器与 Outbox Worker）                                        |
| Mail Collector DB             | `apps/mail-collector/src/server/db/`                                                                     | `mail-collector.db` Drizzle Schema、内嵌 SQL 迁移、账号/游标/Outbox/轮询日志与系统设置表                       |
| Mail Collector IMAP           | `apps/mail-collector/src/server/imap/`                                                                   | IMAP 连接与代理、邮件解析、文件夹探测、UID/UIDVALIDITY 游标同步及 Outbox 入队                                  |
| Mail Sync Scheduler           | `apps/mail-collector/src/server/imap/scheduler.ts`                                                       | 按账号管理 IDLE 监听、断线重连、定时补拉与配置变更                                                             |
| Mail Body Fingerprints        | `apps/mail-collector/src/server/imap/body-hashes.ts`                                                     | 截断前对解码正文计算精确、标准化和可选去转发头的 SHA-256                                                       |
| Mail Collector Proxy          | `apps/mail-collector/src/server/proxy.ts`                                                                | 全局代理、邮箱代理选择、校验和诊断脱敏                                                                         |
| Mail Collector Outbox         | `apps/mail-collector/src/server/outbox/worker.ts`                                                        | 本地出站队列、Hub 入队确认、指数退避、10 次尝试上限、立即重试（保留幂等）与删除                                |
| Mail Collector Receipts       | `apps/mail-collector/src/server/outbox/status.ts`                                                        | 处理 Hub 回写、区分传输与处理状态、重试/删除资格与初次/等待重试阶段                                            |
| Mail Collector Routes         | `apps/mail-collector/src/server/routes/`                                                                 | 会话鉴权管理 API（账号 CRUD、连接探测、手动轮询、游标重置、日志/总览、Outbox 补推与 Hub 设置）                 |
| Mail Collector Web            | `apps/mail-collector/src/web/src/App.tsx`                                                                | 邮箱采集 4 页响应式管理后台（登录/首次设密、总览、邮箱账号、轮询与 Outbox 日志、系统设置）                     |
| Webhook Hub Entry             | `apps/webhook-hub/src/server/index.ts`                                                                   | 中枢层双端口物理隔离 HTTP 入口（公网 `:3000` / 管理 `:3001`）与运行时装配                                      |
| Webhook Ingress Network       | `apps/webhook-hub/src/server/network.ts`                                                                 | Webhook 监听范围、网卡与接入地址管理                                                                           |
| Webhook Hub Runtime           | `apps/webhook-hub/src/server/runtime.ts`                                                                 | 中枢运行时装配（DB、双模式密钥、结构化日志、网关客户端、路由/审计/派发流水线与保留期 Worker）                  |
| Webhook Hub DB                | `apps/webhook-hub/src/server/db/`                                                                        | `webhook-hub.db` Drizzle Schema、内嵌 SQL 迁移、接入源、脱敏规则、AI 节点、路由规则与 5 段审计表               |
| Hub Queue Upgrade             | `apps/webhook-hub/src/server/db/mail-jobs-upgrade.ts`                                                    | 旧邮件队列表结构检查、在途邮件加密与事务迁移                                                                   |
| Webhook Hub Ingress           | `apps/webhook-hub/src/server/ingress/`                                                                   | 公网入站链路：按源 IP 固定窗口限流、Bearer/Header/Query/HMAC 验签、`pipeline`/`reply` 分支与持久化去重         |
| Mail Content Dedup            | `apps/webhook-hub/src/server/ingress/mail-dedup.ts`                                                      | 内部邮件的正文去重范围、固定窗口、并发等待与按日计数                                                           |
| Webhook Hub Adapters          | `apps/webhook-hub/src/server/adapters/`                                                                  | Android SMS、mail-collector CanonicalEvent 直通与通用 JSON/Form/Plain-Text 点路径 Adapter                      |
| Webhook Hub Redaction         | `apps/webhook-hub/src/server/redaction/`                                                                 | 可插拔检测器、GB 11643/Luhn 校验、正则安全护栏、HMAC-SHA256 请求级占位符 Vault 与 `AiSafeEvent` 编译期隐私边界 |
| Webhook Hub 出网代理          | `apps/webhook-hub/src/server/outbound-proxy.ts`                                                          | 外部 AI、节点探测和 Guard 模型下载使用 Hub 代理，模块通信直连                                                  |
| Webhook Hub Guard             | `apps/webhook-hub/src/server/redaction/astrlink-guard/`                                                  | 模型下载与手动安装、SHA-256 校验、分词与跨度映射、WASM 推理、启用预加载和空闲回收                              |
| Webhook Hub Guard API         | `apps/webhook-hub/src/server/routes/admin-guard.ts`                                                      | 会话鉴权的安装指引、模型管理、重试和本地识别测试，测试文本只在 Hub 内处理                                      |
| Webhook Hub Guard UI          | `apps/webhook-hub/src/web/src/components/GuardCard.tsx`                                                  | 组合安装指引、高级设置与本地测试面板，`use-guard-lifecycle.ts` 管理状态刷新与操作                              |
| Webhook Hub Mail Queue        | `apps/webhook-hub/src/server/mail-queue/`                                                                | 内部邮件持久化接收、任务恢复、网关派发结果与 Mail 回写重试                                                     |
| Webhook Hub Privacy Records   | `apps/webhook-hub/src/server/audit/redaction-mappings.ts`                                                | 事件级脱敏映射、加密原文核对、审计关联与定期删除                                                               |
| Webhook Hub AI                | `apps/webhook-hub/src/server/ai/`（含 `readiness.ts`）                                                   | 加密节点配置、持久化测试版本与探测结论、AI 就绪门槛判定、摘要与故障切换                                        |
| AI Failure History            | `apps/webhook-hub/src/server/audit/ai-failures.ts`                                                       | 业务分析与连通性探测失败的加密请求详情、列表查询与过期清理                                                     |
| Chat Account Proxy            | `apps/chat-gateway/src/server/providers/proxy.ts`                                                        | 账号代理的跟随全局、直连、自定义选择与校验                                                                     |
| Webhook Hub Routing           | `apps/webhook-hub/src/server/routing/`（含 `source-binding.ts`）                                         | 按优先级匹配、直接转发、AI 整理/筛选、安全暂停回退、多目标与来源通知状态绑定                                   |
| Webhook Hub Message Rendering | `apps/webhook-hub/src/server/routing/render.ts`                                                          | 消息展示预设、紧急程度、发件人和邮箱来源                                                                       |
| Webhook Hub Rule Editor       | `apps/webhook-hub/src/web/src/components/RoutingRuleForm.tsx`                                            | 单页三区路由编辑、AI 门槛锁定、多目标选择与乐观锁冲突刷新                                                      |
| Webhook Hub Gateway           | `apps/webhook-hub/src/server/gateway/client.ts`                                                          | 目的地/频道同步 TTL 缓存与离线回退、投递状态批量查询、`X-Request-Id` 幂等派发                                  |
| Webhook Hub Audit             | `apps/webhook-hub/src/server/audit/`（含 `delivery-status.ts`）                                          | 5 段审计落库与 8 态统一消息结果聚合（含网关投递关联、Mail 回写与重试代理）                                     |
| Webhook Hub Process           | `apps/webhook-hub/src/server/processing/pipeline.ts`                                                     | 入站事件全链路编排：来源暂停检查 → 脱敏摘要 → AI 安全回退 → 路由匹配 → 网关派发 → 审计                         |
| Webhook Hub Dry-Run           | `apps/webhook-hub/src/server/dry-run/simulator.ts`                                                       | 纯内存 5 阶段模拟、字符级脱敏/还原 Diff、live/mock/skip AI 与审计导入，零写库零派发                            |
| Webhook Hub Sources           | `apps/webhook-hub/src/server/sources/`                                                                   | 接入源配置校验/序列化、加密密钥留空沿用与 Sources CRUD 仓储                                                    |
| Webhook Hub Routes            | `apps/webhook-hub/src/server/routes/`                                                                    | 管理 API（含 `admin-destinations.ts`、`admin-source-notifications.ts` 与邮箱/网关代理）及 Bearer 内部入口      |
| Webhook Hub Web               | `apps/webhook-hub/src/web/src/App.tsx`、`ai-readiness.tsx`                                               | 我的消息源、接收位置、通知规则、消息记录、AI 设置、系统设置，深链直达与共享 AI 就绪上下文                      |
| Hub 来源管理                  | `apps/webhook-hub/src/web/src/pages/SourcesPage.tsx`、`components/source/SourceNotificationControls.tsx` | 邮箱与 Webhook 统一列表、行内通知设置、共享规则入口和最近消息                                                  |
| Webhook Hub Pages             | `apps/webhook-hub/src/web/src/pages/`                                                                    | 总览引导与模块状态、来源一体页、接收位置/组管理页、通知规则、8 态消息记录、AI 设置与三标签系统设置页           |
| Webhook Hub Drawers           | `apps/webhook-hub/src/web/src/components/`                                                               | `DestinationQuickWizard`、`MailboxDrawer`、`SourceNotificationSection`、规则抽屉与 8 态详情投递重试抽屉        |
| Chat Gateway Entry            | `apps/chat-gateway/src/server/index.ts`                                                                  | 推送网关 HTTP 入口（`:3200`）、认证/管理/内部路由装配与优雅停机                                                |
| Chat Gateway Destinations     | `apps/chat-gateway/src/server/destinations.ts`                                                           | 接收位置/接收组投影、物理绑定去重、单目标测试推送、机器人账号切换校验与投递关联查询                            |
| Chat Gateway Runtime          | `apps/chat-gateway/src/server/runtime.ts`                                                                | 推送网关运行时装配（DB、双模式密钥、多账号 Provider 注册表、临时绑定会话引擎、持久化投递 Worker）              |
| Chat Gateway DB               | `apps/chat-gateway/src/server/db/`                                                                       | `chat-gateway.db` Drizzle Schema、内嵌 SQL 迁移、系统设置与每日配额原子计数                                    |
| Chat Gateway Drivers          | `apps/chat-gateway/src/server/providers/`                                                                | 按类型注册的 `PushProviderRegistry` 与多账号 QQ 官方 Bot / Telegram Bot 驱动（含凭证校验）                     |
| Chat Gateway Binding          | `apps/chat-gateway/src/server/binding/`                                                                  | 按需 120s 临时绑定会话引擎（QQ Gateway WS `op=10/2/1` + 代理、Telegram `getUpdates` 轮询与零泄漏清理）         |
| Chat Gateway Diagnose         | `apps/chat-gateway/src/server/diagnostics.ts`                                                            | QQ 官方 Bot 与 Telegram API 常见错误码中英双语可操作排障翻译器                                                 |
| Chat Gateway Worker           | `apps/chat-gateway/src/server/worker/`                                                                   | SQLite 持久化投递队列、指数退避重试（5s→30m）、5 次转死信与单条/批量重发                                       |
| Chat Gateway Routes           | `apps/chat-gateway/src/server/routes/`                                                                   | 会话鉴权管理端 API（总览/账号/凭证校验/测试推送/临时绑定/频道/投递与死信/配额/设置）与 Bearer 内部派发 API     |
| Chat Gateway Web              | `apps/chat-gateway/src/web/src/`                                                                         | 推送网关 5 页响应式管理后台（总览与 QQ 日配额、平台与 4 步引导绑定向导、频道、投递与死信、系统设置）           |
| Binary Launcher               | `apps/launcher/src/index.ts`                                                                             | 单文件二进制模式 CLI 参数解析与多/单模块进程装配入口                                                           |
| Product Plan                  | `docs/plan.md`                                                                                           | 完整产品架构、契约、脱敏与 AI 流水线、三后台功能及里程碑计划书                                                 |
| UI Design System              | `docs/ui-design-system.md`                                                                               | `@mg/ui` 视觉风格、明暗三态、强类型 i18n、分层动效与移动端响应式规范                                           |
| MVP Task Slices               | `docs/tasks/mvp-delivery.md`                                                                             | M1–M5 12 个垂直切片、依赖图、验收标准及 M6 远期需求记录                                                        |
| Quality Contract              | `docs/quality.md`                                                                                        | 质量门禁能力矩阵、工具版本选型证据与诊断边界说明                                                               |
