# Photo Fusion 0.5.0 · 手机 USB 原片导入

这是 Windows x64 开发版的 USB 导入模块。iPhone 使用 pymobiledevice3 11.40.1 / AFC；安卓使用经过错误处理修补的 winmtp 0.3.2 / Windows WPD。配套网页与手机原片投递改用 LibrePhotos 方案。

## 使用

1. 保持整个便携目录完整，包括 `mobile/`、`models/`、`ffmpeg/` 和运行库，双击 `Photo Fusion.exe`。
2. 点击左侧“手机导入”。也可以从“整理中心 → 手机与网页 → 打开 USB 手机导入”进入。
3. USB 连接并解锁手机，然后点“刷新设备”。iPhone 需要 Apple Devices 或 iTunes 所带的 Apple Mobile Device Service；首次连接可点“信任 / 配对这台 iPhone”，并在手机上确认。安卓请选择“文件传输 / MTP”，无需为此打开 USB 调试。
4. 选择手机后浏览目录。iPhone 默认读取 `DCIM`；安卓先选择内部存储/存储卡，再进入 `DCIM`、`Pictures` 等文件夹。可以加入文件夹，也可以选择单张照片。选择照片时会一并枚举同目录、同组的 MOV、AAE、XMP/JSON 等已有资源。
5. 选择电脑上独立的原片目录，按需设定设备文件修改日期范围。未知修改日期的文件不会因此静默排除，但报告会说明无法确认传输期间是否变化。实况配套文件不受照片日期边界影响。
6. 可以“扫描清单”后勾选照片，也可以直接导入范围内全部文件。文件夹范围包含其中的所有可访问文件，不限于界面能预览的媒体类型。
7. 观察进度、传输明细与需要核对的项目。取消会结束独立 USB 进程及其 AFC 子进程；已发布的完整文件保留。失败/取消后使用“重新连接并重试此范围”，重新枚举设备并整文件读取。
8. 勾选“导入后加入当前图库”时，已校验文件的目录会加入 Photo Fusion 并安排索引；也可在任务结束后手动加入。若任务绑定的图库已被切换，文件仍保留在目标目录，图库更新错误会单独提示。

### 插线自动导入

默认关闭。选择指定手机、源目录与目标目录后，勾选并保存该手机的自动导入设置。每台手机独立保存，可从已保存设备列表关闭。

只有 Photo Fusion 运行时才会检测连接；使用周期枚举，设备响应也需要时间。自动导入按照已保存的文件夹范围执行，不使用本页临时勾选的照片或日期范围，不发起新的 iPhone 信任配对。每次任务重新连接和枚举，不复用断开后的旧设备对象。

为避免只凭名称、大小或时间漏掉同内容变化，当前自动检查也会读取所选范围的内容散列，再比较已保存文件；因此大图库的检查仍需要时间和 USB 流量。相同内容不会重复发布，新增或改变的内容会保存。实际手机的自动触发、速度与断线恢复仍需真机验收。

## 原片、冲突与完整性

- 从手机读取原文件字节，不转码，不改写照片 EXIF，不删除手机原件。安卓内嵌动态视频、XMP、厂商附加尾部均随整个原文件保留。
- 导入根目录按设备稳定标识分隔；原设备标识、原相对路径、字节长度、修改时间、传输状态及 SHA-256 记入报告。Windows 不允许的名字会进行可逆字符编码，原名保存在清单中。
- 先写 `.partial` 临时文件，一边读取手机流一边计算 SHA-256；核对声明的长度，再回读本地临时文件比较散列。源文件前后元数据变化、缺少长度、读取中断和回读不符均不会发布为成功文件。
- 已知设备修改时间会尽量保留到新文件的文件系统时间；无法保留时写入报告。既有相同内容文件的属性不被重写。
- 已存在的同名文件只有在内容散列相同且目标回读一致时才标为“内容相同”。发生不同内容冲突时，同组照片、MOV、AAE 一起保存到 `PhotoFusion-Versions/<任务编号>/` 下，保留原文件名和相对目录。
- 苹果实况会检查照片 MakerNote 的 Content Identifier，以及 MOV 的 `com.apple.quicktime.content.identifier`。缺组件、标识不一致、标识无法确认和视频元数据无法读取均列为待处理；不是看到同名 MOV 就宣告实况完整。
- 传输结束后重新枚举所选范围，对照清单；期间新增、移走或改变的资源会提示重新扫描。报告只对本次所选、可访问范围负责。

每次导入在目标设备目录的 `.photofusion-import/` 中保留 JSON 报告和 JSONL 发布记录。失败或被强制取消的临时内容可能保留在 `staging/<任务编号>/`，不会作为原照片加入图库。重试使用新任务整文件读取，当前不承诺按字节偏移续传；确认任务停止后，可手动清理该任务的暂存目录，保留报告和已发布文件。

## 不能把 USB 清单当成整部手机归档证明

接口看不到的资源无法凭空补齐。iCloud“优化储存空间”下未落地的原片、隐藏/锁定相册、部分私有资源、手机相册成员和编辑历史不保证能由 AFC / MTP 完整枚举。不可读项、零字节媒体和扫描失败单列；无法枚举的云端资源数量为未知，不显示虚假的完整成功。

可以先在手机取回原片，再使用 USB 或选定文件原片投递。USB 直接导入独立目录；如需网页访问，可在 LibrePhotos 管理员用户设置中将该目录设为扫描目录并扫描。标签、人脸等整理信息仍未自动双向同步。

当前未连接真实手机，未完成 iPhone/安卓原片传输、不同 iOS/安卓版本、USB 驱动、实际实况播放、插线自动触发及真机断线恢复验收。本机确认的是无设备诊断、独立进程运行、传输核心/协议适配的受控测试及界面组件检查；后两者使用模拟设备，不是完整原生端到端测试。

## 开发与来源

- `mobile-usb/`：独立 Rust USB 引擎、WPD 适配、核心与 Windows Job Object 测试。版本和 transitive crate 由 `Cargo.lock` 固定；winmtp 修改记录见 `vendor/winmtp/PATCHES.md`。
- `src-tauri/resources/mobile/afc_bridge.py`：只读 AFC 适配，一批导入共用可信会话，使用长度分帧传输原始字节。
- `src-tauri/src/t_usb.rs`：Tauri 任务、历史、取消、自动导入设置、后台检测及图库对接。
- `src-vite/src/fusion/UsbImport.vue`：设备、范围、任务、重试和报告界面。
- `src-tauri/resources/mobile/requirements-lock.{json,txt}`：Python 3.13.16 与 93 个上游分发包解析结果的固定版本、下载地址和散列。AFC 专用运行环境排除了未调用的 PyAV 录屏/编码包及其另一份 FFmpeg，实际分发 92 个包；不作为完整 pymobiledevice3 CLI 提供。`DEPENDENCIES.json` 记录随包组件和许可证文件所在位置。

源码包保留 Python 组件源码和原许可文件。若需要重新准备运行环境，使用 `python scripts/prepare-mobile-runtime.py`；脚本将校验官方解释器 SHA-256，并按固定散列安装依赖。完整桌面构建会先编译 USB 子程序。构建与测试需要 Windows C++ Build Tools、Rust 和现有 FFmpeg 资源：

```powershell
.\scripts\build-usb.ps1 -Mode test -ToolchainDir '你的Rust工具目录'
.\src-tauri\resources\mobile\python\python.exe -B .\mobile-usb\tests\test_afc_bridge.py
.\scripts\build-desktop.ps1 -ToolchainDir '你的Rust工具目录' -Bundle none
```

上游：[pymobiledevice3](https://github.com/doronz88/pymobiledevice3)（GPL-3.0-or-later）、[winmtp](https://github.com/daladim/winmtp)（MIT）、[Python](https://www.python.org/)（PSF）、[fs2](https://github.com/danburkert/fs2-rs)（MIT / Apache-2.0）。许可全文及 Python 包原始通知随 `mobile/licenses/` 和 `mobile/python/Lib/site-packages/` 分发。
