# Architecture Optimization & Behavioral Boundary Plan

> **临时优化计划文档（Temporary Plan）**：本文档用于跟踪架构深化、代码体量瘦身与表单/写接口行为边界优化的实施方案与进度。**全部选定项落地并验证通过后，请直接删除本文件。**

## 1. 背景与现状基线

基于当前工作区实测（2026-12-23），仓库共 **420 个代码文件 / 119,018 行**（源码 **310 文件 / 82,199 行**，测试 **110 文件 / 36,819 行**）：

| 区域                  | 源码文件 | 源码行数 | 测试行数 | 现状诊断                                                                                                                                                                                                                       |
| :-------------------- | -------: | -------: | -------: | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server/src`     |      139 |   36,598 |   26,818 | `redaction/`（4,611 行，含 DeBERTa/SentencePiece 分词器、ONNX WASM 推理、内置规则）与 IMAP 选择性拉取属**真实领域复杂度**；冗余主要来自**历史 4 服务拆分残留边界**、**路由校验样板**、**命令式备份表**及**无幂等守护的写接口** |
| `apps/console/src`    |       94 |   28,512 |    7,165 | 冗余集中在**手写镜像 DTO 与三套旧客户端垫片**（`api/` 2,456 行）、**10 个抽屉/表单重复状态机**、**死代码页面**及 **600–1,180 行巨型组件**                                                                                      |
| `packages/ui/src`     |       35 |    9,264 |    1,224 | 整体精炼（i18n 词典占 3,940 行，仅约 27 个孤立废弃 key）                                                                                                                                                                       |
| `packages/shared/src` |       37 |    6,079 |    1,612 | 共享契约覆盖不全导致前端被迫手写镜像 46 个 DTO 类型                                                                                                                                                                            |
| `scripts/`            |        5 |    1,746 |        — | 统一运维、构建与打包脚本，体量合理                                                                                                                                                                                             |

### 优化目标

1. **功能零退化**：不删减任何现有产品能力，保持现行数据库数据、`.mgbackup` 备份档案和对外 HTTP 契约兼容。
2. **代码量有效瘦身**：通过模块深化与去重，预计净减 **~4,800–6,700 行源码**（不含测试同步精简）。
3. **行为边界收口**：
   - 前端表单统一支持**脏值比对**（未修改时禁止/短路保存，不发请求）与**同步防重提交锁**（杜绝双击/连按 Enter 同 tick 并发提交）。
   - 后端写接口统一具备**无变更幂等短路**，避免无意义的实时代理探测、密钥重加密、版本号递增、缓存驱逐、轮询重建与数据库写放大。

---

## 2. 待确认决策项（执行前确认）

1. **未修改表单点击保存的交互策略**：
   - **选项 A（推荐）**：编辑态无修改时**禁用保存按钮** + 提交函数内部双保险短路不发请求；新建态允许提交。
   - **选项 B**：保存按钮保持可点，无修改点击时直接静默收起抽屉（或提示“无变更”）且不发请求。
2. **前端零调用的旧 Chat 底层 CRUD 接口处置**（`apps/server/src/chat/routes/admin-channels.ts` 中的 `GET/POST/PATCH /api/channels`、`GET/POST/PATCH/DELETE /api/bindings*`、`POST /api/bindings/:id/switch-provider` 及 `apps/server/src/chat/destinations.ts:806-1009` 的 `switchBindingProvider`，合计约 **520 行**）：
   - **移除**（与旧仪表盘路由一同清理，仅保留前端实际使用的 `/api/chat/destinations*`、`/api/chat/destination-groups*`、`GET /api/chat/channels`、`DELETE /api/chat/channels/:id`）；或
   - **保留**（为未来外部 API 或高级能力预留）。

---

## 3. 五大重构模块（按优先级排序）

### Phase 1：统一前后端「表单提交 + 写操作幂等」行为边界（`Strong`）

> 预计净减代码量：**~650–900 行**（前端抽屉/表单样板大幅收敛），同时补齐全部 23 个前端表单/变更点与 11 类后端写入口的行为边界，并顺带修复审计发现的 3 处真实 Bug。

```mermaid
flowchart LR
  subgraph Before["Before (分散样板 + 边界漏洞)"]
    F1["23 个表单各自维护 saving/error/dirty"] --> B1["无同步 Ref 锁 / 不拦无变更"]
    B1 --> API1["PUT / PATCH"]
    API1 --> DB1["无条件探测 + 重加密 + 写库 + 副作用"]
  end
  subgraph After["After (双端统一深模块)"]
    F2["useFormSubmission + useDrawerForm + FormDrawer"] --> G1["同步 inFlightRef 防重 + !dirty 禁用/短路"]
    G1 -->|"仅真正变更且单飞"| API2["PUT / PATCH"]
    API2 --> G2["后端等值比对 + 密文保活 + 按差异触发副作用"]
    G2 -->|"无变更"| NOOP["直接 200 返回现值 (0 写库 / 0 副作用)"]
    G2 -->|"有变更"| DB2["原子写库 + 精确副作用"]
  end
```

#### 1.1 前端统一原语设计

- **`useFormSubmission`**：
  - 内置同步 `inFlightRef` 锁，阻断同 tick 双击 / Enter 连击竞态（不依赖 React 下一帧 `disabled` 渲染）。
  - 支持 `isDirty` 与 `allowCleanSubmit`（编辑态默认 `false`，无变更时直接短路不调用提交函数；新建态 `true`）。
  - 统一暴露 `{ submitting, error, setError, submit, canSubmit }`。
- **`useDrawerForm` + `<FormDrawer>`**：
  - 在 `packages/ui/src/components/drawer-drafts.ts` 的 `useDrawerDraft` 与 `useDrawerCloseGuard` 之上封装 `initializedKeyRef` 初始化、草稿恢复、同步提交锁、标准底部错误栏与保存按钮状态。
  - 统一保存成功后用服务端规范化返回值调用 `markSaved(nextValue)`，避免服务端 trim/归一化导致抽屉未关闭时产生假脏状态。
  - 替换 9 个可编辑抽屉的重复样板与两套不一致的 footer 写法（`Drawer footer` vs 内嵌 `StickyFormActions`）。
- **认证页、确认弹窗与内联控件防重**：
  - `packages/ui/src/components/auth-views.tsx` + `apps/console/src/App.tsx`：为首次设置密码、登录、MFA 验证补充同步 `inFlightRef` 防重锁（防止连按 Enter 触发双重防爆破计数或撞废一次性恢复码）。
  - `packages/ui/src/components/overlays.tsx`（`ConfirmDialog`）：补充 `onConfirm` 同步锁，并在 `loading={true}` 时阻止弹窗关闭（与 `Drawer` 保持一致）。
  - 内联切换与排序操作（`AiPage`、`RoutingPage`、`RedactionPage`、`SourceActions`、`AiFailureHistory`、`SettingsPage` 留存天数）：补齐并发锁与“新值等于当前值直接跳过”的短路判断。
- **修复 `use-guard-lifecycle.ts`**：
  - `apps/console/src/features/guard/use-guard-lifecycle.ts:236` 的 `saveSettings` 补回遗漏的 `busyRef.current` 检查。
  - 将单向置脏的 `draftDirty` ref 改为基于 `drawerDraftsEqual` 的结构比对（用户改回去即恢复 clean）。

#### 1.2 审计发现的顺带 Bug 修复

1. **`apps/console/src/pages/SettingsPage.tsx:83-94`**：加载设置失败时的提示条件写反为 `if (!active)`，导致卸载后才弹 toast；应改为 `if (active)`。
2. **`apps/console/src/api/backup.ts:21-41`**：`exportBackup` 绕过 `requestJson`，未在 HTTP 401 时触发 `unauthorizedListener?.()`。
3. **`apps/console/src/features/guard/use-guard-lifecycle.ts:236-247`**：`saveSettings` 是该文件中唯一忘记检查 `busyRef.current` 的操作。

#### 1.3 前端全部表单与持久化操作边界矩阵（23 项）

| #   | 组件 (`path:line`)                                                                                | 保存目标                      | 接口                                                 | 现状脏检                    | 现状防无变更提交                  | 现状防重提交            | 目标状态                                              |
| :-- | :------------------------------------------------------------------------------------------------ | :---------------------------- | :--------------------------------------------------- | :-------------------------- | :-------------------------------- | :---------------------- | :---------------------------------------------------- |
| 1   | `features/ai/AiPolicyDrawer.tsx:120,245`                                                          | AI 系统提示词策略             | `PUT /api/ai/policy`                                 | 有 (`useDrawerDraft`)       | **无**（紧邻未保存提示仍可提交）  | 仅 React state          | 迁移 `<FormDrawer>`，无变更禁用+短路+Ref 锁           |
| 2   | `features/ai/AiProviderDrawer.tsx:152,363`                                                        | 新建/编辑 AI 节点             | `POST/PATCH /api/ai/providers`                       | 有 (`useDrawerDraft`)       | **无**                            | 仅 React state          | 迁移 `<FormDrawer>`，编辑态禁空提交+`markSaved(next)` |
| 3   | `features/ai/SystemOnePanel.tsx:167,648`                                                          | System One 快判配置           | `PUT /api/systemone`                                 | 有 (`isSystemOneDirty`)     | 仅按钮禁用，handler 未短路        | 仅 React state          | 迁移 `useFormSubmission`，补 handler 短路+Ref 锁      |
| 4   | `features/ai/AiFailureHistory.tsx:145`                                                            | AI 失败记录留存天数           | `PUT /api/ai/failures/settings`                      | 无                          | **无**                            | 无 handler 锁           | 等值短路 + Ref 锁                                     |
| 5   | `features/redaction/RedactionRuleDrawer.tsx:112,259`                                              | 新建/编辑脱敏规则             | `POST/PATCH /api/redaction/rules`                    | 有 (`useDrawerDraft`)       | **无**                            | 仅 React state          | 迁移 `<FormDrawer>` + `markSaved(next)`               |
| 6   | `features/guard/use-guard-lifecycle.ts:236` + `GuardAdvancedSettings.tsx:216`                     | AstrLink Guard 设置/远端 URL  | `PUT /api/guard`                                     | 单向 sticky ref（改回仍脏） | 高级设置无拦截                    | **Bug**：漏查 `busyRef` | 结构脏检 + 补 `busyRef` + 无变更短路                  |
| 7   | `features/source/SourceDrawer.tsx:247,459`                                                        | 新建/编辑 Webhook 源          | `POST/PATCH /api/sources`                            | 有 (`useDrawerDraft`)       | **无**                            | 仅 React state          | 迁移 `<FormDrawer>` + `markSaved(next)`               |
| 8   | `features/source/MailDedupSettings.tsx:132,215,562`                                               | 跨邮箱去重策略                | `PUT /api/settings/mail-dedup`                       | 有 (`JSON.stringify`)       | 仅按钮禁用，handler 未短路        | 仅 React state          | 迁移 `useFormSubmission` + 统一结构比对               |
| 9   | `features/mail/AccountDrawer.tsx:229,322`                                                         | 新建/编辑 IMAP 邮箱           | `POST/PATCH /api/mail/accounts`                      | 有 (`useDrawerDraft`)       | **无**                            | 仅 React state          | 迁移 `<FormDrawer>` + `markSaved(next)`               |
| 10  | `features/routing/RoutingRuleDrawer.tsx:247` + `RoutingRuleForm.tsx:582`                          | 新建/编辑路由规则             | `POST/PATCH /api/routing/rules`                      | 有 (`useDrawerDraft`)       | **无**（空提交仍增 DB `version`） | 仅 React state          | 迁移 `<FormDrawer>`，无变更禁空提交                   |
| 11  | `features/chat/ProviderAccountDrawer.tsx:240,507`                                                 | 新建/编辑推送机器人           | `POST/PATCH /api/chat/providers`                     | 有 (`useDrawerDraft`)       | **无**                            | 仅 React state          | 迁移 `<FormDrawer>` + `markSaved(next)`               |
| 12  | `features/destination/DestinationQuickWizard.tsx:547,584`                                         | 快速向导建机器人与目标        | `POST /api/chat/{providers,destinations}`            | 有 (`useDrawerDraft`)       | 新建流（无需脏检拦截）            | **无** handler 锁       | 接入 `useFormSubmission` 补 Ref 锁                    |
| 13  | `pages/DestinationsPage.tsx:221,532`                                                              | 重命名接收位置                | `PATCH /api/chat/destinations/:id`                   | 有 (`useDrawerDraft`)       | **无**                            | **无** handler 锁       | 迁移 `<FormDrawer>`                                   |
| 14  | `pages/DestinationsPage.tsx:266,499`                                                              | 新建/编辑接收组               | `POST/PATCH /api/chat/destination-groups`            | 有 (`useDrawerDraft`)       | **无**                            | **无** handler 锁       | 迁移 `<FormDrawer>`                                   |
| 15  | `features/network/NetworkSettings.tsx:86,350`                                                     | 公网 Webhook 监听配置         | `PUT /api/network`                                   | **无**                      | **无**                            | **无** handler 锁       | 结构脏检 + `useFormSubmission`                        |
| 16  | `pages/SettingsPage.tsx:147,424`                                                                  | 全局出站代理                  | `POST /api/network/proxy/test` + `PUT /api/settings` | **无**                      | **无**（无变更仍探测+写库）       | **无** handler 锁       | 结构脏检 + `useFormSubmission`                        |
| 17  | `pages/SettingsPage.tsx:179,496`                                                                  | Chat 网关配额与超时           | `PATCH /api/chat/settings`                           | **无**                      | **无**                            | **无** handler 锁       | 结构脏检 + `useFormSubmission`                        |
| 18  | `pages/SettingsPage.tsx:210,301`                                                                  | 消息留存天数                  | `PUT /api/settings`                                  | **无**                      | **无**（选同值仍写库）            | 仅 React state          | 等值短路 + Ref 锁                                     |
| 19  | `pages/SettingsPage.tsx:226,565`                                                                  | 修改管理员密码                | `POST /api/auth/change-password`                     | N/A                         | N/A                               | **无** handler 锁       | 接入 `useFormSubmission` 补 Ref 锁                    |
| 20  | `features/security/TwoFactorSection.tsx:54-122`                                                   | 2FA 开启/确认/关闭/重置恢复码 | `POST /api/auth/2fa/*`                               | N/A                         | N/A                               | 仅 React state          | 补同步 Ref 锁                                         |
| 21  | `features/backup/BackupSettings.tsx:218,413,968`                                                  | 导出/解密预览/导入备份        | `POST /api/backup/{export,preview,import}`           | N/A                         | N/A                               | **无** handler 锁       | 补同步 Ref 锁                                         |
| 22  | `App.tsx:152-199` + `packages/ui/src/components/auth-views.tsx`                                   | 初始化密码/登录/MFA 验证      | `POST /api/auth/{setup,login,2fa/verify}`            | N/A                         | N/A                               | **无** handler 锁       | 补同步 Ref 锁                                         |
| 23  | 内联控件：`AiPage:140,154`、`RoutingPage:171,187,252`、`RedactionPage:107`、`SourceActions:29,42` | 开关/排序/推送语言            | `PUT/PATCH ...`                                      | N/A                         | `changePushLocale` 未判等值       | `moveRule` 等无并发锁   | 补按项并发锁 + 等值短路                               |

#### 1.4 后端写操作幂等与副作用防护矩阵（11 项）

| 接口 / 函数                                                                                                                 | 位置                                                               | 现状无变更副作用                                                                                            | 优化策略                                                                                 |
| :-------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------- |
| `writeSetting` & `PUT /api/settings`                                                                                        | `settings.ts:59-129`, `routes/admin-settings.ts:81-118`            | 未变 `defaultProxyUrl` 仍跑 `proxyMonitor.checkUrl`、用新 IV 重加密写库；未变 `messageRetentionDays` 仍写库 | `writeSetting` 对比 `valueJson` 无变跳过；代理先对比解密明文，未变跳过探测、重加密与写库 |
| `PUT /api/guard`                                                                                                            | `routes/admin-guard.ts:57-87`, `astrlink-guard/manager.ts:143-190` | 无变更仍写库、调 `guard.configure()`、发 SSE `guard.status`、重置空闲计时器                                 | 比对规范化后的 `GuardSettings`，未变直接返回当前状态                                     |
| `PUT /api/systemone`                                                                                                        | `routes/admin-systemone.ts:37-85`, `settings.ts:367-462`           | 未变自定义代理仍实时探测；`setSystemOneConfig` 无条件重加密 `proxyUrl` 与 `apiKey`                          | 明文未变保留原密文，跳过代理探测与无变更写库                                             |
| `PATCH /api/ai/providers/:id`                                                                                               | `routes/admin-ai.ts:294-350`, `ai/providers.ts:392-456`            | 未变自定义代理仍跑无缓存探测 (`maxAgeMs: 0`)；无条件重加密 `proxyUrl` 并刷新 `updatedAt`                    | 仅当有效代理明文变化时探测与重加密；字段全等则不执行 `UPDATE`                            |
| `PATCH /api/mail/accounts/:id`                                                                                              | `mail/routes/account-handlers.ts:190-322`                          | 无变更仍探测代理、重加密、写库并无条件触发 `scheduler.refresh(id)`                                          | 对比变更字段；仅调度/IMAP/凭据/启停/代理变更时才 `scheduler.refresh(id)`                 |
| `PATCH /api/chat/providers/:id`                                                                                             | `chat/routes/admin-providers.ts:255-415`                           | 无变更或仅改名仍探测代理、重加密、写库并无条件调用 `invalidateAccountCache` 驱逐 QQ `access_token`          | 仅凭据/配置/代理变更时驱逐缓存；全等跳过写库                                             |
| `PATCH /api/chat/destination-groups/:id`                                                                                    | `chat/destinations.ts:598-666`                                     | 成员未变时仍 `DELETE` 全部 `channel_bindings` 并重新 `INSERT` 新 UUID                                       | 按 `(providerAccountId, targetType, targetId)` 差量增删，保持绑定 ID 稳定                |
| `PATCH /api/chat/{destinations,channels,bindings}/:id`                                                                      | `chat/destinations.ts:418-460`, `chat/routes/admin-channels.ts`    | 字段无变更仍执行 `UPDATE` 并刷 `updatedAt`                                                                  | 差量判定，无变更直接返回当前记录                                                         |
| `PATCH /api/routing/rules/:id` & `PUT /api/routing/rules/order`                                                             | `routing/store.ts:201-265,304-327`                                 | 空 PATCH 递增 `version` 并写库；排序更新全部行                                                              | 字段全等跳过更新且不递增 `version`；排序仅更新 `priority` 实际变化的行                   |
| 其余 PUT/PATCH (`ai/settings`, `ai/policy`, `mail-dedup`, `chat/settings`, `sources/:id`, `redaction/rules/:id`, `network`) | 对应 store/repository                                              | 无变更仍写库并刷新 `updatedAt`（`sources` 还会重加密未变密钥）                                              | 统一补齐等值短路与密文保活                                                               |
| 启动 `ensureBuiltInRedactionRules`                                                                                          | `redaction/rules.ts:365-406`                                       | 每次启动在事务外跑 30+ 次 `ON CONFLICT DO UPDATE` 刷新所有内置规则 `updatedAt`                              | 合并为单事务，且字段全等时跳过 `UPDATE`                                                  |

---

### Phase 2：彻底清除「历史 4 服务拆分」残留的后端进程内边界（`Strong`）

> 预计净减代码量：**~950–1,100 行**（若一并移除 0 调用的底层 `/channels` & `/bindings` CRUD 则达 **~1,500 行**）；同时启动减少 3 次迁移执行、运行期减少 2 条 SQLite 连接、每封邮件减少 2 次写事务。

```mermaid
flowchart LR
  subgraph Before["Before (单进程内模拟 4 服务)"]
    DB0["message-gateway.db"] --- H1["Hub DB Handle"]
    DB0 --- H2["Mail DB Handle"]
    DB0 --- H3["Chat DB Handle"]
    Hub["Hub App"] -->|"new Request() 转发"| MailApp["Mail Hono App"]
    Hub -->|"new Request() 转发"| ChatApp["Chat Hono App"]
    MailW["Outbox Worker"] -->|"假 HTTP 头 + 3 事务"| Hub
    Hub -->|"假异步 Port + 二次 Zod"| Chat["Chat Runtime"]
  end
  subgraph After["After (统一单体内核)"]
    DB1["单一 SQLite 连接 + 全表 Schema"]
    App["单一 Hono Admin App (app.route 挂载)"]
    MailW2["PushOutboxWorker (保留异步解耦)"] -->|"直调 ingestMailEvent + 1 原子更新"| Pipe["Processing Pipeline"]
    Pipe -->|"进程内直调 (测试可注入替身)"| Chat2["Chat Dispatch"]
  end
```

- **涉及文件**：
  - `apps/server/src/{index,database,hub-app,runtime}.ts`
  - `apps/server/src/{db,mail/db,chat/db}/index.ts`、`apps/server/src/mail/db/schema.ts`、`apps/server/src/{mail,chat}/index.ts`
  - `apps/server/src/mail/outbox/{worker,status}.ts`、`apps/server/src/ingress/internal-mail.ts`
  - `apps/server/src/chat/routes/admin-operations.ts`、`apps/server/src/mail/routes/admin-operations.ts`、（可选）`apps/server/src/chat/routes/admin-channels.ts` & `apps/server/src/chat/destinations.ts`
- **关键改动**：
  1. **单一 SQLite 连接**：`openAppDatabase(dbPath)` 启动时只开一次库、跑一次迁移、共享单一连接句柄给 Hub/Mail/Chat（保持单元测试传入 `:memory:` 独立初始化的能力）；清理零调用的 `mail_collector_system_settings` 代码引用（保留历史表兼容）。
  2. **收敛进程内假异步 Port**：移除 `ChatGatewayPort`/`MailSourcePort` 的 `Promise.resolve` 包装、重复 `pushDispatchResponseSchema.parse` 及不可能发生的 `gatewayState.online = false` 死分支（测试保留最小注入点）。
  3. **简化 Mail→Hub 出队协议**：**保留 `push_outbox` 表与 `PushOutboxWorker` 异步解耦及 `generation > 0` 手动重放语义**；删除假 HTTP headers、HTTP 状态码映射、`reserveDispatchAttempt` 预占与 `markHubLegacyAccepted` 写入（读取旧库记录时仍兼容识别 `'legacy'`），将每封邮件的 3 次写事务 + 回查 `findEventAudit` 收敛为 1 次原子完成更新。
  4. **原生 Hono 路由挂载 + 清理零调用旧仪表盘路由**：用 `app.route('/api/mail', ...)` / `app.route('/api/chat', ...)` 替代 `new Request(url, c.req.raw)` 克隆转发；删除前端与脚本 0 调用的旧独立服务路由（`GET /api/chat/{overview,deliveries,deliveries/:id,quotas}`、`GET /api/mail/{overview,outbox}`，约 415 行）；按决策 #2 处置底层 `/channels` & `/bindings` CRUD 与 `switchBindingProvider`（约 520 行）。

---

### Phase 3：以 `@mg/shared/contracts` 作为契约 SSOT，消除前端 DTO 镜像与死代码（`Strong`）

> 预计净减代码量：**~1,400–1,750 行**（`apps/console/src/api/` 体积直接砍半）。

- **涉及文件**：
  - `packages/shared/src/contracts/`
  - `apps/console/src/api/{index,chat,mail,http,backup,types-sources,types-ai-routing,types-audits}.ts`
  - 死文件与孤立测试/词条：`apps/console/src/features/chat/ProvidersPage.tsx`（336 行）、`apps/console/tests/chat-web.test.tsx`、`packages/ui/src/i18n/dictionaries/`
- **关键改动**：
  1. **契约上提与去重**：将 46 个在 `apps/console/src/api/` 手写镜像的纯 DTO 类型/Zod Schema 统一收口到 `@mg/shared/contracts`；消除 5 个已存在于 shared 却被前端重复声明的类型（`DeliveryJobStatus`、`RoutingRulePushLocale`、`RedactionSpanReport`、`SourceType`、`SourceAdapterType`）、4 处重复 `ProxyMode`、重复 `AuthStatus` 与重叠的 `ProviderAccount`/`GatewayProviderAccount`。
  2. **合并三套历史 API 客户端**：合并 `hubApi` / `gatewayApi` / `collectorApi` 为按领域组织的单一客户端，移除 `/api`→`/api/{mail,chat}` 路径重写垫片、重复接口封装（`/api/chat/providers*`、`/api/mail/accounts/*`）与未使用的 `testPush`、`api/chat.ts:396-412` / `api/mail.ts:238-243` 冗余转发。
  3. **清理死代码**：删除 0 引用的 `ProvidersPage.tsx`（逻辑已完整迁入 `BotDestinationsPanel.tsx`），迁移/清理对应旧单测，移除 ~27 个已孤立的 i18n key。

---

### Phase 4：后端通用底座收敛（路由校验 + 声明式备份 + 共享 Worker/Provider）（`Strong`）

> 预计净减代码量：**~1,000–1,250 行**（纯内部去重，对外接口与数据格式零变化）。

- **涉及文件**：
  - 全量 20 个路由文件（5,236 行）+ `packages/shared/src/http.ts:31-101`
  - `apps/server/src/backup/{service,tables}.ts`
  - `apps/server/src/mail/outbox/worker.ts`、`apps/server/src/chat/worker/delivery-worker.ts`
  - `apps/server/src/chat/providers/{qq-official,telegram}.ts`、`apps/server/src/chat/destinations.ts`、`apps/server/src/dry-run/simulator.ts`、`apps/server/src/processing/pipeline.ts`
- **关键改动**：
  1. **共享路由校验 Helper**：抽取 `parseJsonBody(c, schema, opts)` / `parseQuery(c, schema)`，统一处理 52 处 `readJsonBody` + 68 处 `.safeParse` + 64 处 `formatZodIssues` 及 3 种可选空 body 解析写法（保留精确 400 JSON 格式与文案，约减 450–550 行）；合并 `packages/shared/src/http.ts` 中 `readBodyWithLimit` / `readResponseBodyWithLimit` 66 行重复代码。
  2. **声明式备份分段表 + AAD SSOT**：用单一 `BACKUP_SECTION_SPECS` 驱动 `getBackupSummary`、`exportBackup`、`importBackup` 与代理扫描（保持 `IMPORT_APPLY_ORDER`、外键事务包裹与 `.mgbackup` 格式完全兼容，约减 280–340 行）；`backup/tables.ts` 中 6 处硬编码 AAD 字符串改为直接导入源模块常量，消除静默解密漂移风险。
  3. **共享 Worker & Provider 底座**：抽取 `PollingBatchWorker` 供 `PushOutboxWorker` 与 `DeliveryWorker` 共用（约减 100–130 行）；抽取 Chat Provider 公共消息拼装/安全 JSON 读取/重试错误包装 helper（约减 120–160 行）；`chat/destinations.ts` 新增单 ID 投影 `getChannelSummary(runtime, id)` 替代写后全表 `listChannelSummaries().find(...)`，并复用测试推送逻辑；抽取 `simulator.ts` 与 `pipeline.ts` 共享的规则派发与降级循环。

---

### Phase 5：前端高频样板收敛与巨型组件拆解（`Worth Exploring`）

> 预计净减代码量：**~1,200–1,700 行**（含高频样板消除与重复初始拉取合并），并将 600–1,180 行组件拆分至 200–450 行内聚边界。

- **涉及文件**：
  - 新增共享工具：`apps/console/src/shared/`（`errorMessage`、`useAsyncResource`、`useConfirmAction`、`useProxyProbe`）
  - 巨型组件与状态碎片化组件：`DestinationQuickWizard.tsx`（1,180L / 27 `useState`）、`BackupSettings.tsx`（1,025L / 29 `useState`）、`SourcesPage.tsx`（998L / 29 `useState`）、`SystemOnePanel.tsx`（794L）、`AccountDrawer.tsx`（776L）、`AiPage.tsx`（713L）、`routing/model.ts`（671L）、`SettingsPage.tsx`（615L）、`MailDedupSettings.tsx`（607L）、`DestinationsPage.tsx`（560L）、`ProviderAccountDrawer.tsx`（515L / 10 字段 `useState`）、`GuardCard.tsx`（83L 浅包装）
- **关键改动**：
  1. 用 `errorMessage(err)` 替代 105 处 `err instanceof Error ? err.message : String(err)` 与 5 处局部实现。
  2. 用 `useAsyncResource` 收敛 29 处 `useEffect` + `let active = true` 拉取，并合并 `DestinationsPage`、`SystemOnePanel`、`BackupSettings`、`AiPage` 中 `load()` 与 `useEffect` 逐字重复的初始加载代码。
  3. 用 `useConfirmAction` 统一 19 处 `<ConfirmDialog>` 删除确认状态三件套；用 `useProxyProbe` 合并 `ProxyFields`、`SettingsPage`、`BackupSettings` 三处重复的代理连通性测试。
  4. 将 `DestinationQuickWizard`（16 个字段 state）与 `ProviderAccountDrawer`（10 个字段 state + 重复构造 `config`/`secret`）收敛为单对象 `draft`；按单一职责拆解 `BackupSettings`（Export/Import/SectionChecklist）、`SettingsPage`（Proxy/Gateway/Password 子区块）、`routing/model.ts`（标签摘要 vs 草稿校验）等超大文件；收敛浅层透传包装 `GuardCard.tsx`。

---

## 4. 建议执行顺序与验收标准

推荐执行顺序：**Phase 1（行为边界 + 修 Bug）→ Phase 3 & 4（零风险大块瘦身）→ Phase 2（单 DB 连接与去残余服务边界）→ Phase 5（前端组件与样板收口）**。

### 进度清单

- [ ] **Phase 1**：统一前后端表单脏检、无变更不落库、防重提交与写操作幂等（含 3 处顺带 Bug 修复及行为测试）
- [ ] **Phase 2**：单 SQLite 连接、去进程内假异步 Port、简化 Mail→Hub 出队协议、Hono 原生路由挂载与旧路由清理
- [ ] **Phase 3**：契约上提 `@mg/shared/contracts`、合并前端三套旧 API 客户端、删除 `ProvidersPage.tsx` 及孤立 i18n key
- [ ] **Phase 4**：共享路由校验 Helper、声明式备份分段表 + AAD SSOT、共享 Worker/Provider 底座
- [ ] **Phase 5**：前端共享 hooks/helpers 与巨型组件内聚拆解
- [ ] **收尾验收**：
  - [ ] 全量通过 `bun run quality`（`topology-version` / `format` / `typecheck` / `lint-lsp` / `test` / `build`）
  - [ ] 同步更新 `docs/architecture.md` Core File Map（如有核心模块增删拆分）
  - [ ] 重新同步 XERJ 索引并完成 `post-impl` 7 维收敛审查
  - [ ] **删除本临时文档 `docs/tasks/arch-optimize-plan.md`**
