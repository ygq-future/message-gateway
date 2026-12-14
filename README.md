# Message Gateway

轻量、模块化、支持三容器独立部署与单文件二进制运行的个人信息聚合与智能转发平台（Bun Workspace Monorepo）。

## 架构概览

平台拆分为三个独立模块与一个共享契约包，详见 [`docs/architecture.md`](docs/architecture.md) 与完整计划书 [`docs/plan.md`](docs/plan.md)：

- **`apps/mail-collector`** (`:3100`) — 邮箱采集层（IMAP 轮询、UID 游标、本地 Outbox）
- **`apps/webhook-hub`** (公网 `:3000` / 管理与内部 `:3001`) — 双端口物理隔离的统一接收、本地脱敏、可降级旁路 AI 与路由中枢
- **`apps/chat-gateway`** (`:3200`) — 多平台推送网关（腾讯官方 QQ Bot HTTP API + Telegram Bot HTTP API + 引导式绑定 + 重试/死信队列）
- **`apps/launcher`** — 单文件二进制启动器（支持 `--mode=all|collector|hub|gateway`）
- **`packages/shared`** (`@mg/shared`) — 共享 Zod 契约、版本 SSOT 与静态托管基础设施

## 快速开始

### 前置依赖

- [Bun](https://bun.sh/) `>= 1.4.4`

### 安装依赖与激活本地 Git Hooks

```bash
bun install --frozen-lockfile
bun run hooks:install
```

### 根级常用命令

所有构建、运行、日志与守护进程状态统一归拢于根目录 `out/`：

```bash
# 运行统一质量门禁（拓扑与版本一致性 + Prettier + tsc + ESLint/LSP 语义检查 + 测试 + Vite 构建）
bun run quality

# 开发模式（HMR）：端口与 bun run start 完全一致——mail-collector :3100 / webhook-hub :3001 / chat-gateway :3200
# 热更新、管理页面和对应 API 共用管理端口，Webhook 接入独占 3000；支持 --only mail-collector|webhook-hub|chat-gateway
# 三个后台共享本机初始化配置，启动时自动建立模块连接
bun run dev

# 前台启动（托管已构建的 out/dist 静态产物，无 HMR）
bun run start

# 后台守护进程管理（状态写入 out/run/*.json，日志写入 out/logs/*.log）
bun run start -- --daemon
bun run status
bun run stop
bun run restart -- --daemon

# 仅构建三个前端管理后台至 out/dist/<service>/
bun run build

# 运行单元测试
bun run test

# 自动格式化
bun run format
```

### 本机使用与跨服务器连接

`bun run dev` 同时启动三个模块。首次设置管理员密码后，可以从模块菜单切换后台。使用 `--only` 单独启动时，可在模块连接管理中配对其他服务。远程配对需要双方提供可互访的 HTTPS 地址，并允许浏览器访问各自的管理页面。配对后，任一方的管理员都可以登录另一方，请只与自己信任的实例配对。全局退出会使各在线模块的管理员会话失效，离线模块需恢复连接后单独退出。

使用相同的数据目录和浏览器主机名重启开发服务时，仍在有效期内的登录会话可以继续使用。`localhost` 与 `127.0.0.1` 各自保存 Cookie。启动过程中暂时无法连接时，页面会自动重试。

当反向代理终止 TLS 时，在每个独立服务的环境中将 `MG_FEDERATION_URL` 设为其他服务能访问的本服务 HTTPS 地址，`MG_FEDERATION_ADMIN_URL` 设为浏览器访问本后台的 HTTPS 地址。两者相同时只需设置前者。使用各自的域名根路径，确保内部接口和管理接口只对受信网络可达。每对需要直接互访的远程模块首次连接时，在一方创建邀请码，在另一方输入。解除配对后，该连接签发的登录会话失效。

例如，Webhook Hub 分别与 Mail Collector 和 Chat Gateway 配对后，三个后台都能从模块菜单切换到另外两个。Mail Collector 与 Chat Gateway 之间的跳转由 Hub 协助完成，需要 Hub 在线。它们各自保留原有的配对关系。解除任一段配对后，该路径无法再发起登录。

直接跳转和经共同模块跳转都沿用最初登录的到期时间。解除共同模块与目标端的配对后，目标端会拒绝该会话。仅解除来源端与共同模块的配对时，已签发的目标端会话可持续到期。需要各端同时退出时，先使用全局退出。

在任意两个后台之间使用新邀请码即可替换原配对。加入第三个后台时，已连接的后台会自动同步模块列表和最新地址。已移除的本机默认模块仍可通过共同模块访问。模块连接页可以移除离线连接，点击「恢复本机默认模块」可以重新启用本机自动发现。

在 Mail Collector 添加邮箱后，直接在 Webhook Hub 选择邮箱来源和 Chat Gateway 推送频道。内部邮件无需创建公网接入源。手机短信等外部来源使用 Webhook 地址。本机默认只允许本机访问，在 Hub 网络设置中选择局域网网卡后再复制接入地址。请保留来源认证，并仅向需要的局域网设备放行接入端口，管理端口保持私有。

添加 Gmail 时填写完整邮箱地址和应用专用密码即可。账号名称默认使用邮箱地址，登录用户名默认与邮箱地址相同。需要自定义备注、登录名或服务器参数时，展开高级设置。

多个邮箱互相转发时，可以在 Webhook Hub 的「系统设置」中开启邮件正文去重。默认关闭，开启后默认对所有邮箱使用 30 分钟的固定窗口。只有第一封进入 AI 和路由，后续副本不会延长窗口。如果邮箱需要分别推送到不同频道，请选按账号去重，或把需要合并的邮箱放入同一组。分组模式下，未分组的邮箱不参与正文去重。

精确模式比较解码后的完整正文，标准化模式还会统一换行和空白。可选忽略常见中英文转发头。两种模式都在正文截断前计算指纹，忽略主题、收发件人和附件。纯附件邮件、空正文及没有指纹的旧事件正常通过。开启重复日志后，可在审计详情中查看首次事件 ID 和命中规则。清空去重记录只清除正文指纹，保留日志和当日计数。

三个后台的「系统设置」各自保存 HTTP/HTTPS 出网代理，留空表示直连。请填写运行对应服务的主机能访问的代理地址，例如 `http://127.0.0.1:7890`。模块间通信仍然直连。

- Mail Collector 用于 IMAP 连接。新增和已有邮箱默认跟随全局设置。在邮箱的「高级设置」中可以选择「始终直连」或「账号专用代理」。连接测试、文件夹探测和后台轮询使用同一选择。Gmail 需要代理支持 HTTP CONNECT 到 `imap.gmail.com:993`。
- Webhook Hub 用于外部 AI 请求、节点测试和 Guard 模型下载。本机和私网地址直连。
- Chat Gateway 用于机器人绑定和推送，账号指定的代理优先。

选择一张网卡时，Webhook 接入端口绑定到该网卡的 IPv4 地址。选择所有网卡（`0.0.0.0`）时，所有可达的 IPv4 接口都可以接收请求，包括对公网开放的接口。其他设备应使用服务器的实际 IP 地址。Hub 不按来源子网过滤，请按需设置防火墙并保留来源认证。

验证局域网连通性时，在同一局域网的设备上打开 `http://<所选网卡的 IPv4 地址>:3000/health`。该端口只提供健康检查与 `/hooks/<来源 Key>`，管理页面仍使用本机的 `3001`。若健康检查可达而投递失败，请核对来源是否启用、请求方法和来源认证。

编辑表单时点击遮罩会保留当前内容。选择保留草稿后可在当前页面会话中重新打开继续编辑，刷新页面、跨站离开或退出登录会清除内存草稿。

### 启用本地隐私识别

在 Webhook Hub 管理端的隐私脱敏页找到 **AstrLink Guard**，选择一种安装方式。安装完成后才能打开检测开关。

- **自动下载**。服务端从 [Hugging Face](https://huggingface.co/QuantumNous/astrlink-guard) 获取约 39 MB 的固定版本文件。
- **手动安装**。按卡片中的链接下载 `tokenizer.json`、`model_int8.onnx`、`model_int8.onnx_data`，保留文件名，将三者放到卡片显示的服务器目录中，点击「检测并安装」。远程管理时，目录位于运行 Webhook Hub 的主机上。

两种方式都会校验文件长度和 SHA-256。启用后立即加载模型，显示「运行中」即可使用「测试识别」检查脱敏结果。测试文本由 Webhook Hub 本地处理，无需配置 AI 服务。

高级设置中的置信度阈值默认为 80%，调低可能增加误报。默认空闲 5 分钟后释放会话并显示「待命」，下次需要检测时自动加载。选择常驻内存可避免空闲卸载。关闭检测会保留文件，删除模型会同时关闭检测。

在高级设置的「忽略的 Guard 实体标签」中点击快捷标签，或输入 `url`、`ip_address`、`private_date` 等标签后按回车，再保存设置。忽略列表默认为空。被忽略的内容可能以原文发送给 AI，独立的正则脱敏规则仍然生效。

模型缺失、校验失败或推理异常时，消息仍按现有正则规则脱敏并继续处理。此时姓名、住址等依赖上下文的信息可能传给 AI 服务。如需暂停外发，请关闭全局 AI 开关。

自行编译单文件程序时，用两个 `--asset` 参数分别嵌入 `onnxruntime-web/dist/` 下的 `ort-wasm-simd-threaded.wasm` 和 `ort-wasm-simd-threaded.mjs`，或将 `MG_ORT_WASM_DIR` 指向包含这两个文件的目录。模型权重单独保存在数据目录的 `models/astrlink-guard/<revision>/` 下。

## 文档导航

- [`docs/plan.md`](docs/plan.md) — 产品蓝图、接口契约、SQLite 表设计与分阶段里程碑
- [`docs/architecture.md`](docs/architecture.md) — 模块边界、Core File Map 与硬约束
- [`docs/quality.md`](docs/quality.md) — 统一质量门禁能力矩阵、版本选型依据与验证记录
- [`AGENTS.md`](AGENTS.md) — 面向 AI Coding Agent 的工程契约
