# 朋友联机平台验收报告

验收对象：当前工作区实现与构建产物。判定标准来自 `docs/specs/friend-online-platform.md`。

## 已验证

| 需求 | 证据 |
|---|---|
| R1 / R3 / R5 | `docker compose build` 产出服务端 248MB 与网页 1.39GB 镜像；`docker compose up -d` 后两容器均为 healthy，经 Caddy 访问 `/health/live`、`/health/ready`、`/` 分别返回 200、`{"status":"ready","websocket":true}`、网页 HTML。仅需 `DOMAIN`、`ACME_EMAIL` 与可选发布配置 |
| R2 | 以 `https://localhost` 重建后，`http://localhost/` 返回 308 跳转到 HTTPS；`wss://localhost/ws` 完成握手并收到 pong |
| R4 | 在 `/data` 写入标记后 `docker compose restart`，标记仍在且两容器恢复 healthy；房间状态明确为内存态，部署文档写明重启语义 |
| R6 / R7 | 网页按同源推导 WSS；桌面构建通过 `VITE_NONAME_PUBLIC_SITE_URL` 预置公开站点；手动地址规范化用例通过 |
| R8 | 握手声明协议区间并检查相交；不兼容时服务端返回结构化 `protocol_mismatch`（含双方区间），客户端弹出本机与服务器版本及更新指引 |
| R10 | 邀请链接只含站点、房间号与协议版本；解析器拒绝携带 password/token/credential 的链接；旧文本邀请保留一个周期 |
| R11 / R12 | 密码仅以带盐 scrypt 摘要保存；快照与日志均不含密码；连续 5 次失败断开且不泄露房间信息；加入尝试按 IP 限流，失败尝试单独计数 |
| R13 / R14 | 服务端权威座位与准备状态；房主恒为已准备；规则类配置变化由服务端比对后重置准备，旁观与出牌时限变化不重置 |
| R15 | 重复加入/准备幂等；开局仅允许一次；开局后迟到准备被拒绝 |
| R16 | 每座位签发 256 位随机凭证，服务端仅存 SHA-256 摘要；开局时全员轮换；退出/被踢/房间关闭后失效 |
| R17 | 心跳 10 秒一轮；断开后房主在 1 秒内收到 `onclose`（实测 4-14ms），随后走既有 `Client.close()` → `player.unwait("ai")` 接管路径；`Client.close()` 已加幂等保护 |
| R18 | 重连先由服务端验证，只有房主同步完成后客户端才发送 `room.recover.confirm` 切回人工控制；15 秒未确认则保持 AI 控制并允许重试 |
| R19 | 恢复即轮换凭证；较新连接替换旧连接并告知原因；旧/伪造/跨房间凭证被统一拒绝且不泄露座位信息 |
| R20 | 房主断线时房间进入 `closed`，其余客户端提示“房主已离线，房间结束”并返回大厅 |
| R21 | 等待阶段断开保留座位 60 秒并置为未准备，超时释放；房主踢人立即删除座位并撤销恢复凭证 |
| R22 | 发布元数据由脚本从真实产物生成，含版本、协议区间、平台架构 URL、大小与 SHA-256；空文件与重复平台被拒绝 |
| R23 | 网页在非对局阶段检查发布元数据，发现新版本提示刷新；对局中只记录待提示，不强制刷新 |
| R24 / R25 / R26 | Electron 主进程负责检查、下载、校验与安装，渲染进程仅能通过固定 IPC 触发；用户确认后才下载，下载完成后确认才重启安装；旧用户数据迁移到平台用户目录，使用暂存目录校验与原子完成标记，失败不破坏原数据 |
| R27 | 消息大小、单 IP 连接、房间数、单房间玩家/观战者、消息频率、加入尝试与失败次数上限均可配置；超限只拒绝相关操作 |
| R28 | 房间号、昵称、配置、凭证、准备状态与消息类型均在服务端校验；配置/开局/踢人限房主；准备限玩家本人；观战者不参与准备 |

## 工程基线

容器冒烟测试（本地 `DOMAIN=https://localhost`）：`docker compose port online 8082` 无发布端口，宿主机直连 8082 返回 000，确认联机服务只在内网暴露。

`pnpm test:load` 输出：100 个客户端 76ms 内完成握手；20 个房间 100 名玩家在约 3.9 秒内建成（含 120 次 scrypt 密码校验）；大厅探测 1ms 返回且 20 个房间人数正确；达到房间上限后新房间被拒且既有房间仍能响应。

此基线同时暴露并修复了一个真实缺陷：原先单 IP 加入限流按 20 次/分钟计，会让同一 NAT 下共同进房的玩家被误拒。现在加入上限默认为 120 次/分钟，并对失败尝试单独设 20 次/分钟上限。

## 测试与检查

| 检查 | 结果 |
|---|---|
| `pnpm -F @noname/server test` | 23 通过 |
| `pnpm -F noname test` | 7 通过 |
| `pnpm -F @noname/electron test` | 2 通过 |
| `pnpm test:release` | 2 通过 |
| `pnpm test:load` | 通过 |
| `pnpm -F noname... build`、`pnpm -F @noname/electron build`、`pnpm -F @noname/server build` | 通过 |
| `pnpm -F noname lint`、`pnpm -F @noname/server lint`、`pnpm -F noname/protocol lint`、`pnpm -F @noname/electron lint` | 通过 |
| `docker compose --env-file .env.example config` | 通过 |
| `.github/workflows/release.yml` YAML 解析 | 通过 |

## 尚未验证（外部门禁）

以下项目需要本机之外的条件，当前不被视为已完成：

1. **公网证书签发（AC1 部分）。** 本地已用 Caddy 内部 CA 验证 HTTPS、HTTP→HTTPS 跳转与 WSS；真实 ACME 签发需要域名已解析且 80/443 可从公网访问。
2. **四端握手矩阵与混合对局（AC2）。** 需要真实 Windows、Intel Mac、Apple Silicon Mac 安装包，依赖对应 runner 与签名证书。
3. **桌面更新全链路（AC6）。** 自动更新的检查、下载、校验与重启安装需要在真实设备上针对已发布的测试源验证；本地只验证了元数据生成、用户数据迁移与主进程构建。
4. **正式签名与公证（R25）。** 工作流已强制要求 Windows 证书与 macOS Developer ID、公证密钥，缺少时正式发布 job 会失败；实际签发结果需要这些 secrets。
5. **真实云部署。** 需要运营者提供域名、联系邮箱、服务器系统与 CPU 架构。
6. **对局中断线的三类场景（AC5）。** AI 接管与恢复的服务器行为、交接协议与凭证轮换已测；在真实对局中分别于普通回合、等待单人选择、多人并行选择时拔网的端到端验证仍需多台真实客户端。

— NiuNiu Tang
