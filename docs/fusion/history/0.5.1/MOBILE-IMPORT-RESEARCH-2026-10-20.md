# 手机原片导入选型：配套 Photo Fusion

调研日期：2026-10-20（Asia/Shanghai）。目标：iPhone 与安卓均可把照片、视频、实况资源导入 Windows，保留原文件，并能够说明哪些资源已到齐、哪些未到齐。

## 选型结论

开源方案以 **Immich 官方手机端 + 独立本机服务 + Photo Fusion** 为主线最适合现有项目；安卓增加 **Syncthing / Syncthing-Fork** 文件夹原样复制通道，iCloud 增加 **icloudpd** 补导通道。严格的“无缺”还需要资源清单与专项补导，不能把一次上传完成当作整部手机归档完成。

如果重点是立即把原文件直接送进普通 Windows 文件夹、尽量减少部署，商业应用 **PhotoSync** 也值得作为配套入口测试。它不是本轮找到的可二开 GitHub 代码，不能当作开源组件嵌入。

## GitHub 候选及适用范围

| 项目 | 本轮版本/状态快照 | 适合承担的角色 | 主要边界 |
| --- | --- | --- | --- |
| [Immich](https://github.com/immich-app/immich) | v3.3.4；AGPL-3.0；未归档 | iOS/Android 自动备份入口，支持 Live Photo / Motion Photo；本项目已有对接基础 | Windows 通常通过 Docker Desktop Linux 容器运行；不能据功能表认定隐藏、连拍全帧、所有编辑版本均已归档 |
| [Syncthing](https://github.com/syncthing/syncthing) + [Syncthing-Fork](https://github.com/researchxxl/syncthing-android) | v2.1.6 / v2.1.6.0；MPL-2.0；未归档 | 安卓 DCIM、Pictures 等可访问目录原样传到 Windows；适合保留内嵌动态视频的整个文件 | 文件同步不负责重建手机相册数据库；双向及单向文件夹模式都不自动等于只增不删归档 |
| [icloudpd](https://github.com/icloud-photos-downloader/icloud_photos_downloader) | v1.32.3；MIT；未归档 | iCloud 原片、Live Photo 照片/视频双资源补导；可同时下载原始与调整后版本 | 只覆盖 iCloud 中的资源；账号验证、网页访问权限影响可用性；上游要求关闭高级数据保护，开启该功能的账号应优先采用手机端读取方案 |
| [Ente Photos](https://github.com/ente/ente) | 持续维护；AGPL-3.0；多产品仓库，未用全仓库 latest 标签冒充 Photos 版本 | iOS/Android 加密备份，再通过 Windows 桌面持续导出普通文件 | 增加云端或自建服务环节；官方说明连拍默认只备份主帧；持续导出会反映部分相册删除/移动变化，应另外保留归档副本 |
| [pymobiledevice3](https://github.com/doronz88/pymobiledevice3) | v11.40.0；GPL-3.0；未归档 | 后续开发 iPhone USB 导入时复用设备发现、AFC 文件访问等能力 | 是开发库/CLI，仍需实现清单、传输、配对、重试、校验；不能保证读取云端未落地原片 |
| [libimobiledevice](https://github.com/libimobiledevice/libimobiledevice) | 1.4.0；库 LGPL-2.1，具体工具逐文件核对 | iOS 设备协议层备选 | Windows 打包和驱动接入成本较高；整机备份也不能直接等同于 iCloud 原片已全部落地 |
| [LocalSend](https://github.com/localsend/localsend) | v1.18.2；Apache-2.0；未归档 | 普通文件临时互传 | 实况功能 [PR #2488](https://github.com/localsend/localsend/pull/2488) 本轮 API 核实为 open、merged=false，不能用实验分支说明稳定版已支持完整实况导出 |
| [OSXPhotos](https://github.com/RhetTbull/osxphotos) | MIT；未归档 | 如果有 Mac，可从 Apple Photos 图库导出原片、编辑版、实况、连拍及元数据 | 不是本机 Windows 直接连接 iPhone 的即用通道；获取云端缺失资源仍涉及 Apple Photos 环境 |

另外检查了 [HUZAIFAR/iphone-photo-sync](https://github.com/HUZAIFAR/iphone-photo-sync)：Windows USB 导入方向吻合，但仓库规模很小，本轮未发现明确许可证，不直接复制或集成其源码。官方 `syncthing/syncthing-android` 和 `nel0x/syncthing-android` 本轮 API 均显示已归档，安卓候选采用仍维护的 researchxxl 分支。

版本、许可证识别、归档状态与发行日期的原始 API 快照保存在 `work/phone-import-research-2026-10-20/`。许可证摘要用于选型，实际分发时仍应核对所选标签及依赖，保留对应通知与源码义务。

## “无损”和“无缺”需要分别证明

1. **资源字节未改变**：从源资源流读取并计算散列，写入完成后回读目标比较。单独给电脑文件计算一个 SHA-256，只能建立后续校验基线，不能证明手机上的全部资源都已传到，也不能证明导出前未转换。
2. **实况资源完整**：苹果应记录照片与原始 paired video 的关联；不能只凭文件名猜测。安卓应保留整个源文件，包括追加的视频、XMP 与厂商附加内容；另存播放用视频不应替换原文件。
3. **没有漏项**：按资产 ID + 资源类型对账，区分资产数量与实际文件数量。一个苹果实况通常产生照片、视频两个文件；只比较两端照片总数不够。
4. **特殊资源有交代**：隐藏/锁定相册、连拍全部帧、RAW+JPEG、编辑前后版本、AAE/调整数据、云端未落地原片等，都需要明确“已覆盖、跳过、失败、不可访问”。相册成员、收藏、说明、时区等另存清单或旁车；普通图片 EXIF 不等于完整相册数据库。

[Apple 的资源类型](https://developer.apple.com/documentation/photos/phassetresourcetype/fullsizepairedvideo)明确区分原始照片/视频、原始实况视频、当前编辑输出及调整数据。文件无损保存与保留可逆编辑过程是两项不同要求。[Android Motion Photo 规范](https://developer.android.com/media/platform/motion-photo-format)也包含 JPEG 之外的容器，不能把一种安卓机型的成功测试泛化到所有机型。

## Immich 必须注意的实际限制

官方列出了 Live Photo / Motion Photo 备份与播放；[FAQ](https://docs.immich.app/FAQ/)说明接收的原文件保持不变，转码播放副本另外生成。这不自动证明手机端选择出的每个资源都是全部原始版本。

本轮阅读 v3.3.4 的 iOS 源码发现：[MessagesImpl.swift](https://github.com/immich-app/immich/blob/v3.3.4/mobile/ios/Runner/Sync/MessagesImpl.swift) 多处设置 `includeHiddenAssets = false`；[PHAssetExtensions.swift](https://github.com/immich-app/immich/blob/v3.3.4/mobile/ios/Runner/Sync/PHAssetExtensions.swift) 的资源选择优先当前资源，并包含 full-size 编辑资源。这些代码不足以证明编辑前后全部资源均上传。另有持续反馈的[连拍全帧备份缺口](https://github.com/immich-app/immich/discussions/1770)，因此不能承诺全资产类型无遗漏。

[手机备份文档](https://docs.immich.app/features/mobile-backup/)说明 iCloud 资源会先取回手机缓存再上传；这需要网络与临时空间。首次全量导入应在前台观察队列和失败项。当前 App Store 标注 [iOS 15.0 起支持](https://apps.apple.com/us/app/immich/id1613945652)，老设备仍需确认自身系统和实际安装情况。

## 如何配套现有 Photo Fusion

本轮确认现有工程具备以下基础：

- `deployment/docker-compose.immich.yml`、`.env.example` 和部署说明；当前项目固定 v3.3.3，本轮发现上游最新 v3.3.4，未自动替换版本。
- `src-vite/src/fusion/FusionWorkspace.vue` 和 Rust API 适配已支持账号验证、网页入口、外部图库读取与扫描；这些功能不代表手机备份已连接验收。
- `src-tauri/src/t_apple_sidecar.rs` 已有苹果资源关联与成组文件操作辅助逻辑；`t_motion_photo.rs` 已有内嵌视频 JPEG 检测。其他 Android 容器和厂商格式需单独验证。

建议的数据路径：

```text
iPhone / Android
  -> Immich 官方手机端
  -> 本机 Immich 原片存储
  -> 按资产清单导出原资源，并核对动态组件
  -> 独立、普通的 Windows 照片目录
  -> Photo Fusion 浏览、整理和 AI 索引

Android 可访问文件夹 -> Syncthing -> 独立导入目录 -> 校验 -> Photo Fusion
iCloud                -> icloudpd -> 独立导入目录 -> 校验 -> Photo Fusion
```

Immich 管理的原片路径可用于只读浏览，但不要直接让桌面整理操作移动、改名、删除其中的文件。需要自由整理时通过原资源下载/导出建立独立目录；不要把整个 Immich 数据根目录作为照片来源，否则缩略图、预览和转码可能混入。

建议新增的开发模块是“手机导入与完整性报告”：设备/通道入口、资源清单、队列与失败重试、实况缺组件提示、版本/同名冲突处理，以及源目标校验结果。仅当清单中的每个预期资源都已匹配、失败项为零时，才显示所选范围已完成；不可访问项目必须单列。

icloudpd 的选型配置重点来自[尺寸文档](https://github.com/icloud-photos-downloader/icloud_photos_downloader/blob/v1.32.3/docs/size.md)与[命名文档](https://github.com/icloud-photos-downloader/icloud_photos_downloader/blob/v1.32.3/docs/naming.md)：原片用 `original`，需要编辑输出时另外选 `adjusted`，Live 视频选择原始大小；原名配对策略与稳定资产 ID 后缀可减少冲突。保持原文件时不执行写回 EXIF、格式转换或联动删除。本轮没有登录账号或执行下载。

## 可立即配合使用的商业备选

[PhotoSync 官方](https://www.photosync-app.com/home)列出 Windows/iOS/Android 原文件传输、iOS Live Photo 与连拍支持；[发行说明](https://www.photosync-app.com/support/release-notes/photosync-3-0-for-ios-released)也介绍全部连拍帧与 RAW+JPEG 选择。可用它把资源发送到 Photo Fusion 添加的普通目录，测试时选原始质量、保留照片和动态视频、全部连拍帧，并另外保留需要的编辑版本。它属于商业方案，部分能力付费；本轮未购买、安装或进行真机效果比较。

## 验证边界

本轮完成：GitHub/官方文档检索、项目版本与维护状态核对、选定源码静态检查、Photo Fusion 接入点核对。没有连接真实手机，没有登录 iCloud，没有启动或升级 Immich，也没有验证真实全量导入、Live Photo 回放或丢失资源恢复。本轮是选型交付，未引入第三方运行组件或修改桌面程序，不产生新桌面构建。

真机验收至少覆盖：普通照片、原 HEIC、内嵌视频动态照片、苹果实况双文件、长视频/4K/HDR、编辑后实况、连拍、RAW+JPEG、隐藏照片、云端原片、重名文件，以及中断后重试。检查源目标散列、视频音轨/时长、资源清单与缺项报告；不能用模拟浏览器响应替代原生设备验收。
