# 朋友联机平台与跨端发布 Implementation Progress

## Completed Tasks

- Task 1：已建立共享协议版本、现代握手、结构化错误、健康检查、结构化脱敏日志和服务端基础限额。旧房间协议暂时保留，按计划在 Task 4 完成隔离。
- Task 3（服务器发现与邀请部分）：网页同源 WSS、桌面构建时公开站点、手动地址规范化、HTTPS 邀请链接、加入确认和旧文本邀请兼容已实现；完整房间密码交互依赖 Task 4。
- Task 4：服务器权威的密码房、座位、准备与两阶段开局状态机已实现，并接入网页建造房/加入/准备界面。
- Task 5：按座位签发、轮换与撤销恢复凭证；60 秒等待租约；掉线通知房主并复用既有 AI 接管路径；重连需房主确认同步后才切回人工控制。
- Task 6：发布元数据由真实产物生成；网页大厅版本刷新提示；Electron 主进程自动更新与用户数据迁移。
- Task 2（容器部分）：镜像构建与本地 Compose 冒烟测试已取得运行证据。

## Implementation Summary

- 新增 `@noname/protocol` 工作区包，集中定义协议区间、客户端平台、内容构建信息和运行时消息解析。
- 联机服务改为 HTTP 与 WebSocket 共用端口，提供 `/health/live`、`/health/ready` 和 `/ws`。
- 增加消息大小、单 IP 连接、房间数量和消息频率限制，并可通过环境变量覆盖。
- 新增真实本机回环测试，覆盖握手、协议不兼容、健康状态和各项基础限额。
- 新增多阶段生产 Dockerfile、Compose、Caddy HTTPS/WSS 入口、持久证书卷和部署文档。
- 网页与桌面端发送平台/版本握手，并使用不含密码或恢复凭证的 HTTPS 邀请链接。
- 现代房间进入大厅列表，点击后按“有恢复凭证则恢复、否则询问密码”的路径加入。
- 新增 100 连接 / 20 房间工程基线脚本 `pnpm test:load`。

## Developer Self-Check

| Check | Result |
|---|---|
| `pnpm -F @noname/server test` | 7 tests passed |
| `pnpm -F @noname/server build` | Passed |
| Server and protocol lint | Passed |
| `pnpm -F noname test` | 5 tests passed |
| `pnpm -F noname... build` | Passed |
| `docker compose --env-file .env.example config` | Passed |
| `git diff --check` | Passed |
| `pnpm -F @noname/server test` | 23 tests passed |
| `pnpm -F noname test` | 7 tests passed |
| `pnpm -F @noname/electron test` | 2 tests passed |
| `pnpm test:release` | 2 tests passed |
| `pnpm test:load` | 100 clients / 20 rooms passed |
| `docker compose build` | 两个镜像构建成功 |
| `docker compose up -d` | 两容器 healthy，HTTPS 跳转、健康检查、WSS 升级通过 |

## Approved Deviations

- 无。

## Remaining Work / Risks

- Task 2 的容器运行验证、Task 7 的跨端与真实设备验收尚未完成；逐条状态见 `docs/deployment/acceptance.md`。
- 公网 ACME 证书签发、三端真实安装包与真实设备更新安装仍未验证，需要域名与签名凭证。
- 现代客户端目前仍会先收到旧式房间列表；Task 3/4 将完成客户端接入和 legacy 房间隔离。
- 真实云部署、正式签名与公证仍需要独立的生产授权及凭证。
