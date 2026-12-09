# Architecture Overview

Message Gateway 采用 **Bun Workspace Monorepo + 三层解耦微服务**架构，兼顾独立容器部署与单文件二进制分发。当前处于基础空壳与质量门禁基线阶段。

## 1. 模块分层与通信边界

```mermaid
flowchart LR
  MC["apps/mail-collector<br/>(:3100 内网)"] -->|"HTTP Bearer /internal/v1/events"| HUB_INT["apps/webhook-hub<br/>(:3001 内网管理与内部 API)"]
  EXT["公网 Webhook 来源"] -->|"HTTPS /hooks/:sourceKey"| HUB_PUB["apps/webhook-hub<br/>(:3000 公网入口)"]
  HUB_INT -->|"HTTP Bearer /internal/v1/dispatch"| CG["apps/chat-gateway<br/>(:3200 内网)"]
  HUB_PUB -.->|"同进程共享流水线"| HUB_INT
  SHARED["packages/shared<br/>(@mg/shared)"] -.-> MC
  SHARED -.-> HUB_INT
  SHARED -.-> CG
  LAUNCHER["apps/launcher<br/>(单文件二进制入口)"] -.-> MC
  LAUNCHER -.-> HUB_INT
  LAUNCHER -.-> CG
```

### 硬边界约束

1. **禁止跨模块直接耦合**：`apps/mail-collector`、`apps/webhook-hub`、`apps/chat-gateway` 之间禁止直接互相导入内部实现（`apps/launcher` 仅用于单文件模式装配各模块启动函数）。
2. **数据隔离**：三个服务各自持有独立的 SQLite 数据库文件（WAL 模式），零共享表。
3. **双端口物理隔离**：`apps/webhook-hub` 严格拆分公网入口服务器（`:3000`，仅暴露健康探针与后续 `/hooks/:sourceKey`）与管理/内部服务器（`:3001`，承载管理后台与 `/api/*`、`/internal/*`）。
4. **单一产物根 (`out/`)**：
   - 前端构建产物：`out/dist/<service>/`
   - 编译二进制产物：`out/bin/`
   - 守护进程状态锁：`out/run/<service>.json`
   - 后台守护日志：`out/logs/<service>.log`
5. **版本单一真相源（SSOT）**：根目录 `package.json` 的 `version` 字段为应用版本唯一权威来源，所有子包 `package.json` 与 `@mg/shared` 的 `APP_VERSION` 必须保持一致并由质量门禁强制校验。

## 2. Core File Map

| Area                  | File                                      | Responsibility                                                                                                |
| :-------------------- | :---------------------------------------- | :------------------------------------------------------------------------------------------------------------ |
| Root Lifecycle & Gate | `scripts/ctl.mjs`                         | 唯一原生运维与质量门禁入口（`start`/`stop`/`restart`/`status`/`build`/`quality`/`commit-msg`/`commit-range`） |
| Shared Contracts      | `packages/shared/src/version.ts`          | 应用版本导出与统一健康检查 Zod Schema（`healthPayloadSchema`）                                                |
| Shared Static Hosting | `packages/shared/src/static.ts`           | 兼容源码磁盘（`out/dist/<svc>`）与单文件内嵌资源的 Hono 静态托管工厂                                          |
| Mail Collector Entry  | `apps/mail-collector/src/server/index.ts` | 邮箱采集服务空壳 HTTP 入口（`:3100`）与健康探针                                                               |
| Mail Collector Web    | `apps/mail-collector/src/web/src/App.tsx` | 邮箱采集管理后台空壳 React 应用                                                                               |
| Webhook Hub Entry     | `apps/webhook-hub/src/server/index.ts`    | 中枢层双端口物理隔离空壳 HTTP 入口（公网 `:3000` / 管理 `:3001`）                                             |
| Webhook Hub Web       | `apps/webhook-hub/src/web/src/App.tsx`    | 中枢层管理后台空壳 React 应用                                                                                 |
| Chat Gateway Entry    | `apps/chat-gateway/src/server/index.ts`   | 推送网关空壳 HTTP 入口（`:3200`）与健康探针                                                                   |
| Chat Gateway Web      | `apps/chat-gateway/src/web/src/App.tsx`   | 推送网关管理后台空壳 React 应用                                                                               |
| Binary Launcher       | `apps/launcher/src/index.ts`              | 单文件二进制模式 CLI 参数解析与多/单模块进程装配入口                                                          |
| Quality Contract      | `docs/quality.md`                         | 质量门禁能力矩阵、工具版本选型证据与诊断边界说明                                                              |
| Product Plan          | `docs/plan.md`                            | 完整产品架构、契约、数据模型与里程碑计划书                                                                    |
