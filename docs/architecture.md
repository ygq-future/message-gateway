# Architecture Overview

Message Gateway 在一个 Bun 进程内完成邮件采集、Webhook 接入、隐私脱敏、AI 分析和消息投递。所有配置和消息记录保存在同一个 SQLite 数据库。

- 管理页面和 API 默认使用 `:3001`。
- 公网 Webhook 使用 `:3000`，仅开放健康检查和消息接入。请只将这个端口转发到公网。

## 1. 模块分层与通信边界

1. `apps/server` 负责应用装配、数据库初始化和生命周期。邮件采集、消息处理和投递模块在进程内通信。
2. 管理后台统一登录。公网监听器独立注册路由，不能访问管理 API。
3. 所有构建产物统一放入 `out/`。
4. **版本单一真相源（SSOT）**：根目录 `package.json` 的 `version` 字段为应用版本唯一权威来源，所有子包 `package.json` 与 `@mg/shared` 的 `APP_VERSION` 必须保持一致并由质量门禁强制校验。

## 2. Core File Map

仅列跨模块入口与难以从目录名直接推断的关键机制（常规路由、CRUD、表单与 UI 组件可直接按目录浏览）：

| Area                   | File                                                                  | Responsibility                                                                                                                 |
| :--------------------- | :-------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------- |
| Lifecycle & Gate       | `scripts/ctl.mjs`                                                     | 唯一运维与质量门禁入口（`dev`/`start`/`stop`/`build`/`quality`/`unlock-auth`/`reset-2fa`/`commit-*`）                          |
| Binary Packaging       | `scripts/build-binary.ts`                                             | 使用 `bun build --compile` 打包跨平台单文件可执行程序至 `out/bin/`（内嵌控制台与 ORT WASM）                                    |
| Dev Server             | `scripts/dev.mjs`、`scripts/dev-worker.mjs`                           | Vite HMR 管理控制台与可重启后端 Worker                                                                                         |
| Shared Contracts       | `packages/shared/src/contracts/`                                      | 跨模块 Zod v4 契约（事件、投递、AI/System One 配置、Guard 状态、SSE 事件、全链路 `limits.ts`）                                 |
| Shared Runtime         | `packages/shared/src/runtime/`                                        | 双模式密钥加载、脱敏日志与滚动、`bun:sqlite` WAL + Drizzle 迁移执行器                                                          |
| Background Worker IPC  | `packages/shared/src/runtime/task-worker.ts`                          | 独立线程请求响应与异常透传，供邮件解析指纹与 Guard WASM 推理共用                                                               |
| Shared Security        | `packages/shared/src/security/`                                       | AES-256-GCM、scrypt、入站 HMAC 验签、会话 Cookie、TOTP 2FA 与防爆破退避锁                                                      |
| Shared UI Base         | `packages/ui/src/`                                                    | OKLCH 明暗三态、强类型 `zh-CN`/`en-US` i18n、History 路由、Base UI 封装原语与动效                                              |
| App Entry              | `apps/server/src/index.ts`、`apps/server/src/app-composition.ts`      | CLI/桌面托盘启动入口（`index.ts`）与单进程模块装配、优雅关闭和双端口监听（`app-composition.ts`）                               |
| Unified Database       | `apps/server/src/database.ts`                                         | 统一 `message-gateway.db` 单连接初始化（`openAppDatabase`），通过 schema 视图共享给 Hub/Mail/Chat                              |
| HTTP Entry & Isolation | `apps/server/src/hub-app.ts`                                          | 公网 Webhook `:3000` 与管理后台 `:3001` 双端口物理隔离挂载                                                                     |
| Static Hosting         | `apps/server/src/static.ts`                                           | 兼容磁盘 `out/dist/console/` 与单文件内嵌资源的 Hono 静态托管                                                                  |
| Realtime SSE           | `apps/server/src/events.ts`                                           | 进程内事件总线与 `/api/events` SSE 推送（心跳保活与断连清理）                                                                  |
| Auth Security Store    | `apps/server/src/auth-security.ts`                                    | 管理员会话 epoch 吊销、按 IP 退避锁与加密 TOTP/恢复码持久化                                                                    |
| Polling Batch Worker   | `apps/server/src/polling-batch-worker.ts`                             | 共享单飞轮询批处理调度器（`start`/`kick`/`stop`/`flush` 与中断重入），供 Outbox 与投递队列共用                                 |
| Backup & Restore       | `apps/server/src/backup/{envelope,tables,service}.ts`                 | 强制口令加密备份信封、跨 `ENCRYPT_KEY` 重加密与宿主机网卡兼容性跳过导入                                                        |
| Processing Pipeline    | `apps/server/src/processing/{pipeline,evaluate}.ts`                   | 全链路编排：入站 → 静态匹配 → 按需 AI 分析 → 共享求值内核（`evaluate.ts`，与 Dry-Run 共用）→ 派发 → 审计                       |
| Ingress & Mail Dedup   | `apps/server/src/ingress/internal-mail.ts`                            | 内部邮件直通入口、跨账号正文去重（`mail-dedup.ts`）与 `push_outbox` 结果回写                                                   |
| Privacy Firewall       | `apps/server/src/redaction/`                                          | `AiSafeEvent` 类型边界、内存 `PlaceholderVault`（绝不落盘）、前置 URL 参数折叠、正则护栏与校验器                               |
| AstrLink Guard         | `apps/server/src/redaction/astrlink-guard/`                           | 本地模型下载/校验/WASM 推理/空闲回收，以及外部 URL（`/health` + `/detect`）远程推理                                            |
| AI & System One        | `apps/server/src/ai/`                                                 | 多节点配置与就绪门槛判定（`readiness.ts`）、System One 双门控快判（`systemone.ts`）与故障切换                                  |
| OTP Pre-Screen         | `apps/server/src/routing/otp-detection.ts`                            | 始终启用的三态本地预筛（高置信直通、疑似告警升级、硬排除直交 AI），与渲染共用 OTP 提取                                         |
| Dry-Run Simulator      | `apps/server/src/dry-run/simulator.ts`                                | 纯内存 5 阶段模拟、字符级脱敏/还原 Diff 与审计导入（零写库零派发）                                                             |
| Delivery Aggregation   | `apps/server/src/message-deliveries.ts`                               | 按事件/派发 ID 聚合邮件出队、审计与目标投递，折叠重复邮件后分页                                                                |
| Mail Selective Fetch   | `apps/server/src/mail/imap/structure.ts`                              | 基于 `ENVELOPE` + `BODYSTRUCTURE` 按分片拉取正文、跳过附件二进制并提取附件元数据                                               |
| Mail Body Hashes       | `apps/server/src/mail/imap/body-hashes.ts`                            | 截断前计算精确/标准化/去转发头正文 SHA-256 指纹，供跨账号去重使用                                                              |
| Mail Outbox Receipts   | `apps/server/src/mail/outbox/status.ts`                               | 区分传输与处理状态，判定重试/重放/删除资格并兼容历史 `legacy` 状态                                                             |
| Chat Destinations      | `apps/server/src/chat/{channel-summaries,destinations,deliveries}.ts` | 渠道统一读模型（`channel-summaries.ts`）、接收位置/接收组 CRUD（`destinations.ts`）与投递查询（`deliveries.ts`）               |
| Chat Binding & Worker  | `apps/server/src/chat/{binding,worker}/`                              | 120s 临时绑定会话引擎与 SQLite 持久化投递重试队列（5 次转死信）                                                                |
| Console App            | `apps/console/src/`                                                   | 独立管理控制台（`pages/` 8 个页面 + `DryRunTimeline.tsx`、`features/` 12 个业务目录、`api/`、`shared/` 共享 hooks 与 helpers） |
| Docs                   | `docs/{plan,ui-design-system,quality}.md`                             | 产品蓝图与数据模型、UI 设计系统规范、质量门禁契约                                                                              |
