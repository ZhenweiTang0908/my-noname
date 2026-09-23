# 朋友联机平台与跨端发布 Implementation Plan

## Requirement Coverage

| Requirement | Task | Verification |
|---|---|---|
| R1-R5 | Task 2 | Compose 配置检查、容器健康检查、HTTPS/WSS 冒烟测试、重启持久性和日志脱敏测试 |
| R6-R9 | Task 1、Task 3、Task 7 | 协议兼容单测、构建指纹测试、四端握手矩阵和混合房间测试 |
| R10 | Task 3 | 邀请 URL 解析/生成测试、浏览器确认流程测试、链接无秘密断言 |
| R11-R12 | Task 4 | 密码摘要、错误次数、限流、无密码及错误密码加入测试 |
| R13-R15 | Task 4 | 准备状态机、配置失效准备、服务端开局约束和幂等测试 |
| R16-R21 | Task 5 | 令牌签发/轮换/撤销、60 秒宽限、三类断线场景和恢复同步集成测试 |
| R22-R26 | Task 6 | 发布元数据生成校验、网页刷新提示、三平台更新成功/取消/损坏/数据保留测试 |
| R27-R28 | Task 1、Task 4 | 消息模式校验、权限矩阵、大小/连接/房间/频率限额测试 |
| AC1-AC7 | Task 7 | 逐条规格验收与真实构建产物冒烟测试 |

## Task 1: 建立有版本、可校验、可观测的联机协议与服务基础

### Task Goal

在不改变现有游戏规则执行位置的前提下，为后续房间功能建立共享消息类型、协议兼容握手、结构化错误、输入限额、健康状态和自动化测试基础。

### Relevant Spec Requirements

R5、R8、R9、R27、R28。

### Expected Files / Components

- `packages/server/src/types.ts`
- `packages/server/src/server/createServer.ts` 及拆分出的协议、验证、限流、日志模块
- `packages/server/src/cli.ts`
- `packages/server/package.json`
- `apps/core` 中 WebSocket 握手与错误处理代码
- 共享协议包或现有 workspace 中适合被浏览器和服务端共同导入的位置
- 服务端协议与生命周期测试

### Dependencies

无。此任务是 Task 2-5 的共享基础。

### Implementation Scope

- 定义当前协议版本、支持区间、客户端平台、内容版本和构建摘要的握手模型。
- 将新增协议从位置参数数组收敛为带 `type`、请求标识和结构化负载的消息；旧消息仅保留规格要求的一个发布周期兼容入口。
- 将旧协议隔离为显式 legacy 握手：它只能收到升级提示或进入 legacy 房间，不得加入带密码、准备状态或恢复身份的新式房间。
- 在信任边界验证消息类型、字段、长度、枚举和值域，未知消息返回安全错误。
- 实现默认消息大小、单 IP 连接数、房间数量、房间人数和消息频率限制，并允许环境变量覆盖。
- 提供存活与就绪健康接口，并以内部协议回环或等价机制证明 WebSocket 不仅监听端口而且能完成协议消息往返。
- 输出结构化、脱敏日志和房间/连接关联标识。
- 为服务器核心引入可重复的测试入口，不依赖公网或 GUI。

### Verification

- 覆盖协议区间相交/不相交、无效负载、未知消息、超大消息和各项限额。
- 验证日志不包含密码、原始恢复凭证、手牌和完整游戏负载。
- 验证旧客户端获得结构化升级提示，新客户端可正常完成握手。
- 服务端构建、类型检查、lint 和新增测试通过。

## Task 2: 提供单命令 HTTPS/WSS 生产部署

### Task Goal

让运营者只填写环境配置并执行一次 Docker Compose 命令，即可启动网页、联机服务和自动 TLS 入口。

### Relevant Spec Requirements

R1-R5。

### Expected Files / Components

- 根目录 `Dockerfile` 或按组件拆分的生产镜像定义
- `compose.yaml`
- `Caddyfile` 及入口脚本/模板
- `.env.example`
- `.dockerignore`
- 部署说明和健康检查脚本
- 现有 `packages/server/Dockerfile` 的修正或替代

### Dependencies

Task 1 的健康与环境配置接口。

### Implementation Scope

- 使用多阶段构建产出网页静态资源和最小联机服务镜像。
- 通过 Caddy 在同一域名提供 HTTPS 网页与固定路径 WSS 反向代理，并将 HTTP 重定向到 HTTPS。
- 持久化 Caddy 证书数据和运营配置；房间状态保持内存态并明确重启语义。
- 以 `DOMAIN`、`ACME_EMAIL`、公开站点 URL、发布源和限额环境变量驱动配置。
- 为各容器添加健康检查、非 root 运行、最小暴露端口和合理重启策略。
- 写明 DNS、80/443、防火墙、备份与本地无证书开发方式，但不执行真实云部署。

### Verification

- `docker compose config` 对示例配置有效。
- 在本机临时域名/本地证书环境完成网页、WebSocket 升级、健康检查和容器重启冒烟测试。
- 验证公网 compose 不暴露内部联机端口，且不会回退到明文 WebSocket。
- 验证 Caddy 数据卷在重启后保留。

## Task 3: 统一网页与桌面端服务器发现及邀请加入体验

### Task Goal

让部署网页自动连接自身 WSS，让官方桌面构建预置同一入口，并以无秘密 HTTPS 邀请链接完成跨端加入确认。

### Relevant Spec Requirements

R3、R6-R10。

### Expected Files / Components

- `apps/core` 的构建时运行配置、联机入口和邀请链接逻辑
- `apps/core/noname/game/index.js`
- `apps/core/noname/ui/create/index.js`
- `apps/core/noname/library/index.js`
- `apps/core/mode/connect.js`
- `apps/electron` 的构建配置与主进程 URL/协议处理
- 运行配置模板与解析测试

### Dependencies

Task 1 的协议元数据；Task 2 的公开 URL 约定。

### Implementation Scope

- 生成并加载公开运行配置，网页默认使用同源 WSS 路径，桌面安装包使用构建时公开站点值。
- 保留手动服务器输入，规范化 `ws://`、`wss://`、域名和路径处理。
- 将现有文本邀请升级为 HTTPS URL，限定字段并确保不含密码和恢复凭证。
- 网页读取查询参数后展示加入确认；桌面端支持粘贴邀请 URL。保留旧文本邀请一个发布周期。
- 在加入界面显示目标站点、房间、协议和密码需求，不因链接预览自动连接或占座。

### Verification

- 对 URL 生成、解析、非法来源、编码、旧文本兼容和秘密排除做单元测试。
- 浏览器从邀请 URL 到确认加入完成自动化冒烟测试。
- Electron 开发构建验证默认服务器与手动覆盖行为。

## Task 4: 实现服务器权威的密码房、座位、准备和开局状态机

### Task Goal

让服务器安全地管理等待房间的密码、占座和准备状态，并只允许满足条件的房主开始一次游戏。

### Relevant Spec Requirements

R11-R15、R27、R28。

### Expected Files / Components

- 服务端房间/座位模型及处理器
- 密码摘要与加入限流模块
- 客户端建房、输密码、准备、房间成员和开局 UI
- 房主客户端与服务端的座位确认/开始握手
- 房间状态机测试及客户端消息处理测试

### Dependencies

Task 1 的协议、验证和限额；Task 3 的邀请加入流程。

### Implementation Scope

- 为房间引入 `waiting/playing/finished/closed` 状态以及服务端权威座位、连接、准备维度。
- 使用 Node 加密能力生成带随机盐的抗暴力破解密码摘要；不向大厅、房主或日志传递原始密码。密码验证使用全局和每 IP 并发上限、有限队列与超时，资源耗尽时快速拒绝且不阻塞已有房间。
- 实现空密码语义、64 字符上限、五次失败断开和单 IP 加入限流。
- 分离“通过密码验证”“获得座位”“成为观战者”，确保重复加入幂等。
- 实现本人准备/取消、房主默认准备、掉线取消准备、关键配置变化全员取消准备。
- 服务端生成权威座位身份；房主只能将其一对一关联到本房间游戏 player ID，不能重绑恢复身份或跨房间映射。
- 服务端验证房主权限、人数和所有参与者准备后，通过带操作 ID 的 prepare/commit/abort 交接开局；内部 `start-pending` 超时后回到 `waiting`，只有房主初始化成功确认后才原子进入 `playing`。拒绝陈旧、重复和非房主请求。
- 房主在对局自然结束时以幂等操作通知服务端进入 `finished`，服务端撤销恢复身份并广播结果；异常房主关闭则进入 `closed`。
- 保持当前房主游戏逻辑架构，仅将等待房间权威状态迁至服务器。

### Verification

- 使用多客户端测试覆盖公开房、密码房、错误密码、暴力尝试、重复加入和观战。
- 覆盖权限矩阵、配置变化取消准备、掉线取消准备和重复开局。
- 覆盖开局准备后房主崩溃、提交确认丢失、超时回滚、结束消息重复和结束消息丢失。
- 以并发密码校验压测证明 KDF 队列饱和时已有房间消息仍可在目标延迟内处理。
- 证明大厅载荷、日志和房主转发消息均不含密码及可离线推导的数据。

## Task 5: 实现安全恢复身份、AI 接管和重连控制恢复

### Task Goal

在保留房主权威游戏状态的同时，让普通玩家掉线后立即由 AI 继续游戏，并凭服务器验证的恢复身份回到原座位。

### Relevant Spec Requirements

R16-R21。

### Expected Files / Components

- 服务端恢复令牌、座位租约、心跳和断线处理模块
- `apps/core/noname/library/element/client.js`
- `apps/core/noname/library/index.js` 的 `init/reinit`、同步和连接消息
- `apps/core/noname/library/element/content.ts` 的等待/多人选择路径
- 托管状态 UI 与本地恢复凭证存储
- 断线恢复集成测试工具

### Dependencies

Task 4 的权威房间和座位模型。

### Implementation Scope

- 签发、摘要保存、绑定、轮换和撤销至少 128 位随机恢复凭证；开局时从等待凭证旋转到对局凭证。
- 将心跳调整为满足 20 秒失联检测，保证关闭/超时后 1 秒内通知房主。
- 复用并加固现有 `Client.close()` 的 `unwait("ai")` 路径，使普通选择、单人等待和多人并行选择中的接管幂等。
- 等待阶段保留座位 60 秒；对局阶段保留到本局结束或撤销。
- 建立服务器验证、房主状态同步确认、客户端切回人工控制的三阶段恢复协议。每次恢复使用操作 ID、状态版本和有限期幂等结果缓存，明确令牌旋转的提交顺序；确认丢失时可安全重放同一结果。
- 并发恢复时替换旧连接、提示原因并旋转令牌；非法令牌返回不泄露座位信息的统一错误。
- 房主掉线时关闭房间并让其他客户端显示明确原因返回大厅。

### Verification

- 使用可控时钟测试 20 秒检测、1 秒通知、60 秒租约和令牌过期。
- 覆盖普通回合、等待单人选择、多人并行选择三类掉线，断言 AI 只接管一次且游戏继续。
- 覆盖成功恢复、同步失败重试、并发连接替换、旧/伪造/跨房间令牌拒绝、被踢撤销和房主掉线。
- 覆盖房主确认丢失、客户端确认丢失、提交后断线、旧连接迟到消息、浏览器后台节流、系统睡眠与高延迟心跳。
- 检查恢复后玩家私有手牌正确、其他玩家没有获得额外私有信息。

## Task 6: 建立版本发布、网页刷新与桌面自动更新链路

### Task Goal

由实际发布产物生成可信元数据，网页安全提示刷新，Windows 和两种 macOS 架构在用户同意后下载并于重启安装更新，同时保留用户数据。

### Relevant Spec Requirements

R22-R26。

### Expected Files / Components

- `apps/electron/package.json`、`build.ts`、主进程和 preload 安全接口
- Electron updater 集成与发布配置
- 用户数据目录迁移逻辑
- `apps/core` 网页版本检查和对局状态感知 UI
- `.github/workflows/release.yml` 及发布元数据生成/校验脚本
- Windows/macOS 签名和公证的 secrets 文档

### Dependencies

Task 1 的协议区间与内容版本；Task 3 的公开站点/发布源配置。

### Implementation Scope

- 将 Electron 用户数据从安装目录迁移到平台用户目录：旧目录只读探测，复制到临时目标，校验完整性后原子写入完成标记；重复启动幂等，失败保持旧数据可用，并明确旧版本与新版本交替启动时的只读/冲突行为。
- 接入 Electron 自动更新：启动异步检查、显示版本说明、用户确认下载、校验、对局结束后确认重启安装。
- 正式桌面构建启用 Windows 代码签名和 macOS Developer ID 签名、公证；缺失签名密钥时仅桌面正式发布 job 失败，不阻塞 core/full/Android 等无关产物。开发构建使用独立频道且不进入正式更新源。
- 扩展 GitHub Releases 工作流，分别在 Windows、macOS Intel、macOS ARM 构建不可变产物，再由单一聚合 job 从全部实际文件生成一次大小、SHA-256 和协议区间元数据，避免并发覆盖。
- 自动更新的 URL 选择、下载、摘要验证与安装触发全部留在 Electron 主进程；渲染进程只通过最小、类型化 IPC 请求已知操作，不得提供任意 URL 或文件路径。
- 网页定期或在重新聚焦时比较部署版本，仅在非对局阶段提示刷新。
- 更新失败、取消、摘要不匹配和协议强制升级均提供明确且可恢复的结果。

### Verification

- 对发布元数据生成器做确定性测试，校验 URL、版本、架构、大小和摘要。
- 使用本地测试发布源验证 Windows、Intel Mac、Apple Silicon Mac 的检查、取消、下载、损坏拒绝和重启安装路径；编译证据不能代替运行证据，缺少对应 runner/设备时必须在最终验收中明确保留为未验证门禁。
- 更新前后检查配置、扩展和本地数据保持一致；安装失败后旧版本仍可启动。
- 网页在大厅提示刷新、对局中延迟提示，并能识别混合静态资源错误。

## Task 7: 完成跨组件验收、运维文档与部署前门禁

### Task Goal

依据批准规格逐项证明功能完成，并产出真实云部署所需的可执行文档和门禁结果。

### Relevant Spec Requirements

R1-R28、AC1-AC7。

### Expected Files / Components

- 端到端测试与负载/故障注入脚本
- 部署、升级、回滚、签名和故障排查文档
- CI 验收工作流
- 规格到证据的最终验收报告

### Dependencies

Task 1-6 全部完成。

### Implementation Scope

- 建立网页、Windows、Intel Mac、Apple Silicon Mac 的握手矩阵，并进行至少三种客户端混合房间对局。
- 在本地 TLS 环境验证 Compose 一键部署、WSS、健康、重启和日志脱敏。
- 执行密码房、准备开局、三类断线、恢复冲突、版本不匹配和更新失败的端到端场景。
- 使用固定版本、角色、牌局脚本和证据记录格式驱动混合客户端验收，人工步骤也必须可重复。
- 执行 100 连接/20 房间工程基线并观察限流与已有房间隔离。
- 编写域名/DNS、防火墙、环境变量、证书、备份、发布签名、升级和回滚步骤。
- 生成逐项引用测试、日志、构建产物和手工平台验证结果的验收报告；未证明的要求保持未完成。

### Verification

- 所有任务级检查、完整构建、lint、协议/服务端/客户端/端到端测试通过。
- AC1-AC7 每项拥有当前产物的直接证据，不以单元测试替代真实容器或平台行为。
- 在获得域名与服务器信息后，再执行真实云部署与外网 WSS/网页验证；该动作属于单独的部署授权门禁。

— NiuNiu Tang
