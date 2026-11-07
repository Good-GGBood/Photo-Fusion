# 来源、复用边界与许可

记录日期：2026-10-18；USB 与本机 Immich 接入更新于 2026-10-20。

## Lap：实际源码底座

- https://github.com/julyx10/lap
- 起点：`v0.3.3`，提交 `f3e3de76347929507f15d03de10c415dd987c3e4`。
- 工作目录保留上游 Git 起点、许可证及作者信息；源码 ZIP 不含 Git 元数据，已包含原生子模块源码。主要新增代码见 `src-vite/src/fusion`、`src-tauri/src/t_fusion.rs`。
- 原项目 GPL-3.0-or-later，本整合扩展同样采用 GPL-3.0-or-later。

## TagStudio：组织模型参考

- https://github.com/TagStudioDev/TagStudio
- 研究提交：`b73fede0370791aaceae3fefafd9571301e8f423`。
- 参考现有文件夹之上的管理库、多上级标签、别名和自定义字段概念。未拷贝 Qt/Python 界面或 ORM 代码；在 Lap 的 Vue/Rust/SQLite 技术栈中实现。
- 其代码逐文件许可，部分核心代码迁移 MIT，Qt 界面保留 GPL-3.0。不能把整个 TagStudio 视为 MIT。

## LibrePhotos：时间事件分组移植

- https://github.com/LibrePhotos/librephotos
- 研究提交：`eda01cbfb4e55380f25c0075f6851e02931cb629`。
- `src-vite/src/fusion/core.mjs` 的 `groupEvents` 依据 `apps/backend/api/albums/auto_albums.py` 中 `_group_photos` 的排序与相邻时间差分组方式改写为 JavaScript，并增加输入检查、去重、命名及 UI 参数。
- 未引入 Django 服务、其人物库或完整机器学习流水线；相应能力复用 Lap。
- 上游为 MIT；原始版权及许可全文保存在 `docs/fusion/LICENSE-LibrePhotos.txt`，随代码保留。

## Immich：独立配套服务

- https://github.com/immich-app/immich
- 对接与本机部署版本：`v3.3.4`（2026-10-20 稳定补丁，修复人物查询性能与翻译；与 3.3.x 手机端匹配）。
- `deployment/docker-compose.immich.yml` 依据该标签发布的 `docker-compose.yml` 附件核对。适配：项目/容器命名隔离、移除 Windows 不适用的 `/etc/localtime` 挂载、命名卷保存 PostgreSQL、加入只读照片挂载、固定版本；基础端口仅本机回环，可叠加单个物理局域网地址。`deployment/immich.ps1` 提供保留数据的启停操作，不分发私有 `.env`。
- 使用公开 API：`/api/server/ping`、`/api/users/me`、`/api/libraries`、`/api/libraries/{id}/scan`。没有把 AGPL 服务端或 Flutter 代码嵌入桌面二进制。
- Immich 继续作为独立 AGPL-3.0 项目运行；使用官方客户端与镜像。其许可全文另存 `docs/fusion/LICENSE-Immich.txt`；分发或修改其组件应分别保留对应许可和源码义务。

## AI 与媒体依赖

上游代码许可不替代模型权重、编解码器与原生依赖的许可。桌面包包含 Lap 使用的 CLIP/InsightFace 权重及 FFmpeg 组件，保留对应许可记录。InsightFace buffalo_s 预训练权重限定非商业研究用途；商业分发应替换为获授权的模型或另行取得授权。验证使用生成的测试图片和视频，没有读取个人照片，也未启动云服务。

## Windows 桌面构建记录

- 产品版本：Photo Fusion 0.5.0；目标平台 `x86_64-pc-windows-msvc`。

0.4.1 在现有 Lap 界面基础上移除评分功能和“关于”页的 GitHub 点赞入口，没有新增第三方依赖。Lap 的 GPL 许可证、来源记录及第三方版权说明仍随源码和便携包保留。
- 工具链：Rust 1.99.1、Node.js 24.20.0、Tauri CLI 2.12.3、Visual Studio 2022 MSVC 14.44、NASM 3.02。
- LibRaw：`b860248a89d9082b8e0a1e202e516f46af9adb29`。
- libde265：`3cd9fbf15ae30edafa22a29fdd8a89355ad52ad0`。
- libheif：`62f1b8c76ed4d8305071fdacbe74ef9717bacac5`。
- libjpeg-turbo：`9217719d3a58633923b096af4c1d50d304768a64`。
- FFmpeg/FFprobe：Lap 的 `lap-binaries` 项目 `ffmpeg-8.1` 发布；下载脚本及第三方许可随源码保留。
- 便携包随附 `manifest.json`，记录实际分发文件的大小和 SHA-256，DLL 已复制为真实文件而非构建机上的符号链接。

## 磁盘照片发现

0.4.0 搜索引擎直接使用 ripgrep 仓库的 `ignore =0.4.33`（https://github.com/BurntSushi/ripgrep/tree/master/crates/ignore），以及其 `globset 0.4.20` 依赖，均选择 MIT 许可；版权为 Andrew Gallant。许可全文保留于 `docs/fusion/LICENSE-ignore.txt` 和 `LICENSE-globset.txt`，随便携包分发。

整合前查阅 sharkdp/fd 的 `src/walk.rs`（https://github.com/sharkdp/fd/blob/master/src/walk.rs），采用同一个 `WalkBuilder::build_parallel` 遍历组件和有界通道输出方式；未复制 fd 的 CLI 或批处理实现。相册扫描关闭 VCS/ignore 过滤，加入照片特定的目录策略、增量结果、取消及稳定媒体编号。原有相册索引继续使用 `walkdir 2.5.0`（https://github.com/BurntSushi/walkdir，MIT / Unlicense）。

Windows 磁盘列表通过系统 GetLogicalDrives / GetDriveTypeW 以及 FindFirstVolumeW / GetVolumePathNamesForVolumeNameW 获得，包含网络映射盘、光驱、内存盘及目录挂载点；不依赖管理员权限或外部搜索服务。

搜索照片墙与大图复用 Lap 的 `Image.vue` 查看器以及 `t_image`、`t_libraw`、`t_video` 解码实现。新增图库/搜索任务范围内的媒体 URL、未入库预览、懒加载缩略图及跨页切图；组件延续 GPL-3.0-or-later 许可，无新增查看器依赖。

## 0.5.0 USB 手机导入（2026-10-20）

- iPhone 直接使用 [pymobiledevice3 11.40.1](https://github.com/doronz88/pymobiledevice3) 的 usbmux、Lockdown 与 AFC API，GPL-3.0-or-later；解释器为官方 Python 3.13.16 Windows x64 嵌入式分发，PSF 许可。采用异步、持久只读 AFC 会话，不调用写入/删除媒体或开发调试服务；只有明确的配对按钮会发起新的信任流程。
- 安卓使用 [winmtp 0.3.2](https://github.com/daladim/winmtp)，发布源码提交 `a2680c1f7d348a24ddad7bf59a6d7eec755b60ce`，MIT。源码保留在 `mobile-usb/vendor/winmtp/`，修补 `Open().unwrap()`、静默终止的子节点枚举、无效时间值，以及设置只读设备访问。完整修改说明见其 `PATCHES.md`。
- 任务引擎、事务暂存、散列校验、成组冲突、清单对账、GUI 与自动导入配置由本项目实现；通过独立进程隔离驱动和 Python 依赖。WPD 的 windows 0.52 类型不进入主程序 windows 0.61.3 接口。
- 文件锁使用 fs2 0.4.3（MIT / Apache-2.0）；Rust 依赖由 `mobile-usb/Cargo.lock` 固定。Python 的 93 个上游包解析结果由 `resources/mobile/requirements-lock.txt` / JSON 固定版本、原 URL 和 SHA-256；AFC 专用运行环境省略未调用的 PyAV 及其另一份 FFmpeg DLL，实际分发 92 个包，不提供完整 pymobiledevice3 CLI。随包 Python 源文件、原始许可与元数据保留；通知索引见 `docs/fusion/USB-DEPENDENCIES.json`。
- 主协议原许可文件位于 `docs/fusion/LICENSE-pymobiledevice3-11.40.1.txt`、`LICENSE-winmtp-0.3.2.txt`、`LICENSE-Python-3.13.16.txt`，便携包的 `mobile/licenses/` 与 Python dist-info 同时保留。没有复制 iSyncLocal 的文件名/大小去重实现，没有采用会误列 USB 网卡的 mtp-rs CLI，也没有把 .NET MediaDevices 混为已使用依赖。
- 实际检查边界：本机无可用手机；真实执行 WPD / usbmux 枚举与不可用诊断，另做受控资源流、协议分帧、取消进程树、真实生成 MOV 标识读取和模拟 IPC 界面检查。未宣称真机或完整原生端到端通过。
