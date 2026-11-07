# Immich 本机使用说明

部署采用官方 **v3.3.4**（2026-10-20 稳定补丁），服务端和机器学习镜像固定同一版本，PostgreSQL / Valkey 固定该版本官方 Compose 的镜像摘要。模板适配 Windows 的命名数据库卷与只读外部照片挂载，没有修改 Immich 源码。

## 地址与数据

- 电脑网页：<http://localhost:2283>。
- 当前物理网卡局域网地址：<http://192.0.2.11:2283>。手机需能访问这台电脑；地址变化后更新私有 `.env` 的 `IMMICH_LAN_IP`。
- 手机上传持久目录：`C:/Users/Example/Pictures/PhotoFusion-Immich/uploads`。这是 Immich 管理目录，请勿由桌面整理程序直接改名、移动、删除其中的文件。
- 原照片目录 `C:/Users/Example/Desktop/1` 映射到 `/external/photos`，容器内只读。挂载不代表已创建外部图库或开始扫描，注册后由用户选择是否扫描。
- 数据库在 Docker 命名卷 `photo-fusion-immich_photo-fusion-postgres`；机器学习模型在独立命名卷。备份需同时覆盖原片、数据库和私有配置，不能只复制工程。
- `.env` 保存随机数据库凭据，只允许本用户、SYSTEM 和管理员读取，不进 Git 或交付包。配置检查使用 `config --quiet`，不要把完整展开后的配置写入日志。

本机已启动全部四个服务并通过健康检查，网页停在管理员注册页。使用 Docker Desktop 的 Linux / Hyper-V 后端，分配 6 GiB / 4 vCPU；WSL 组件已启用但需 Windows 重启才生效，当前后端不依赖它。Docker 的目录共享仅加入上述备份和照片目录。Docker 必须运行且电脑不能休眠，手机才能备份。没有设置公网端口转发、穿透或自动上传个人照片。

## 首次使用

1. 打开电脑网页，自己注册第一个管理员账号。安装过程没有替你注册账号或设置登录密码。
2. 网页可以手动上传照片/视频。手机安装官方 [iOS](https://get.immich.app/ios) / [Android](https://get.immich.app/android) App；安卓也可安装本版本的 [官方 APK](https://github.com/immich-app/immich/releases/download/v3.3.4/app-release.apk)。按官方兼容规则，手机与服务器主版本和次版本应一致，本机为 3.3.x。
3. 手机服务地址填写 `http://192.0.2.11:2283`，使用同一账号登录。在手机上授权照片访问、选择相册后，再自行开启备份；安装过程没有代替你在手机上操作。
4. 如要读取现有电脑照片，在网页“管理 → 外部图库”创建图库，所有者选择自己的账号，添加 `/external/photos`，准备好后再扫描。源目录只读，Immich 的相册、描述等元数据仍主要在数据库中。
5. Photo Fusion“整理中心 → 手机与网页”默认地址为 `http://localhost:2283`。“检查服务”无需 API Key，“打开网页 / 首次设置”进入网页。创建带 `user.read`、`library.read`、`library.update` 权限的 API Key 后，桌面可验证账号、列出外部图库和提交扫描。Key 仅保留在当前窗口会话。
6. 网络备份和 USB 手机导入是两条独立路径。USB 文件保存到独立目录；要自由整理 Immich 已备份的内容，请先从网页下载原资源到独立目录，再加入桌面图库。不要将内部上传目录作为可移动、重命名的普通相册。

桌面和 Immich 的标签、人脸名称、自定义字段不自动双向同步。手机未登录、授权或开启备份时，不能称为已完成备份。

## 启动、检查、停止

先启动 Docker Desktop，再在源码的 `deployment` 目录运行：

```powershell
.\immich.ps1 -Action start -Lan
.\immich.ps1 -Action status -Lan
.\immich.ps1 -Action stop -Lan
```

`stop` 保留容器和数据；不要使用 `down -v`，它会删除数据库命名卷。基础 Compose 仅发布到 `127.0.0.1`，`-Lan` 额外发布到 `.env` 中指定的单个局域网 IP，不发布到所有网卡。

升级前备份数据，核对官方发行说明及同标签 Compose，不在既有实例上盲目套用新版本。资料：[官方 Compose 安装](https://docs.immich.app/install/docker-compose/)、[v3.3.4 说明](https://github.com/immich-app/immich/releases/tag/v3.3.4)、[外部图库](https://docs.immich.app/features/libraries/)、[手机备份](https://docs.immich.app/features/mobile-backup/)。Immich 是独立 AGPL-3.0 服务；源码和许可边界见 `FUSION-SOURCES.md`。
