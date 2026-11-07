# LibrePhotos 与手机原片投递

**0.7.0 起使用桌面内的完整智能图库。** 账号创建、登录、目录选择、照片、人脸、地图、共享、任务和设置都可以直接在 Photo Fusion 中操作，无需先到外部网页管理。请按 [桌面智能图库使用说明](DESKTOP-INTEGRATION.md) 操作；已有 LibrePhotos 账号和数据库继续使用。

以下保留为 0.6.0 历史说明。其中“打开网页注册 / 登录管理接口 / 配置扫描和上传目录”的旧入口已由桌面账号与目录面板替代，不适用于 0.7.0 新界面。手机原片投递的完整性说明仍适用。

当前整合使用 LibrePhotos 官方 Windows standalone 1.4.0 和其官方 Mobile 的可编辑 React Native / Expo SDK 57 源码。桌面运行无需 Docker、WSL、Python 或数据库额外安装。保留原有 USB 导入和主图库功能。

## 启动

1. 完整解压便携包，打开 `Photo Fusion.exe`，进入“整理中心 → 手机与网页”。
2. 选择独立原片目录，默认用户图片目录下的 `PhotoFusion-Mobile`。填写本机/私有局域网 IPv4。127.0.0.1 仅供本机访问；手机访问用电脑实际局域网地址。保存并绑定当前图库。
3. 分别启动 LibrePhotos 和原片接收器；首次迁移数据库需要等待，点击“检查连接”查看 API 是否就绪。
4. 打开网页（默认 `http://127.0.0.1:8000`，使用局域网地址时以页面实际显示为准），创建自己的管理员账号。不会沿用旧服务账号。
5. 桌面页登录管理接口并点击“配置扫描和上传目录”，将 LibrePhotos 用户扫描目录设为独立原片目录，网页上传目录设为其 `LibrePhotos-Uploads` 子目录。设置需要管理员权限，也可直接在 LibrePhotos 管理员用户页面完成。
6. 点击“把投递目录加入桌面图库”。需要 LibrePhotos 扫描时点击其扫描按钮；桌面索引和配套网页扫描分别运行。网页上传之后可在桌面重新扫描这个相册。

服务默认只随当前桌面进程运行；退出桌面会关闭其启动的子进程树。勾选自动启动并保存后，下次打开桌面时启动两项服务。修改地址/目录前先停止两项服务；如果端口被其他程序占用，查看本地日志解决冲突，不会停止未知进程。没有更改系统防火墙、公网转发或全机服务设置。

## 原片投递

手机原型的登录页面提供“向 Photo Fusion 电脑投递原片”，无需先登录 LibrePhotos。电脑显示接收地址和投递码，手机填写后，选择原始文件发送。投递码允许向这个原片目录写入新文件，保存在本机配置和手机 SecureStore，不写入日志。当前 HTTP 局域网原型仅用于自己的可信网络。

- 使用系统文件选择器，先读取可访问的缓存副本并增量计算 SHA-256，再上传完整文件。每批 1–300 个文件，总量不超过 20 GiB；电脑预检查可用空间。
- 接收端验证长度、发送端 SHA-256 和暂存回读，然后调用现有 Rust 完整性引擎再次校验、发布和记录清单。不会转码或执行接收到的文件。
- 苹果实况应将 JPG/HEIC、配套 MOV、AAE 一起选；会核对可识别的实况关联标识并提示缺失。安卓动态照片保留整个 JPEG 中的视频负载。未知/未选择的资源不能被自动补齐。
- 相同内容重复发送不会覆盖原件；同名冲突按资源组保存在版本目录。接收失败的完整文件可以重试；进程中断后新建批次、整文件重试，通过内容去重。没有按字节偏移断点续传。
- 发布成功后，正在运行的桌面窗口每 3 秒查找绑定图库的待入库任务，加入相册并排队索引。页面的“已排队索引”不等于索引完成；暂停中的旧索引不会被强行恢复。

此原型选择明确的“文件”，不自动从 iOS PhotoKit 导出全部原资源。iPhone 需要先将原始资源导出到“文件”或使用已有 USB 导入；iCloud 未落地原片、隐藏/锁定资源、手机相册成员和后台备份未验收。Android/iOS 手机端安装和真机传输也未验收，不能称为整机完整备份。

## 网页功能与边界

LibrePhotos 官方网页提供时间线、人物、标签、语义搜索、地图、事件相册等入口；实际效果取决于媒体内容、模型下载与任务完成情况。本次验证原生启动、API、后台组件、测试照片扫描/缩略图，没有逐项验收所有 AI 模型。共享的是普通媒体文件，两个图库的账号、标签、人脸、收藏及自定义字段不自动双向同步。

## 数据位置与备份

- 桌面数据目录：`%LOCALAPPDATA%\local.photofusion.desktop`。
- 配套配置/日志：其 `mobile-connect` 子目录；`receiver.json` 含投递密钥，请勿公开。最近任务在 `mobile-connect\jobs`，接收暂存不属于原片目录。
- LibrePhotos SQLite、模型、缩略图、日志：`mobile-connect\librephotos-data`，与官方默认 `%LOCALAPPDATA%\LibrePhotos` 隔离。
- 原片：用户独立选择的目录；USB 独立导入目录继续保留。
- 备份需同时保存原片、桌面图库数据库和配套完整数据目录。不会删除或移动既有个人照片。

## 手机开发入口

完整源码位于 `mobile-client`，官方基础提交为 `3735817d309579eb17cd2051f8c353197f62857c`，MIT 许可与来源元数据保留。

```powershell
cd mobile-client
npm ci
npm run check --workspace apps/mobile
cd apps/mobile
npx expo start
# 安装 Android SDK/JDK 后生成原生工程并按设备环境构建
npx expo prebuild --platform android
npx expo run:android
```

在 macOS/Xcode/签名环境下使用 `npx expo prebuild --platform ios` 和 `npx expo run:ios`；正式分发还需要 Apple 开发者签名/设备或商店配置。这台 Windows 电脑没有完成 iOS 原生编译，源码不是 IPA。Expo/Metro 导出也不等于可安装 APK/IPA。没有通过第三方重签名包替代正式构建。

## 退役资料

旧服务的四个本项目容器已停止、重启策略设为 no；未删除数据卷、上传原件或模型卷。数据库在停止前生成自定义格式备份并通过 `pg_restore -l` 可读取检查。备份目录为用户图片目录 `PhotoFusion-Immich\retirement-2026-10-21`，仅包含原服务数据的退役记录。

旧配置仅在源码 `deployment/history/immich-0.5.1`，旧验证与研究在 `docs/fusion/history/0.5.1`。私有 `.env` 不进入源码 ZIP。旧版本便携包和官方 APK 等历史文件不作为本次成果。

来源：[官方 Windows 独立版](https://docs.librephotos.com/docs/installation/windows-standalone/)、[1.4.0 发布](https://github.com/LibrePhotos/librephotos/releases/tag/1.4.0)、[官方 Mobile 开发](https://docs.librephotos.com/docs/development/contribution/mobile/)。
