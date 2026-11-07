# 配套手机 / 网页相册

本机部署使用官方 Immich v3.3.4 稳定版与 Docker Desktop Linux 容器，项目名为 `photo-fusion-immich`。本机地址、持久目录、首次注册与手机连接见 [本机使用说明](../docs/fusion/IMMICH-LOCAL.md)。

1. 仅新部署时，把 `.env.example` 复制为 `.env`。已有 `.env`、数据库或上传目录时保留原配置，先核对版本和备份，不要直接覆盖。
2. 将 `DB_PASSWORD` 改为随机长密码；设置 `PHOTO_ROOT` 为照片原目录，如 Windows 的 `D:/Photos`。`UPLOAD_LOCATION` 是手机备份目标目录，必须可持久保存。
3. 配置检查并启动：

```powershell
docker compose -f docker-compose.immich.yml config --quiet
docker compose -f docker-compose.immich.yml up -d
# 已配置 IMMICH_LAN_IP 时，使用 .\immich.ps1 -Action start -Lan 同时提供局域网访问。
```

4. 电脑打开 `http://localhost:2283`，创建自己的管理员账号。
5. 在 Immich 管理页面新建外部图库，导入路径填写容器内的 `/external/photos`，然后扫描。这个目录通过 `:ro` 挂载，服务端只读原文件。
6. 创建具有 `user.read`、`library.read`、`library.update` 权限的 API Key。在桌面版整理中心输入服务地址和 Key；外部图库读取/扫描要求管理员账号。
7. 手机安装官方 Immich App，填写电脑或服务器的局域网地址，如 `http://192.168.1.10:2283`，使用相同账号登录，选择需要备份的相册。

基础 Compose 仅发布到本机回环地址；指定物理局域网 IP 后使用 `docker-compose.lan.yml` 叠加发布。异地访问需要独立配置网络与 HTTPS。不要把原始上传目录作为普通文件整理目录随意移动：它由 Immich 管理引用；需自由整理时先导出原资源到独立目录。

桌面与手机当前共享媒体文件，但标签、评分、自定义字段、人物名和人脸索引各自保存。API 接通也不代表这些元数据已经同步。

更新 Immich 时请同时检查其官方发行说明、Compose 文件与 API。原始部署文档：https://docs.immich.app/install/docker-compose
