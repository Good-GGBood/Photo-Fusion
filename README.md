# Photo Fusion

Photo Fusion 把 Windows 电脑上的照片、视频和手机相册放在一起管理。手机可以独立浏览本地相册，也可以连接电脑查看授权图库。项目包含桌面界面、原生处理模块、本地服务、Android 客户端、USB 导入工具、测试及开发记录。

## 从哪里开始

| 想做什么 | 入口 |
| --- | --- |
| 了解功能与使用方式 | [桌面指南](README-DESKTOP.md) · [整合说明](README-FUSION.md) · [手机指南](mobile-client/apps/docs/docs/user-guide/mobile-photo-layouts.md) |
| 连接手机和电脑 | [加密传输](docs/fusion/ENCRYPTED-TRANSFER.md) · [安卓说明](docs/fusion/ANDROID.md) |
| 浏览拍摄地点 | [离线照片地图](docs/fusion/PHOTO-MAPS.md) · [数据制作和许可](scripts/osm/README.md) |
| 保护电脑照片 | [私密相册](docs/fusion/PRIVATE-VAULT.md) · [隐私说明](PRIVACY.md) |
| 导入手机照片 | [USB 导入说明](docs/fusion/USB-IMPORT.md) |
| 查阅开发过程 | [版本与提交记录](DEVELOPMENT.md) · [阶段验收清单](docs/fusion/INTEGRATION-CHECKLIST.md) · [地图验证报告](docs/fusion/PHOTO-MAPS-VERIFICATION.md) |

## 版本与安装

当前公开源码为 Windows 0.68.0 预览版和 Android 0.6.76 QA。手机底栏保留照片、相册、搜索和我的。备份移到「我的」首排。未登录时也可查看本地图库、切换主题和语言、导入离线模型。详见[手机端说明](docs/fusion/ANDROID-OFFLINE.md)。

大图支持短滑翻页，放大后拖动会停在照片边缘。打开电脑图库时优先显示附近的缩略图。同步更新照片日期时，胶卷翻页会跳过已显示的照片，避免重复。拖动胶卷时，相邻照片随手指一起横移。点击胶卷时，预览会保留到大图就位。左右滑动大图时复用相邻页面。拖动视频滑块可预览画面，松手后按最后位置定位。从网格打开普通照片或实况照片时，先保留网格，等目标照片的静态画面就绪后再淡入大图。松手、点按缩略图或滑动大图后自动居中。查看实况大图时，点分享可选择发送静态图或附带动态片段和声音。长按缩略图进入多选。按住实况大图播放，松手恢复静态照片。大图跟随主题，视频可点按唤醒控制栏、暂停和拖动进度。短时切回相册会复查媒体权限并尽量保留浏览位置。手机可在照片、相册和搜索页点按或横滑切换图库，合并浏览手机和电脑上的照片。未解决的同步提示可在「我的」查看。参见[手机独立图库和离线搜索](docs/fusion/ANDROID-OFFLINE.md)与[电脑中文搜图和图片文字检索](docs/fusion/OFFLINE-AI.md)。本次公开更新只含源码和说明，程序和模型权重未随源码发布。QA 是测试版本，适用于 ARM64 设备。请先使用独立的测试图库，保留自己的原片备份。[发布页](https://github.com/Good-GGBood/Photo-Fusion/releases)提供经过核验的附件。历史验证记录对应当时的构建产物，不代表每个历史安装包都已在此发布。

## 源码与构建

| 目录 | 内容 |
| --- | --- |
| `src-vite/` | Vue 桌面界面、查看器与地图 |
| `src-tauri/` | Rust/Tauri 桌面程序、索引、文件操作与第三方原生库 |
| `deployment/` | 电脑本地图库服务和部署配置 |
| `mobile-client/` | 移动端、共享 API、配套服务及前端 |
| `mobile-usb/` | USB 导入工具、设备访问代码和测试 |
| `scripts/` | 构建、数据准备、自动化回归和验收工具 |

首次构建请在仓库根目录使用 Python 3.11 或更高版本恢复内置底图，再检查生成的地图资源。已下载地图文件时可以用 `python scripts/osm/restore.py --parts 文件夹` 离线恢复。

```powershell
python scripts/osm/restore.py
python scripts/prepare-mobile-map.py --check
```

- 桌面构建参见 [Windows 脚本](scripts/build-desktop.ps1) 和 [原项目说明](README-UPSTREAM.md)。使用 [USB 构建脚本](scripts/build-usb.ps1) 从源码生成辅助程序。桌面打包所需的 Python 运行环境、服务、模型、编解码组件须按各自说明准备。
- 安卓构建参见 [Android 脚本](scripts/build-android.ps1) 与 [移动端工程](mobile-client/apps/mobile/)。按本机环境设置工具目录，使用自己的签名配置。
- 在 `mobile-client/` 安装锁定的工作区依赖后，进入 `apps/mobile/` 运行 `npm run typecheck`、`npm run lint` 和 `npm test -- --runInBand`。部分历史回归脚本需要独立的旧版本样本与本地运行条件。

## 公开范围

保留开发提交、合并关系、源码、测试、设计和分阶段验收记录。项目维护者信息已匿名化。路径、机器编号、内部地址和私有交付链接已清理。原备份恢复相关提交仅保留技术摘要。私聊、用户相册、数据库、密钥、机器备份、编译缓存和含本机路径的旧程序均不随源码公开。第三方库、界面素材和测试用例仍保留各自的许可与署名。历史工作流保存在 `.github/workflow-templates-archive/`，供检查和复用。

## 来源与许可

请阅读 [GNU GPL v3](LICENSE)、[组件与来源说明](FUSION-SOURCES.md) 和 [第三方声明](THIRD_PARTY_NOTICES.txt)。项目基于 Lap 等开源软件并集成 LibrePhotos 相关组件。底图数据来自 [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright)，按 ODbL 1.0 提供。其他组件和模型遵循各自的许可。
