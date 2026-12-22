# UI Design System & Frontend Foundation Contract (`@mg/ui`)

本文档定义 Message Gateway 统一管理控制台（Webhook Hub `:3001`，内含邮件采集、中枢处理与消息推送视图）共享的前端底座规范，落地于 `packages/ui`（`@mg/ui`）。

## 1. 包定位与依赖选型

- **共享包**：`packages/ui`（`@mg/ui`），供统一管理后台消费，禁止包含业务接口调用或服务特有状态。
- **核心依赖**：
  - 无头交互原语：`@base-ui/react`（React 19 原生，统一封装 Select / Switch / Checkbox / Dialog / Drawer / Popover / Tabs / Tooltip / Toast，**禁止在业务页面直接使用浏览器原生 `<select>`、裸 `<input type="checkbox">` 或数字微调框**）
  - 图标：`lucide-react`
  - CSS 过渡与入退场：`tailwindcss` v4 + `tw-animate-css`
  - 按需布局动效：`motion`（通过 `LazyMotion` 按需加载）

---

## 2. 视觉语言与明暗主题（Design Tokens）

- **风格定位**：**高密度精密工程控制台（Linear / Vercel Dashboard 风格）**
  - 纯净中性石墨灰阶（OKLCH 零蓝雾基底）+ 单色高对比主操作墨水（浅色深碳 / 深色纯白）+ 极克制钢青蓝微点缀（仅用于激活图标、徽章与焦点态）+ 明确语义状态色（Success / Warning / Danger / Info）。
  - 以 `1px` 细边框与表面层级差（`bg-canvas` / `bg-surface` / `bg-elevated`）建立秩序，避免重阴影与大面积装饰性留白。
  - 端口、UID、Token、延迟耗时、JSON、正则与 Diff 统一使用 `font-mono tabular-nums`。
  - 界面文案保持精简，以布局和控件结构自解释，避免堆叠冗余副标题和说明段落。
- **黑白（明暗）主题系统**：
  - 所有颜色定义为 CSS 变量并接入 Tailwind v4 `@theme`（`packages/ui/src/tokens.css`），通过 `<html class="dark">` 切换；**严禁在任何组件或页面代码中硬编码色值（`#hex` / `rgb` / `oklch`）或原生色板类（如 `bg-black` / `bg-blue-500`）**，所有视觉色彩必须通过语义令牌消费（由单测门禁强制校验）。
  - 支持 **`light` / `dark` / `system`** 三态切换，持久化至 `localStorage`（键 `mg-theme`）。
  - `apps/console/index.html` 在 `<head>` 注入极简同步防闪烁（FOUC）脚本，在 React 挂载前即应用正确主题类。

---

## 3. 响应式布局与移动端适配（Day-1 硬约束）

管理控制台（`apps/console`）必须同时满足**桌面端高密度高效操作**与**移动端浏览器随时随地查看、启停开关、重发死信、调试配置**的可用性：

| 断点        | 视口宽度                  | 导航与壳布局 (`AppShell`)                                           | 数据列表与表格                                                                     | 弹层与表单                                                                                                             |
| :---------- | :------------------------ | :------------------------------------------------------------------ | :--------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------- |
| **Mobile**  | `< 768px` (`default`)     | 顶部紧凑粘性栏（汉堡菜单 + 页面标题 + 主题/语言）+ 左侧滑出导航抽屉 | 自动降级为高密度**卡片列表视图**（隐藏次要列，关键状态徽章、摘要与主操作按钮外露） | 表单单列全宽；Dialog/Detail Drawer 自动全屏或底部抽屉（Bottom Sheet）；触控目标最小 `40px`；Dry-Run 切换为上下分步视图 |
| **Tablet**  | `768px – 1023px` (`md`)   | 折叠图标侧栏或可呼出抽屉 + 顶栏                                     | 精简列桌面表格（横向可安全滚动 `overflow-x-auto`）                                 | 居中弹窗 / 右侧抽屉，两列紧凑表单                                                                                      |
| **Desktop** | `>= 1024px` (`lg` / `xl`) | 固定左侧窄导航栏（`220px`，支持折叠）+ 顶部状态条                   | 完整高密度数据表格 + 右侧滑出详情抽屉                                              | 宽幅居中弹窗 / 左右分栏（如 Dry-Run 左右实时诊断、4 步向导）                                                           |

### 移动端专项边界规则

- 禁止整页横向溢出（`overflow-x-hidden` 作用域受控，仅代码块/表格容器局部横向滚动）。
- 表单操作栏（保存/取消/测试连接）在窄屏下采用底部粘性操作条（`sticky bottom-0`）并兼容 `env(safe-area-inset-bottom)`。
- 关键开关（如 Webhook Hub 全局 AI 总开关、邮箱/规则启用开关、死信重发按钮）在移动端一键可达，无需多层嵌套菜单。

### 页面级 URL 路由

控制台的页面切换统一由 `@mg/ui` 的 `useSectionRoute`（History API）驱动：URL 路径即当前页面（`/sources`、`/destinations`、`/routing`、`/audits`、`/ai`、`/settings`、`/redaction`、`/dryRun` 等），刷新、深链、前进/后退都保持同一视图。侧栏导航渲染为真实链接以支持新标签页与中键打开；后端对未知的非资源路径回退 `index.html`，根路径与非法深链自动规范化为默认页。

---

## 4. 动效与过渡规范

采用 **分层混合策略**，所有动画默认克制、快速（`120ms – 220ms`）并全局遵守 `@media (prefers-reduced-motion: reduce)`：

1. **CSS / `tw-animate-css`（覆盖 ~90% 交互）**：
   - 按钮悬停/按压态、Switch 滑动、Badge 状态变化、Dialog / Drawer / Popover / Toast 的淡入缩放与侧滑入退场、骨架屏微光。
2. **`motion`（`LazyMotion` + `domMax`，覆盖 ~10% 布局过渡）**：
   - 导航 / Tab 选中态滑动指示器（`layoutId`）与列表平滑位移动画（`layout`）；`layout` / `layoutId` 需要 `domMax` 特性集，不能降级为 `domAnimation`。
3. **内容切换与高度**
   - 页面、标签内容和绑定向导步骤淡入并轻微上移，导航保持原位。试运行各阶段默认展开，可独立收起。
   - `AutoHeight` 跟随普通文档流内容的高度变化。固定高度的滚动区保留原有尺寸。快速切换从当前可见高度继续，减少动态效果时直接显示最终布局。

---

## 5. 多语言系统（i18n）

- **首批语言**：简体中文（`zh-CN`，默认）与英文（`en-US`）。
- **实现架构**：`packages/ui` 内置零依赖强类型 i18n 模块：
  - 按领域拆分 4 个词典命名空间：`common`（通用控件/状态/主题/语言）、`collector`、`hub`（按子功能拆分为 `hub-sources.ts`、`hub-redaction.ts`、`hub-ai.ts`、`hub-routing.ts`、`hub-ops.ts`、`hub-notifications.ts`，由 `hub.ts` 汇总）、`gateway`；
  - 通过 TypeScript 类型推导约束 `t(key, params)` 的 key 存在性与插值变量类型，任何漏翻或拼写错误在 `bun run quality` 的 `typecheck` 阶段直接报错；
  - 语言偏好持久化在 `localStorage`（键 `mg-locale`）并实时同步 `<html lang>`。

---

## 6. `@mg/ui` 共享组件清单

- **布局与导航**：`AppShell`（响应式侧栏 + 移动端抽屉 + 顶栏）、`PageHeader`、`ThemeToggle`、`LocaleToggle`、`FirstRunSetupView`、`LoginView`、`SessionLoader`
- **数据展示**：`ResponsiveTable`（桌面表格 + 移动端卡片双视图）、`ScrollArea`、`Badge`、`CodeBlock`（等宽 + 一键复制 + 换行）、`DiffHighlight`（字符级脱敏/还原高亮）、`EmptyState`、`Skeleton`
- **表单与操作**：`Button`、`Input`、`SecretInput`（显隐切换 + 编辑留空占位）、`Textarea`、`Select`、`Switch`、`Checkbox`、`RadioGroup`、`Tabs`、`FormField`、`StickyFormActions`
- **反馈与浮层**：`Dialog`、`Drawer`、`DrawerPresence`、`ConfirmDialog`、`Popover`、`Tooltip`、`Toast`、`drawer-drafts` 草稿保护
- **动效原语**：`AnimatedNotice`、`SlidingHighlight`、`AutoHeight`、`ListItem`、`ListPresence`
