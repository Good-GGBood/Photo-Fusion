> Windows 0.66.9 新增 [私密相册](docs/fusion/PRIVATE-VAULT.md)。通过左侧入口创建独立的加密相册。加密复制会保留原图，锁定后再备份。

Windows 0.67.0 与 Android 0.6.40 QA 请一起更新。首次登录请核对两端显示的五组电脑识别码。详见[手机加密传输](docs/fusion/ENCRYPTED-TRANSFER.md)。

> 当前版本 0.9.0：电脑主图库与手机连接，见 [README-DESKTOP.md](README-DESKTOP.md) 和 [DESKTOP-HOST.md](docs/fusion/DESKTOP-HOST.md)。下文为早期开发记录。

# Photo Fusion 桌面整合工程

当前版本 0.6.0：Lap 原目录桌面图库 + LibrePhotos 官方 Windows 独立服务 + 官方 LibrePhotos Mobile 二开原型。

- 主图库保留看图、文件夹、收藏、标签、RAW、地图、查重、编辑、本地 AI 搜图与人脸。
- 磁盘发现使用 ripgrep ignore 并行遍历，照片墙与查看器直接显示图片。
- 整理中心提供多上级标签、别名、自定义字段、事件相册。
- 手机与网页提供真实 LibrePhotos 启停、健康 API、账号连接、扫描/上传目录和扫描任务。
- 手机选定原资源通过 SHA-256 校验、原样保存和成组版本发布，自动加入绑定桌面图库并排队索引；USB 导入继续保留。
- Mobile 基础为官方 Expo SDK 57 / React Native，尚未交付正式 Android/iOS 安装包或完成真机后台备份验收。

使用与构建见 [README-DESKTOP.md](README-DESKTOP.md)，配套配置见 [LIBREPHOTOS.md](docs/fusion/LIBREPHOTOS.md)，来源与许可见 [FUSION-SOURCES.md](FUSION-SOURCES.md)。
