# LibrePhotos 配套服务

Photo Fusion 0.6.0 默认使用 LibrePhotos 1.4.0 官方 Windows 独立发行版。便携包自带程序和依赖；不需要 Docker、WSL、Python 或数据库的额外安装。

在桌面程序的“整理中心 → 手机与网页”配置独立原片目录、本机或私有局域网 IPv4，绑定当前图库后分别启动两项服务。LibrePhotos 网页/API 默认端口 8000，原片投递端口 8765；只绑定所填的地址。首次网页设置由用户创建自己的管理员账号。详细步骤见 [配套使用说明](../docs/fusion/LIBREPHOTOS.md)。

开发者重建配套资源：

```powershell
python scripts/prepare-librephotos.py
```

该脚本从官方 GitHub 固定 1.4.0 下载，复用已有 ZIP，核对 SHA-256/大小/CRC 后解压。程序、数据目录、照片原件分开保存。不要复制运行中的数据库作为唯一备份；停止配套服务后备份其完整数据目录和原片目录。

`history/immich-0.5.1/` 仅保留退役部署与恢复资料，不是当前安装步骤。原上传文件、数据库卷和退役数据库备份保留在原位置，未做自动迁移或删除。当前程序不再注册旧 API，不启动旧容器。
