# Architecture Overview

Message Gateway 在一个 Bun 进程内完成邮件采集、Webhook 接入、隐私脱敏、AI 分析和消息投递。所有配置和消息记录保存在同一个 SQLite 数据库。

- 管理页面和 API 默认使用 `:3001`。
- 公网 Webhook 使用 `:3000`，仅开放健康检查和消息接入。请只将这个端口转发到公网。

## 1. 模块分层与通信边界

1. `apps/launcher` 负责应用装配、数据库初始化和生命周期。邮件采集、消息处理和投递模块在进程内通信。
2. 管理后台统一登录。公网监听器独立注册路由，不能访问管理 API。
3. 所有构建产物统一放入 `out/`。
4. **版本单一真相源（SSOT）**：根目录 `package.json` 的 `version` 字段为应用版本唯一权威来源，所有子包 `package.json` 与 `@mg/shared` 的 `APP_VERSION` 必须保持一致并由质量门禁强制校验。

## 2. Core File Map

| Area                          | File                                                                                                     | Responsibility                                                                                                 |
| :---------------------------- | :------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------- |
| Root Lifecycle & Gate         | `scripts/ctl.mjs`                                                                                        | 唯一原生运维与质量门禁入口（`dev`/`start`/`stop`/`restart`/`status`/`build`/`quality`/`commit-*`）             |
| Development Server            | `scripts/dev.mjs`、`scripts/dev-worker.mjs`                                                              | Vite 管理后台与热重载后端                                                                                      |
| Shared Contracts              | `packages/shared/src/version.ts`                                                                         | 应用版本导出与统一健康检查 Zod Schema（`healthPayloadSchema`）                                                 |
| Shared Static Hosting         | `packages/shared/src/static.ts`                                                                          | 兼容源码磁盘（`out/dist/<svc>`）与单文件内嵌资源的 Hono 静态托管工厂                                           |
| Shared HTTP Contracts         | `packages/shared/src/contracts/index.ts`、`deliveries.ts`                                                | 跨模块 Zod v4 契约（`CanonicalEvent`、投递状态查询、目的地/组元信息、`PushDispatchRequest`）                   |
| Shared Security               | `packages/shared/src/security/`                                                                          | AES-256-GCM 密文加解密、scrypt 口令哈希、通用入站 HMAC 验签、Bearer/Cookie 会话鉴权中间件与登录端点助手        |
| Application Data              | `apps/launcher/src/database.ts`                                                                          | 统一 SQLite 与旧配置导入                                                                                       |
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
| Shared UI Motion              | `packages/ui/src/components/motion.tsx`、`packages/ui/src/motion.css`                                    | 列表增删与重排、内容高度、页面切换和减少动态效果偏好                                                           |
| Select                        | `packages/ui/src/components/select.tsx`、`select-model.ts`                                               | 单选、多选、输入过滤、批量选择与键盘交互                                                                       |
| Form Drafts                   | `packages/ui/src/components/drawer-drafts.ts`                                                            | 表单关闭确认、草稿与离开保护                                                                                   |
| Shared UI Router              | `packages/ui/src/router.ts`                                                                              | History API 页面级路由（`useSectionRoute`）：URL 即当前页面，刷新/深链/前进后退保持视图，非法路径回落默认页    |
| Mail Collector Entry          | `apps/mail-collector/src/server/index.ts`                                                                | 邮箱采集模块装配                                                                                               |
| Mail Collector Runtime        | `apps/mail-collector/src/server/runtime.ts`                                                              | 采集运行时装配（DB、双模式密钥、IMAP 工厂、轮询调度器与 Outbox Worker）                                        |
| Mail Collector DB             | `apps/mail-collector/src/server/db/`                                                                     | `mail-collector.db` Drizzle Schema、内嵌 SQL 迁移、账号/游标/Outbox/轮询日志与系统设置表                       |
| Mail Collector IMAP           | `apps/mail-collector/src/server/imap/`                                                                   | IMAP 连接与代理、邮件解析、文件夹探测、UID/UIDVALIDITY 游标同步及 Outbox 入队                                  |
| Mail Sync Scheduler           | `apps/mail-collector/src/server/imap/scheduler.ts`                                                       | 按账号管理 IDLE 监听、断线重连、定时补拉与配置变更                                                             |
| Mail Body Fingerprints        | `apps/mail-collector/src/server/imap/body-hashes.ts`                                                     | 截断前对解码正文计算精确、标准化和可选去转发头的 SHA-256                                                       |
| Mail Collector Proxy          | `apps/mail-collector/src/server/proxy.ts`                                                                | 全局代理、邮箱代理选择、校验和诊断脱敏                                                                         |
| Mail Collector Outbox         | `apps/mail-collector/src/server/outbox/worker.ts`                                                        | 本地出站队列、Hub 入队确认、指数退避、10 次尝试上限、立即重试（保留幂等）与删除                                |
| Mail Collector Receipts       | `apps/mail-collector/src/server/outbox/status.ts`                                                        | 处理 Hub 回写、区分传输与处理状态、重试/删除资格与初次/等待重试阶段                                            |
| Mail Collector Routes         | `apps/mail-collector/src/server/routes/`                                                                 | 会话鉴权管理 API（账号 CRUD、连接探测、手动轮询、游标重置、日志/总览、Outbox 补推与 Hub 设置）                 |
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
| Webhook Hub Routing           | `apps/webhook-hub/src/server/routing/`                                                                   | 按优先级匹配规则、AI 筛选、失败回退和多目标派发                                                                |
| Webhook Hub Message Rendering | `apps/webhook-hub/src/server/routing/render.ts`                                                          | 消息展示预设、紧急程度、发件人和邮箱来源                                                                       |
| Webhook Hub Rule Editor       | `apps/webhook-hub/src/web/src/components/RoutingRuleForm.tsx`                                            | 单页三区路由编辑、AI 门槛锁定、多目标选择与乐观锁冲突刷新                                                      |
| Rule AI Filters               | `apps/webhook-hub/src/web/src/components/routing/ai-filters.ts`                                          | 通知方式切换、分类筛选和紧急度门槛的表单语义                                                                   |
| Webhook Hub Gateway           | `apps/webhook-hub/src/server/gateway/client.ts`                                                          | 目的地/频道同步 TTL 缓存与离线回退、投递状态批量查询、`X-Request-Id` 幂等派发                                  |
| Webhook Hub Audit             | `apps/webhook-hub/src/server/audit/`（含 `delivery-status.ts`、`privacy.ts`）                            | 受长度限制的消息快照、凭据过滤、AI 请求命中记录及投递结果                                                      |
| Webhook Hub Process           | `apps/webhook-hub/src/server/processing/pipeline.ts`                                                     | 入站事件全链路编排：静态匹配 → 按需 AI 分析 → 规则筛选 → 派发 → 审计                                           |
| Webhook Hub Dry-Run           | `apps/webhook-hub/src/server/dry-run/simulator.ts`                                                       | 纯内存 5 阶段模拟、字符级脱敏/还原 Diff、live/mock/skip AI 与审计导入，零写库零派发                            |
| Webhook Hub Sources           | `apps/webhook-hub/src/server/sources/`                                                                   | 接入源配置校验/序列化、加密密钥留空沿用与 Sources CRUD 仓储                                                    |
| Webhook Hub Routes            | `apps/webhook-hub/src/server/routes/`                                                                    | 管理 API（含 `admin-destinations.ts`、`admin-source-notifications.ts` 与邮箱/网关代理）及 Bearer 内部入口      |
| Webhook Hub Web               | `apps/webhook-hub/src/web/src/App.tsx`、`ai-readiness.tsx`                                               | 我的消息源、接收位置、通知规则、消息记录、AI 设置、系统设置，深链直达与共享 AI 就绪上下文                      |
| Message Delivery Query        | `apps/launcher/src/message-deliveries.ts`                                                                | 按事件合并邮件入队、处理任务、审计和目标投递。无事件 ID 时按派发 ID 分组。按首封邮件引用折叠重复记录后分页     |
| Message History               | `apps/webhook-hub/src/web/src/pages/AuditsPage.tsx`、`chat/MessageDeliveryList.tsx`、`mail/LogsPage.tsx` | 统一消息筛选、结果与异常处理。邮箱同步独立展示轮询记录                                                         |
| Message Detail                | `apps/webhook-hub/src/web/src/components/AuditDetailDrawer.tsx`、`AuditEnvelope.tsx`、`audit-masking.ts` | 处理过程、目标投递、技术信息与标准化事件 JSON。预览支持切换脱敏和自动换行                                      |
| Message Preview               | `apps/webhook-hub/src/server/audit/preview.ts`                                                           | 限制消息标题、发件人和邮箱的展示长度并清理控制字符                                                             |
| Code Preview                  | `packages/ui/src/components/code-preview.tsx`                                                            | JSON 换行、复制和差异高亮                                                                                      |
| Hub 来源管理                  | `apps/webhook-hub/src/web/src/pages/SourcesPage.tsx`                                                     | 邮箱与 Webhook、关联规则入口和最近消息                                                                         |
| Webhook Hub Pages             | `apps/webhook-hub/src/web/src/pages/`                                                                    | 来源一体页、接收位置/组管理页、通知规则、消息记录、AI 设置与三标签系统设置页                                   |
| Webhook Hub Drawers           | `apps/webhook-hub/src/web/src/components/`                                                               | `DestinationQuickWizard`、`MailboxDrawer`、`SourceNotificationSection`、规则抽屉与 8 态详情投递重试抽屉        |
| Chat Gateway Entry            | `apps/chat-gateway/src/server/index.ts`                                                                  | 推送模块装配                                                                                                   |
| Chat Gateway Destinations     | `apps/chat-gateway/src/server/destinations.ts`                                                           | 接收位置/接收组投影、物理绑定去重、单目标测试推送、机器人账号切换校验与投递关联查询                            |
| Chat Gateway Runtime          | `apps/chat-gateway/src/server/runtime.ts`                                                                | 推送网关运行时装配（DB、双模式密钥、多账号 Provider 注册表、临时绑定会话引擎、持久化投递 Worker）              |
| Chat Gateway DB               | `apps/chat-gateway/src/server/db/`                                                                       | `chat-gateway.db` Drizzle Schema、内嵌 SQL 迁移、系统设置与每日配额原子计数                                    |
| Chat Gateway Drivers          | `apps/chat-gateway/src/server/providers/`                                                                | 按类型注册的 `PushProviderRegistry` 与多账号 QQ 官方 Bot / Telegram Bot 驱动（含凭证校验）                     |
| Chat Gateway Binding          | `apps/chat-gateway/src/server/binding/`                                                                  | 按需 120s 临时绑定会话引擎（QQ Gateway WS `op=10/2/1` + 代理、Telegram `getUpdates` 轮询与零泄漏清理）         |
| Chat Gateway Diagnose         | `apps/chat-gateway/src/server/diagnostics.ts`                                                            | QQ 官方 Bot 与 Telegram API 常见错误码中英双语可操作排障翻译器                                                 |
| Chat Gateway Worker           | `apps/chat-gateway/src/server/worker/`                                                                   | SQLite 持久化投递队列、指数退避重试（5s→30m）、5 次转死信与单条/批量重发                                       |
| Chat Gateway Routes           | `apps/chat-gateway/src/server/routes/`                                                                   | 会话鉴权管理端 API（总览/账号/凭证校验/测试推送/临时绑定/频道/投递与死信/配额/设置）与 Bearer 内部派发 API     |
| Application                   | `apps/launcher/src/index.ts`                                                                             | 单进程启动与关闭                                                                                               |
| Product Plan                  | `docs/plan.md`                                                                                           | 产品架构与消息流水线                                                                                           |
| UI Design System              | `docs/ui-design-system.md`                                                                               | `@mg/ui` 视觉风格、明暗三态、强类型 i18n、分层动效与移动端响应式规范                                           |
| MVP Task Slices               | `docs/tasks/mvp-delivery.md`                                                                             | M1–M5 12 个垂直切片、依赖图、验收标准及 M6 远期需求记录                                                        |
| Quality Contract              | `docs/quality.md`                                                                                        | 质量门禁能力矩阵、工具版本选型证据与诊断边界说明                                                               |
