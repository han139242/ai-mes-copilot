# Linux 部署模板

本模板复用 Windows 候选验收的后端镜像和静态网关镜像。交付范围是可校验的 Linux 配置。本次运行环境位于本机。

1. 从已验证的发布清单取后端和静态镜像，通过已有镜像仓库或 `docker save/load` 搬运，核对两张镜像 ID。保留 MySQL、助手、Dify 各自的数据目录与身份配置。
2. 准备三个既有 Docker 网络，分别包含经过核对的 MySQL 源与副本、私有助手、Dify API。将网络名、站点域名、真实上游地址和数据库来源 UUID 写入部署方私有配置。连接字符串使用相应网络中的服务 DNS。若助手在另一台主机，用受保护的服务地址替代，先验证同一助手身份和访问策略。
3. 为已注册电话号码加密密钥提供只含原有 `PHONE_CRYPTO_*` 和 `PHONE_LOOKUP_HMAC_KEY` 的私有环境文件。JWT、服务凭据和助手 HMAC 由部署方管理。限制秘密文件读取权限。生产附件恢复时将既有附件挂到三节点的 `/srv/mes/uploads` 并核对样本哈希。新环境的具名卷初始为空。
4. 将站点域名的 DNS 指向已获授权的 Linux 主机，开放 80/443 给 Caddy 申请证书。数据库和中间件管理端维持私网或回环访问。执行下列检查后再按发布窗口启动。正式接管原调度的时机由本次写源切换决定。

```sh
cd services/stage2-operations/production
docker compose --env-file /etc/mes/runtime.env -f compose.yaml -f linux/compose.linux.yaml config --quiet
docker compose --env-file /etc/mes/runtime.env -f compose.yaml -f linux/compose.linux.yaml up -d --wait
```

先检查页面返回编译后的 `/assets/` 入口、请求依次到达两个实例、WSDL、Dify 健康与受认证 WSS，再核对强一致读与默认读的服务器 ID。切换前保留旧入口和数据库写入边界。正式发生写入后，回退或切换数据库需要重新核对数据差异。
