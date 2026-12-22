# MVP Delivery Plan — Vertical Slices (M1–M5)

> **归档说明**：本文记录早期三服务（`mail-collector` / `webhook-hub` / `chat-gateway`）拆分时期的 M1–M5 切片演进历史。当前仓库已合并为单进程后端 `apps/server` + 独立前端 `apps/console`（统一数据库 `message-gateway.db`、统一构建产物 `out/dist/console/`），现行架构与规范请以 [`docs/architecture.md`](../architecture.md) 和 [`docs/plan.md`](../plan.md) 为准。

## Overview & Context

- **Goal**: Deliver the complete Message Gateway MVP (M1–M4) plus optional local privacy guard enhancement and dual-track Docker / single-binary delivery (M5) across 12 dependency-ordered vertical slices.
- **Canonical Specs**:
  - Product architecture, data model & contracts: [`docs/plan.md`](../plan.md)
  - Module boundaries & Core File Map: [`docs/architecture.md`](../architecture.md)
  - Frontend design system, theme, i18n, animation & responsive contract: [`docs/ui-design-system.md`](../ui-design-system.md)
  - Quality gate contract: [`docs/quality.md`](../quality.md)
- **Core Architectural Seams**:
  1. Three isolated services (`mail-collector :3100`, `webhook-hub :3000/:3001`, `chat-gateway :3200`) communicating strictly over HTTP JSON contracts in `@mg/shared`, each with its own SQLite (WAL) database and independent SPA built into `out/dist/<service>/`.
  2. Type-level outbound AI privacy firewall (`AiSafeEvent`) using deterministic `HMAC-SHA256`-keyed per-request in-memory reversible placeholder replacement & restoration (`PlaceholderVault`); restoration maps are never persisted to disk.
  3. Shared responsive `@mg/ui` design system (`@base-ui/react`, OKLCH light/dark/system, zero-dep strongly-typed `zh-CN`/`en-US` i18n, desktop high-density + mobile `<768px` adaptive layout).
  4. Every slice leaves `bun run quality` green (`exit 0`) and fits cleanly in one focused implementation session.
- **UI Evolution Note**: Specific admin page layouts and interactive micro-flows may be refined iteratively during implementation while preserving API contracts and `@mg/ui` responsive/a11y invariants.

### Dependency Graph

```mermaid
flowchart LR
  S01["01 @mg/shared"] --> S03["03 Gateway Core"]
  S01 --> S05["05 Hub Ingress"]
  S02["02 @mg/ui"] --> S04["04 Gateway UI & Wizard"]
  S03 --> S04
  S01 --> S06["06 Redaction & Bypass AI"]
  S05 --> S06
  S03 --> S07["07 Hub Routing, Audit & Dry-Run"]
  S05 --> S07
  S06 --> S07
  S02 --> S08["08 Hub UI & Dry-Run Workbench"]
  S07 --> S08
  S01 --> S09["09 Collector Core"]
  S05 --> S09
  S02 --> S10["10 Collector UI"]
  S09 --> S10
  S06 --> S11["11 AstrLink Guard WASM"]
  S08 --> S11
  S04 --> S12["12 Docker, Binary & E2E"]
  S08 --> S12
  S10 --> S12
```

### Out of Scope for Current Slices — M6 (Phase 2) Recorded Backlog

> 以下需求已与架构对齐并预留扩展位，**暂不列入当前 12 个执行切片**，待 M1–M5 跑通后再按需单独拆解实施：
>
> 1. **邮箱 OAuth2 授权流**：Gmail / Microsoft 365 (Outlook) OAuth2 回调、Refresh Token 加密托管与自动续期（M4 数据表已预留 `auth_type` / `oauth_config_enc`）。
> 2. **多封重复/同主题消息自动聚合整理（Window / Batch Digest）**：按时间窗口或主题聚合同类事件，由 AI 模块统一去重汇总后推送。
> 3. **自定义 WebSearch 源（`SearchProvider` 插件）**：后台可配置并切换自建 **SearXNG**、**Tavily**、**Brave Search**、**Exa** 或**自定义 HTTP JSON 模板搜索源**，供 AI 按规则按需联网检索。
> 4. **链接核实型 AI 插件（Enricher / Tool Calling）**：例如识别邮件/消息中的 GitHub Issue/PR/Release 等安全链接，主动核实状态与上下文后将核实结论附带在推送消息中。
> 5. **多厂商原生 AI 协议适配**：在 OpenAI 兼容协议之外扩展原生 Anthropic Messages / Google Gemini 适配器。
> 6. **OneBot v11 可选推送 Provider**：作为 Chat Gateway 默认关闭的高级/风险扩展插件（兼容 NapCat / Lagrange / LLOneBot）。
> 7. **勿扰时段（DND）与配置导入导出**：按频道/紧急度配置静默时段与延迟汇总；三模块配置脱敏导出与迁移导入。

---

## Slice 01: Shared Runtime, Security & HTTP Contract Foundation (`@mg/shared`)

- **Status**: `completed`
- **Blocked by**: `None`
- **Milestone**: M1

### What to build

- Define cross-service Zod v4 HTTP contracts in `packages/shared/src/contracts/`:
  - `CanonicalEvent v1` (`schemaVersion`, `eventId`, `idempotencyKey`, `sourceType`, `sourceKey`, `occurredAt`, `receivedAt`, `sender`, `title`, `content`, `tags`, `metadata`)
  - `PushDispatchRequest`, `PushDispatchResponse`, `ChannelAliasSummary`
- Build security & auth primitives in `packages/shared/src/security/`:
  - `AES-256-GCM` secret encryption/decryption (`iv.tag.ciphertext`) with leave-blank-to-preserve helper
  - Universal inbound HMAC verifier (`sha256 | sha1 | sha512`, `hex | base64 | prefix`, `raw-body | raw-body+ts | query | header`, timestamp anti-replay window, constant-time compare)
  - Constant-time Bearer token middleware (`INTERNAL_API_TOKEN`)
  - Password hashing (`scrypt` + random salt) & HMAC-SHA256 `HttpOnly; SameSite=Lax` Cookie session middleware + auth endpoints helper
- Build dual-mode runtime bootstrap & persistence utilities in `packages/shared/src/runtime/`:
  - Dual-mode secrets loader: Docker/production mode strictly fails fast when `ADMIN_PASSWORD`, `SESSION_SECRET`, `ENCRYPT_KEY`, or `INTERNAL_API_TOKEN` is missing; local mode (`--local`) auto-generates and persists cryptographically random secrets in `data/.secrets.json` (never hardcoded defaults) and exposes first-run admin password initialization state
  - `bun:sqlite` initializer enforcing `PRAGMA journal_mode = WAL`, `busy_timeout = 5000`, `synchronous = NORMAL`, `foreign_keys = ON` + Drizzle ORM migration runner compatible with both filesystem and standalone executable embedded migrations
  - Data directory resolver anchored to `--data-dir` / executable sibling `./data`
- Build zero-dependency `getByPath` (supports `a.b.c` and `items[0].text`) and `{{ path }}` template renderer in `packages/shared/src/expr/`.

### Acceptance Criteria

- [x] `CanonicalEvent`, `PushDispatchRequest`, and `ChannelAliasSummary` schemas validate valid fixtures and reject malformed payloads with clear Zod issues.
- [x] `AES-256-GCM` round-trip encryption produces unique IVs per call and rejects tampered ciphertexts/tags.
- [x] HMAC verifier passes valid signatures across `sha256`/`sha1`/`sha512` and rejects wrong signatures or expired timestamps beyond the anti-replay window.
- [x] Cookie session middleware rejects forged/expired cookies with `401` and accepts valid signed sessions; Bearer middleware rejects missing/wrong tokens with `401`.
- [x] Production bootstrap fails fast with a clear list of missing env vars; `--local` mode creates `data/.secrets.json` automatically with random entropy and supports first-run admin password setup.
- [x] SQLite initializer verifies `WAL`, `busy_timeout`, and `foreign_keys` pragmas are active and applies migrations idempotently.
- [x] `bun run quality` passes (`exit 0`).

---

## Slice 02: Shared Responsive UI Design System (`@mg/ui`)

- **Status**: `completed`
- **Blocked by**: `None`
- **Milestone**: M1

### What to build

- Create Workspace package `packages/ui` (`@mg/ui`), register it in `tsconfig.json`, `eslint.config.mjs`, `scripts/ctl.mjs` (version SSOT check & typecheck), and wire into all three app frontends (`mail-collector`, `webhook-hub`, `chat-gateway`).
- Implement Design Tokens & Theme System (`packages/ui/src/tokens.css`, `theme.tsx`):
  - Linear/Vercel high-density OKLCH palette (neutral Zinc/Slate surfaces, Indigo/Blue primary accent, semantic status colors, `1px` crisp borders, `font-mono tabular-nums`)
  - `light` / `dark` / `system` 3-state toggle persisted in `localStorage` (`mg-theme`)
  - Inline anti-FOUC `<script>` in all three `index.html` files
- Implement zero-dependency strongly-typed i18n module (`packages/ui/src/i18n/`):
  - `zh-CN` (default) + `en-US` dictionaries split by namespace (`common`, `collector`, `hub`, `gateway`)
  - Compile-time TypeScript checking for key existence and interpolation parameters; persists to `localStorage` (`mg-locale`) and updates `<html lang>`
- Build encapsulated UI primitives on `@base-ui/react` + `lucide-react` + `tw-animate-css` + lazy `motion` (respecting `prefers-reduced-motion`):
  - Form controls: `Button`, `Input`, `SecretInput`, `Textarea`, `Select`, `Switch`, `Checkbox`, `FormField` (zero raw native `<select>` / bare checkbox / number spinner)
  - Overlays & feedback: `Dialog`, `Drawer` (right drawer on desktop, bottom sheet on mobile), `ConfirmDialog`, `Popover`, `Tooltip`, `Toast`, `Tabs`, `StepWizard`
  - Data display: `ResponsiveTable` (desktop dense table + mobile `<768px` high-density card list), `StatCard`, `Badge`, `CodeBlock` (copy button), `DiffHighlight`, `EmptyState`, `Skeleton`
- Build responsive `AppShell` (`>=1024px` collapsible sidebar, `<768px` sticky compact top bar + slide-out drawer, `>=40px` touch targets, sticky bottom form actions on mobile, optional `ModuleSwitcher`) and shared Login / First-Run Admin Password Setup views.
- Upgrade all 3 skeleton `App.tsx` frontends to render inside `@mg/ui` `AppShell` with live Theme & Locale switches.

### Acceptance Criteria

- [x] `@mg/ui` compiles cleanly, exports all listed primitives, and has zero raw `<select>` or unstyled native checkboxes in business surfaces.
- [x] Theme switching (`light`/`dark`/`system`) updates immediately, persists across reload without FOUC, and respects system preference in `system` mode.
- [x] Switching `zh-CN` ↔ `en-US` updates shell navigation and shared controls immediately; TypeScript fails compilation if a dictionary key is missing in either locale.
- [x] All three web apps build into `out/dist/<service>/` via `bun run build` and render cleanly at both desktop (`1280px`) and mobile (`375px`) viewports without horizontal page overflow.
- [x] Unit tests cover i18n interpolation/fallback and theme resolution; `bun run quality` passes (`exit 0`).

---

## Slice 03: Chat Gateway Core — Accounts, Channels, QQ/TG Push & Retry/DLQ

- **Status**: `completed`
- **Blocked by**: `01`
- **Milestone**: M2

### What to build

- Create `chat-gateway.db` Drizzle schema and SQL migrations (`provider_accounts`, `channel_aliases`, `channel_bindings`, `delivery_jobs`, `quota_counters`, `system_settings`).
- Implement authenticated Admin APIs (`/api/*`) for Provider Accounts (encrypting `appSecret`/`botToken` with AES-256-GCM, blank-on-edit preservation, proxy config), Channel Aliases, Channel Bindings (1-to-many), System Settings, and Deliveries/DLQ management.
- Implement internal service APIs (Bearer `INTERNAL_API_TOKEN`):
  - `GET /internal/v1/channels` returning enabled channel alias summaries
  - `POST /internal/v1/dispatch` validating `PushDispatchRequest`, expanding alias → bound targets, enforcing idempotency via `UNIQUE(dispatch_id, binding_id)`, and returning `202 Accepted`
- Implement push Providers behind a clean `PushProvider` interface:
  - **Tencent Official QQ Bot HTTP Provider**: `getAppAccessToken` with in-memory cache + 60s early refresh; C2C (`/v2/users/{openId}/messages`) and Group (`/v2/groups/{groupOpenId}/messages`); default `msg_type: 2` native Markdown with automatic fallback retry to `msg_type: 0` plain text on format/permission error; per-target daily counter tracking against the `1000/day` limit + configurable warning threshold.
  - **Telegram Bot HTTP Provider**: native `fetch` against Bot HTTP API (with HTTP/HTTPS proxy support), `telegramify-markdown` MarkdownV2 formatting, `3800`-char smart splitting (preferring newlines/spaces), and automatic plain-text fallback on entity parse / length errors.
- Implement persistent SQLite delivery queue worker with exponential backoff (`5s → 30s → 2m → 10m → 30m`, max 5 attempts → `dead_letter`) and single/batch manual redrive APIs.

### Acceptance Criteria

- [x] Duplicate `POST /internal/v1/dispatch` with the same `dispatchId` does not duplicate outbound deliveries.
- [x] Mocked QQ Bot API tests verify `access_token` caching/refresh, `msg_type: 2` Markdown send, automatic fallback to `msg_type: 0` on error, and accurate daily `quota_counters` increments + threshold warning flag.
- [x] Mocked Telegram API tests verify MarkdownV2 conversion, `>3800`-char multi-chunk splitting, and automatic plain-text fallback on `can't parse entities`.
- [x] Simulated transient 5xx/timeout errors retry with backoff, move to `dead_letter` after 5 failures, and succeed when redriven via the manual resend endpoint.
- [x] All admin APIs enforce session auth and never leak plaintext secrets; `bun run quality` passes (`exit 0`).

---

## Slice 04: Chat Gateway Guided Binding Wizard & Responsive Admin UI

- **Status**: `completed`
- **Blocked by**: `02, 03`
- **Milestone**: M2

### What to build

- Implement on-demand temporary binding session engine on Chat Gateway backend:
  - Credential verification endpoints (QQ `getAppAccessToken` check; Telegram `getMe` check)
  - `POST /api/binding-sessions` generating a 120s TTL 6-digit code (`BIND xxxxxx`) and starting a temporary listener (QQ Gateway WebSocket op=10/2/1 heartbeat with `HttpsProxyAgent` support, or Telegram short-lived `getUpdates` polling)
  - Captures `user_openid` / `group_openid` / `chat_id` + sender display name on match, immediately closes temporary socket/poller, and auto-cleans on timeout/cancel
  - Test push endpoint with Chinese human-readable troubleshooting hints for common Tencent QQ Bot & Telegram API error codes
- Build the complete 5-page responsive Chat Gateway Web UI using `@mg/ui`:
  1. **Overview**: provider health, today's delivered/retrying/DLQ counts, QQ Bot per-target daily quota progress bar (`used / 1000`)
  2. **Providers & 4-Step Guided Binding Wizard**: QQ Official Bot & Telegram Bot cards + interactive `StepWizard` (1. Credentials & Verify → 2. 120s Auto-Bind countdown / Expert Manual ID entry → 3. Bind to Channel Alias → 4. Send Test Push with Chinese diagnostics)
  3. **Channels**: alias CRUD & 1-to-many target bindings
  4. **Deliveries & DLQ**: tabbed filter (`All / Retrying / Dead Letter / Delivered`), failure detail drawer, single/batch manual redrive
  5. **Settings**: internal token display/rotate check, outbound HTTP/HTTPS proxy, QQ daily warning threshold, change admin password

### Acceptance Criteria

- [x] Binding session tests confirm matching `BIND xxxxxx` captures the target ID and immediately tears down the temporary WS/poller; expiry at TTL also cleans up with zero leaked sockets/timers.
- [x] Test push translates common QQ Bot & Telegram API errors into actionable Chinese/English diagnostics.
- [x] All 5 pages render cleanly on desktop and mobile (`375px` drawer nav, card views for bindings/deliveries, bottom-sheet detail drawers, 4-step wizard usable on mobile).
- [x] End-to-end API + UI build verification passes under `bun run quality` (`exit 0`).

---

## Slice 05: Webhook Hub Dual-Port Ingress, Sources & Adapter Engine

- **Status**: `completed`
- **Blocked by**: `01`
- **Milestone**: M3

### What to build

- Create `webhook-hub.db` initial Drizzle schema & migrations (`sources`, `system_settings`, `dedup_keys`).
- Implement strict dual-port server wiring in `apps/webhook-hub/src/server/`:
  - **Public Ingress Server (`:3000`)**: mounts ONLY `GET /health` and `ALL /hooks/:sourceKey` — zero admin routes, zero internal routes, zero static UI assets
  - **Internal/Admin Server (`:3001`)**: mounts `POST /internal/v1/events` (Bearer `INTERNAL_API_TOKEN`), `/api/*` (session auth), and SPA static hosting
- Implement inbound guardrails on `/hooks/:sourceKey`:
  - Per-source fixed-window IP rate limiter (`429 Too Many Requests`)
  - Default-required authentication (`bearer | header_token | query_token | hmac` with timestamp anti-replay; `none` allowed only when explicitly flagged as internal trusted source)
  - `pipeline` mode vs `reply` challenge-response mode (custom status/headers/body for platform verification)
  - 5-minute idempotency deduplication window (custom dedup header or SHA-256 fingerprint of `sourceKey + sender + title + content`)
- Implement heterogeneous Adapter engine:
  - Built-in preset for **`android_income_sms_gateway_webhook`** (`{ from, text, sentStamp, receivedStamp, sim }` + optional HMAC-SHA256)
  - Receive Mail Collector `CanonicalEvent` payloads through the authenticated internal endpoint independently of public webhook registrations.
  - Generic configurable JSON / Form / Plain-Text dot-path adapter mapping to `CanonicalEvent v1`
- Implement Sources CRUD Admin APIs with encrypted auth secrets and one-click random secret generator helper.

### Acceptance Criteria

- [x] Requests to `:3000/api/*`, `:3000/internal/*`, or `:3000/` return `404` (physical port isolation verified by tests).
- [x] Valid `android_income_sms_gateway_webhook` JSON + HMAC-SHA256 payload normalizes accurately into `CanonicalEvent v1`.
- [x] Exceeding per-IP rate limit returns `429`; invalid/expired signature returns `401`; `reply` mode returns the configured challenge payload without invoking the pipeline.
- [x] Duplicate inbound requests within the 5-minute window are detected as `deduplicated` and do not re-trigger downstream processing.
- [x] `bun run quality` passes (`exit 0`).

---

## Slice 06: Reversible Redaction Firewall & Modular Bypass AI Pipeline

- **Status**: `completed`
- **Blocked by**: `01, 05`
- **Milestone**: M3

### What to build

- Extend `webhook-hub.db` with `redaction_rules` and `ai_providers` tables + seed built-in redaction rules.
- Implement the **Outbound AI Privacy Firewall** (`apps/webhook-hub/src/server/redaction/`):
  - Pluggable `RedactionDetector` interface (`detect(text) -> DetectedSpan[]`)
  - MVP `RegexDetector` seeded with:
    - ~25–30 curated high-signal **Gitleaks (MIT)** secret patterns (OpenAI, GitHub, AWS, Stripe, Slack, JWT, PEM private key, Bearer tokens, generic key/password assignments)
    - **Chinese personal privacy rules**: contextual 4–8 digit OTP (`验证码`/`code`/`OTP`), **GB 11643-1999 checksum-validated** 18-digit CN ID card, **Luhn-validated** bank card numbers, CN mobile numbers, URL sensitive query parameters (`token`, `secret`, `key`, `code`)
    - User-defined custom regex rules with input-length & pattern-safety guards against ReDoS
  - **Deterministic `PlaceholderVault`** (in-memory per-request only, never persisted): resolves overlapping spans and derives each typed placeholder as `{{TYPE_<hex>}}` via `HMAC-SHA256(ephemeral per-request key, "<type>\0<raw value>")` truncated to 12 hex chars, so identical raw values always share one placeholder within the request while low-entropy secrets (OTP/PIN) stay unenumerable offline; outputs branded `AiSafeEvent` (compile-time privacy boundary) + exact span diffs for Dry-Run, and restores placeholders locally after AI returns (with corrupted-placeholder detection & safe fallback to original content). The ephemeral key and value→placeholder mapping live only for the request lifetime.
- Implement **Modular Bypass AI Pipeline** (`apps/webhook-hub/src/server/ai/`):
  - Zero-dep native `fetch` OpenAI-compatible Chat Completions client (multi-node CRUD, encrypted `apiKey`, `AbortController` hard timeout defaulting to `8000ms`, head/tail 4000-char truncation `3200 + 800`, `response_format: json_object` + Markdown code-fence stripping + Zod tolerant parser)
  - Pluggable `AiModule` interface (`run(aiSafeEvent, ctx) -> AiPatch`) with MVP `triage` module returning `{ shouldNotify, urgency, category, summary, reason, tags }` and preserving `{{...}}` placeholders in `summary`
  - Three-level control: global master switch, per-rule override, and graceful degradation on timeout/5xx/parse error
- Expose Admin APIs for Redaction Rules CRUD + live regex test endpoint, AI Providers CRUD + live connectivity/JSON-output test endpoint, and Global AI Master Switch.

### Acceptance Criteria

- [x] Branded `AiSafeEvent` type prevents passing raw `CanonicalEvent` directly into `AiModule.run`.
- [x] Unit tests verify GB 11643 ID checksum and Luhn bank-card validation reject ordinary order numbers while catching real-format IDs/cards.
- [x] Placeholder tokens are deterministically derived via `HMAC-SHA256` with a per-request key: identical raw values share one token, different types cannot collide, and the key/mapping never persist beyond the request.
- [x] Sending an email/SMS with OTP + API key through Mock AI asserts the outbound HTTP body contains ONLY `{{OTP_...}}` / `{{SECRET_...}}` placeholders and zero raw secrets; after Mock AI replies with placeholders in `summary`, local restoration reconstructs the exact original values.
- [x] If Mock AI corrupts a placeholder, times out (>8s), returns 500, or returns Markdown-wrapped/invalid JSON, the pipeline degrades gracefully within the timeout budget without crashing or dropping messages.
- [x] When Global AI switch is OFF or rule is `skip_fast_path`, redaction and AI calls are skipped completely (`0` external requests) and original text flows straight through.
- [x] `bun run quality` passes (`exit 0`).

---

## Slice 07: Webhook Hub Routing, 5-Stage Audit Logs, Gateway Dispatch & Dry-Run API

- **Status**: `completed`
- **Blocked by**: `03, 05, 06`
- **Milestone**: M3

### What to build

- Extend `webhook-hub.db` with `routing_rules` and `event_audits` tables.
- Implement Priority Routing Engine:
  - Ordered rules with stop-on-match vs continue-matching behavior
  - Condition matcher (sourceKey, sourceType, sender, title, content contains/regex, AI `category`, AI `urgency`, AI `shouldNotify`)
  - Actions: AI policy (`inherit | force_on | skip_fast_path`), AI failure fallback (`forward_original | drop`), target `channelAlias`, push message template rendering (`{{ai.summary}}`, `{{ai.urgency}}`, `{{event.title}}`, `{{event.content}}` with locally restored values)
- Implement Chat Gateway HTTP Client:
  - Syncs `GET /internal/v1/channels` (cached + graceful fallback to manual alias input when Gateway is offline)
  - Dispatches `POST /internal/v1/dispatch` with deterministic `dispatchId` & `X-Request-Id`
- Implement 5-Stage Audit Logging (`event_audits`) & Retention Worker:
  - Records all 5 stages: ingress metadata (redacted headers), normalized event (placeholder-redacted by default — no restoration map stored), redaction hits summary, AI execution details (provider, latency, status, token usage, output/fallback reason), routing & Gateway dispatch receipts
  - Optional per-source `AES-256-GCM` encrypted raw payload (`raw_payload_enc`, 7-day auto-prune) for exact Dry-Run replay; overall audit retention timer (default 30 days, configurable `7 | 30 | 90`), 64KB body cap
- Implement **Pure In-Memory 5-Stage Dry-Run Simulation API** (`POST /api/dry-run`):
  - Accepts `sourceKey` + raw payload/headers (or `auditId` import), supports `aiMode: 'live' | 'mock' | 'skip'`
  - Returns step-by-step trace including char-level redaction spans, exact AI-bound payload, restoration diff, matched routes, and final rendered push preview with **zero DB audit writes and zero Gateway HTTP calls**.

### Acceptance Criteria

- [x] `shouldNotify: false` events are recorded in `event_audits` as suppressed and produce zero calls to Chat Gateway; fast-path OTP rules bypass AI and dispatch immediately.
- [x] Persisted `event_audits` rows contain zero raw OTPs/API keys by default; retention pruner deletes expired audit rows and expired `raw_payload_enc` columns accurately.
- [x] `POST /api/dry-run` returns all 5 stages and char-level redaction/restoration previews while asserting `event_audits` row count is unchanged and Chat Gateway receives zero requests.
- [x] Routing Rules & Audit Logs Admin APIs (paginated filters + detail + Dry-Run import) are covered by seam tests; `bun run quality` passes (`exit 0`).

---

## Slice 08: Webhook Hub Responsive Admin UI & Dry-Run Workbench

- **Status**: `completed`
- **Blocked by**: `02, 07`
- **Milestone**: M3

### What to build

- Build the complete 7-page responsive Webhook Hub Web UI using `@mg/ui`:
  1. **Overview**: dual-port health status, 24h ingress/filtered/degraded/dispatched KPIs, prominent **Global AI Master Switch** (one-tap toggle on both desktop & mobile)
  2. **Sources**: source cards/table, preset picker including **`android_income_sms_gateway_webhook`** copy-ready App setup guide, copyable public webhook URL, auth & HMAC builder, dot-path mapping editor, rate limit & dedup settings
  3. **Redaction**: grouped rule toggles (Gitleaks secrets / CN personal privacy / Custom regex), custom regex CRUD, **inline live regex & placeholder highlight tester**, and reserved **AstrLink Guard (39M)** status card (ready for Slice 11)
  4. **AI Nodes**: multi-provider CRUD with live **"Test Connectivity & JSON Output"** latency/schema diagnostic
  5. **Routing Rules**: priority ordering, condition builder, AI policy & fallback selectors, synced Channel Alias selector (with manual fallback), template editor with variable chips
  6. **Dry-Run Workbench**: desktop split-pane / mobile vertical stepper displaying all 5 pipeline stages with `DiffHighlight` for redaction & local restoration, Live/Mock/Skip AI switch, and sample loader
  7. **Audit Logs & Settings**: filterable log list (mobile card view), 5-stage slide-over/bottom-sheet detail drawer with **"Import to Dry-Run"** button; Settings for Gateway URL connectivity test, audit retention (`7/30/90` days), and password change

### Acceptance Criteria

- [x] Toggling the Global AI Master Switch updates backend state immediately and is reflected in subsequent Dry-Run executions.
- [x] Importing an audit record into Dry-Run pre-populates the source and sample payload and renders all 5 diagnostic stages cleanly.
- [x] All 7 pages build cleanly into `out/dist/webhook-hub/` and operate without overflow or broken dialogs at both `1280px` and `375px` viewports.
- [x] `bun run quality` passes (`exit 0`).

---

## Slice 09: Mail Collector IMAP Poller, UID Cursor & Local Outbox

- **Status**: `completed`
- **Blocked by**: `01, 05`
- **Milestone**: M4

### What to build

- Create `mail-collector.db` Drizzle schema & migrations (`mail_accounts`, `mailbox_cursors`, `push_outbox`, `poll_logs`, `system_settings`).
- Implement pure-JS `imapflow` + `mailparser` multi-mailbox polling engine:
  - Built-in provider presets (QQ Mail, 163, Gmail App Password, iCloud, Outlook, Custom IMAP SSL/TLS); schema preserves `auth_type` and `oauth_config_enc` for Phase 2
  - Persistent `UNIQUE(account_id, folder)` cursor storing `uid_validity` and `last_uid`
  - Safe first-sync policy (`future_only` vs `latest_n`) and safe `UIDVALIDITY` change recovery without duplicate flood or crash
  - Deterministic `idempotencyKey` (`mail:${accountId}:${folder}:${uidValidity}:${uid}`) and configurable body truncation
- Implement connection & folder probe service (verifies credentials, lists available folders + current `UIDNEXT`/`EXISTS`, never mutates saved accounts).
- Implement local `push_outbox` worker pushing `CanonicalEvent v1` to Webhook Hub `POST /internal/v1/events` (Bearer `INTERNAL_API_TOKEN`) with exponential backoff retry when Hub is offline, plus Admin APIs for accounts CRUD, manual poll trigger, cursor reset, and outbox redrive/purge.

### Acceptance Criteria

- [x] Mocked IMAP poller tests confirm repeated polls and simulated process restarts never emit duplicate events for already-fetched UIDs.
- [x] Simulated `UIDVALIDITY` change resets the folder baseline safely without throwing unhandled errors or losing subsequent new emails.
- [x] When Webhook Hub is unreachable, fetched emails persist in `push_outbox` and drain cleanly once Hub recovers (with deterministic `idempotencyKey` preventing duplicates).
- [x] Connection probe endpoint returns folder list and latest UIDs on valid credentials and returns clear structured error messages on auth/TLS failures.
- [x] `bun run quality` passes (`exit 0`).

---

## Slice 10: Mail Collector Responsive Admin UI

- **Status**: `completed`
- **Blocked by**: `02, 09`
- **Milestone**: M4

### What to build

- Build the complete 4-page responsive Mail Collector Web UI using `@mg/ui`:
  1. **Overview**: mailbox online summary, 24h collected count, Outbox backlog badge, one-click **"Poll Now"** trigger
  2. **Mailboxes**: account list (desktop table / mobile cards), provider preset selector auto-filling IMAP Host/Port/TLS, edit modal with leave-blank password preservation, inline **"Test Connection & Probe Folders"** flow with multi-folder checkboxes, first-sync policy selector, and confirmed cursor reset action
  3. **Poll & Outbox Logs**: tabbed view of recent poll runs (duration, fetched count, errors) and local Outbox queue with single/batch **"Retry Push Now"** and clear actions
  4. **Settings**: use the trusted Hub connection when available, retain manual Hub URL and Bearer credentials for independent deployments, test connectivity and change the admin password.

### Acceptance Criteria

- [x] Selecting QQ/163/Gmail presets auto-fills IMAP connection defaults; editing an account with blank password preserves the stored encrypted secret.
- [x] "Test Connection & Probe Folders" populates selectable folders inside the dialog before saving.
- [x] All 4 pages build cleanly into `out/dist/mail-collector/` and operate cleanly at both `1280px` and `375px` viewports.
- [x] `bun run quality` passes (`exit 0`).

---

## Slice 11: AstrLink Guard (39M WASM) Optional Local Privacy Detector

- **Status**: `completed`
- **Blocked by**: `06, 08`
- **Milestone**: M5

### What to build

- Implement `AstrLinkGuardDetector` plugin in `apps/webhook-hub/src/server/redaction/astrlink-guard/` conforming to the `RedactionDetector` interface:
  - Pure-TS XLM-R SentencePiece Unigram tokenizer parsing `tokenizer.json` (512-token sliding window with 128-token overlap, character offset mapping back to original UTF-16 string spans)
  - ONNX inference via `onnxruntime-web` WASM CPU backend loading `model_int8.onnx` + external `model_int8.onnx_data` via `Uint8Array` memory buffers (compatible with both Docker and `bun build --compile` single binaries, avoiding `transformers.js` binary path issues)
  - Maps the 10 Chinese/English PII entity classes (names, addresses, account IDs, keys, phones, emails, dates, bank cards, IPs, URLs) into `PlaceholderVault` typed placeholders with configurable confidence threshold
- Implement model lifecycle manager:
  - Weights are **never** bundled into Docker images or executables
  - Download pinned Hugging Face files with byte progress or verify manually placed files in the displayed server directory `data/models/astrlink-guard/<rev>/`. Validate sizes and SHA-256 before activation.
  - Require installation before enabling. Load immediately on enable, then wake on demand after idle unload (default 5 minutes). Support keeping the model resident.
  - Graceful fallback to `RegexDetector` if model is not downloaded, verification fails, or inference errors
- Provide live status, automatic and manual installation, retry, local recognition testing and confirmed deletion on desktop and mobile. Group threshold, idle minutes and residency under advanced settings.

### Implementation steps

1. Define the Hub settings and status contract in `src/guard.ts`. Persist the opt-in flag, confidence threshold (80%) and idle policy (5 minutes by default) in `system_settings`. Restrict model management and local testing to the authenticated admin port.
2. Pin [the int8 manifest](https://huggingface.co/QuantumNous/astrlink-guard/blob/7216b6a3b897ef903d4b1ba367ae6fb95b0fa5e4/int8/CHECKSUMS.json). Stream the tokenizer, graph and external data into staging, report cumulative bytes, check each length and SHA-256 digest, then publish the complete revision. Exercise corruption, concurrent operations and deletion.
3. Parse the tokenizer vocabulary, preserve original UTF-16 ranges through normalization and split sequences into 512-token windows with 128-token overlap. Test Chinese, supplementary characters and entities spanning window boundaries.
4. Load graph and external data from memory with the WASM CPU backend. Decode the pinned labels, apply confidence filtering and merge overlapping predictions. Validate all ten entity types and check runtime asset resolution in compiled Bun.
5. Share initialization between enable, local testing and eligible AI requests. Protect active inference from idle release. Release on disable, deletion or configured idle timeout. Preserve regex protection on errors and offer an explicit retry.
6. Merge detections into the existing reversible vault. Exercise the AI input, restored push payload and dry-run reports with contextual names and addresses, including model failure cases.
7. Connect the responsive Redaction card to live status and settings. Cover download progress, retry, confirmed deletion and fallback in both locales. Verify the integrated Hub, run the repository quality gate and synchronize the source index.

### Acceptance Criteria

- [x] Disabled or missing models use no model RAM and add no model work to requests. Weights occupy no disk before download or after deletion. Disabling releases the session and retains installed files until explicit deletion.
- [x] Model manager verifies SHA-256 hashes on download (rejecting corrupted/mismatched files) and automatically releases the ONNX session after the configured idle window.
- [x] With mock/real model spans enabled, contextual Chinese names & home addresses missed by regex are replaced with reversible placeholders before AI and accurately restored before push.
- [x] Inference/load failures degrade seamlessly to regex-only redaction and surface status in the Redaction UI without blocking message delivery.
- [x] `bun run quality` passes (`exit 0`).

---

## Slice 12: Dual-Track Delivery — Unified Docker, Single Binary & Full-Pipeline E2E

- **Status**: `completed`
- **Blocked by**: `04, 08, 10, 11`
- **Milestone**: M5

### What to build

- **Docker Track** (unified single-process backend + standalone console):
  - Minimize the runtime image by shipping only `apps/server` runtime dependencies and the built `out/dist/console/` bundle. Optional AstrLink Guard models remain downloaded on demand under `/app/data`.
  - Author a root multi-stage `Dockerfile` (`oven/bun:1` builder → `oven/bun:1-slim` runtime, non-root user, `bun -e "fetch(...)"` healthcheck against `/api/health`, static console assets copied from `out/dist/console/` and SQLite baseline migration `apps/server/src/db/migrations/0000_init.sql`).
  - Author a root `docker-compose.yml` for the unified `message-gateway` service with strict host bindings (`0.0.0.0:3000` only for public Webhook ingress `/health` + `/hooks/:sourceKey`; `127.0.0.1:3001` for the authenticated console & `/api/*`), and a single persistent `/app/data` volume holding `message-gateway.db`, `.secrets.json` (in `--local` mode), and optional Guard models.
- **Single-Binary Track**:
  - Extend `apps/server/src/index.ts` (already serving as the unified launcher) with `--data-dir` and `--local` ergonomics as needed so the compiled executable runs cleanly from any isolated directory with executable-sibling `./data/message-gateway.db` and `./data/.secrets.json`.
  - Add `scripts/build-binary.ts` using `bun build --compile` embedding `out/dist/console/` and `apps/server/src/db/migrations/0000_init.sql` into `out/bin/message-gateway-<target>` (`bun-windows-x64`, `bun-darwin-arm64`, `bun-darwin-x64`, `bun-linux-x64`, `bun-linux-arm64`).
  - Wire `.github/workflows/release.yml` artifact packaging for cross-platform binaries (keeping root `package.json` `"version"` SSOT in sync with `RELEASE_TAG`).
- **Full-Pipeline E2E Integration Suite**:
  - Automated single-process E2E test spinning up `apps/server` (with mocked IMAP + mocked OpenAI/System One + mocked QQ/TG endpoints) verifying: Mail/Webhook ingress → cross-account body dedup → reversible placeholder redaction → optional fast-path / Mock AI triage → local placeholder restoration → channel routing → delivery retry/DLQ → 5-stage audit verification → backup export & cross-key restore (including incompatible NIC policy auto-skip).

### Acceptance Criteria

- [x] `scripts/build-binary.ts` builds a standalone executable for the host platform into `out/bin/`; running it from an isolated temp directory with `--local` (and double-click auto-local default on Windows) starts `:3000` (public ingress) and `:3001` (unified console), serves the console UI, initializes `message-gateway.db`, and passes `/health` & `/api/health` probes without referencing source tree files.
- [x] Automated full-pipeline E2E integration test passes end-to-end across in-process Mail → Hub → Chat delivery and backup/restore, proving raw OTPs/secrets never reach the mock AI endpoint while arriving intact at the mock QQ/TG receiver. _(Waived by owner after live end-to-end verification across Docker and Windows.)_
- [x] Root `Dockerfile` and `docker-compose.yml` pass static path/port/isolation checks and live WSL Docker build/run verification.
- [x] Record image size, cold start time, idle memory and CPU on a Docker-enabled host. Record executable size and runtime measurements for each tested desktop platform. Verify startup, upgrade, data retention, backup/restore, restart and AI readiness across both delivery tracks. _(Verified locally: WSL Docker bundle image `218 MB` on `oven/bun:1.4.2-debian`, `271 ms` cold start, `50.35 MiB` idle RAM, `0.26%` CPU; Windows x64 GUI tray `.exe` `114.49 MiB`, `300 ms`–`383 ms` ready, `77.04 MiB` WS; cross-compiled Linux x64 binary `108.88 MiB` smoke-tested in WSL. `.github/workflows/ci.yml` and `.github/workflows/release.yml` wired for Docker verification, 5-target binary builds, SHA-256 checksums, and GHCR publish.)_
- [x] `bun run quality` passes (`exit 0`) and all build/binary outputs stay strictly within `out/`.
