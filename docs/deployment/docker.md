# Docker Compose 部署

## 前置条件

- 一台可从公网访问的 Linux 服务器，安装 Docker Engine 与 Docker Compose。
- 一个域名，其 A/AAAA 记录指向服务器。
- 防火墙与云安全组开放 TCP 80、TCP 443；UDP 443 可选，用于 HTTP/3。

联机房间和对局连接保存在内存中。重启服务会关闭现有房间；Caddy 的证书和配置状态保存在 Docker 数据卷中，不随容器重建丢失。

## 生产启动

```sh
cp .env.example .env
# 编辑 .env，至少设置 DOMAIN 和 ACME_EMAIL
docker compose config
docker compose up -d --build
docker compose ps
```

打开 `https://你的域名/`。WebSocket 固定入口是 `wss://你的域名/ws`，健康检查入口是 `/health/live` 和 `/health/ready`。联机服务只在 Compose 内部网络暴露 8082，不映射到公网。

Windows 和 macOS 安装包应在构建时将 `VITE_NONAME_PUBLIC_SITE_URL` 设置为同一个公开 HTTPS 站点；桌面端仍允许玩家手动覆盖服务器地址。

Caddy 会自动申请并续期证书。首次签发要求域名已经解析到服务器，而且 80/443 端口没有被其他服务占用。

## 本地无证书测试

```sh
cp .env.example .env
# 将 .env 中的 DOMAIN 改为 http://localhost；ACME_EMAIL 保留有效联系邮箱
docker compose up --build
```

此模式只用于本机测试，浏览器地址是 `http://localhost/`，WebSocket 地址是 `ws://localhost/ws`。不要将明文模式用于公网。

## 运维

查看日志：

```sh
docker compose logs -f --tail=200
```

更新代码后重建：

```sh
docker compose up -d --build
```

备份证书状态时备份 Compose 项目的 `caddy_data` 数据卷。不要把 `.env`、证书私钥或恢复凭证提交到版本库。若需要回滚，检出已验证版本并重新执行 `docker compose up -d --build`；回滚同样会中断内存中的现有房间。
