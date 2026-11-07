# Photo Fusion 的 USB 手机导入方案

调研日期：2026-10-20（Asia/Shanghai）。范围：为现有 Windows / Tauri / Rust / Vue 工程寻找可复用的 iPhone、安卓 USB 导入组件。沿用此前要求：原文件、实况资源、失败与漏项有明确记录。

## 建议选择

**iPhone 使用 pymobiledevice3 的 AFC 通道；安卓使用 Windows WPD/MTP 通道，原生 Rust 接入优先评估 winmtp，MediaDevices 作为备选。**

Immich 继续负责通过网络进行手机备份；USB 导入直接写入独立 Windows 原片目录，再交给 Photo Fusion 扫描。USB 导入不需要先经过 Immich 服务。

| 候选 | 版本与许可 | 适用性 | 本轮判断 |
| --- | --- | --- | --- |
| [pymobiledevice3](https://github.com/doronz88/pymobiledevice3) | 本轮最新 v11.40.1；GPL-3.0-or-later；研究提交 `d7fd10288b903703069e98d62fac3e165e0b3de9` | Windows / iPhone，设备发现、配对、AFC 目录与文件读取 | iPhone 首选底层组件；需要包装导入界面、队列、清单与校验 |
| [winmtp](https://github.com/daladim/winmtp) | crates.io 0.3.2；MIT；发布包源码提交 `a2680c1f7d348a24ddad7bf59a6d7eec755b60ce` | Windows 原生 WPD 的 Rust 封装，设备/目录枚举与文件流读取 | 更贴合 Photo Fusion 的 Rust 技术栈；本轮静态检查，尚未编译接入或实机传输 |
| [MediaDevices](https://github.com/Bassman2/MediaDevices) | NuGet 2.0.0；MIT；研究提交 `7d55d2002642a9b6e9c1a6cee42b2af9577ac81a` | Windows MTP/PTP/WPD 的 .NET 组件；仓库始于 2017 年，持续维护 | 成熟方向的备选；2.0 为重写版本，仍须针对设备回归。已在本机执行只读枚举 |
| [iSyncLocal](https://github.com/pashza/isynclocal) | v0.2.0；MIT；提交 `882e6722dfc7dc7a756f5671f6edb70f59346e09` | 现成 Windows iPhone USB 导入界面和 CLI，提供手动同步与插线观察模式 | 可试用或参考导入流程；项目较新、标注 Beta，不能直接当作完整性验收过的归档系统 |
| [mtp-rs](https://github.com/vdavid/mtp-rs) | 库 0.33.0 / CLI 0.9.1；MIT OR Apache-2.0；研究提交 `452e87bc4699a44bfb4f3f048f7a1fed73eed090` | Rust，跨平台，Windows 已有 WPD 后端 | 保留候选；本机 CLI 把 USB 网卡列入设备候选，默认设备选择需要加筛选，暂不直接采用为成品入口 |
| [linkdrop](https://github.com/joemunene-by/linkdrop) | MIT；主干提交 `dd3e5a1b499901f63f65916568946651226cae80` | Tauri/Rust + pymobiledevice3，具备照片列表与下载适配 | 有同技术栈参考价值；本轮核实最新 Release v0.6.0 实际资产仅 Linux 包，不能据 README 认定 Windows 安装包已发布 |
| [VeXArk](https://github.com/VeXEveryOne/VeXArk) | GPL-3.0-only；提交 `1e808772c4a8bacabb4b16d6af4ba1ac6610dfb0` | Windows 安卓备份工具，也在开发 iPhone USB 导入 | 范围大于当前照片导入需求；README 指定 iPhone 功能使用 v0.8.0-beta.4 预发布，暂不作为主依赖 |

## 已核对的关键源码

### iPhone：pymobiledevice3 / AFC

[官方安装文档](https://doronz88.github.io/pymobiledevice3/installation/)说明 Windows 通过 Apple Mobile Device Service 工作。[AFC 实现](https://github.com/doronz88/pymobiledevice3/blob/d7fd10288b903703069e98d62fac3e165e0b3de9/pymobiledevice3/services/afc.py)提供目录、文件信息与分块读取；可以按原文件读取设备允许访问的 Media 目录内容。

接入时保留 DCIM 相对路径和设备标识，复制照片、MOV、AAE 等实际存在的资源。原始字节流用于传输散列，写入 `.partial`，完成后回读校验再发布成正式文件；重连后重新枚举，不能仅凭旧会话句柄继续读。

基础 AFC 导入不等于 iOS 开发调试服务，不应为了导照片引入截图、定位模拟、镜像挂载或系统恢复等无关功能。用户仍需解锁设备并在设备上授权信任；Windows 需要兼容的 Apple 驱动/服务。

### 安卓：Windows WPD / winmtp

[Microsoft WPD API](https://learn.microsoft.com/en-us/windows/win32/wpd_sdk/wpd-application-programming-interface)支持与连接的便携设备交换数据。winmtp 0.3.2 源码中，`Provider::enumerate_devices` 调用系统 `GetDevices`；`Object::open_read_stream` 使用 `WPD_RESOURCE_DEFAULT` 与 `STGM_READ`，适合读取完整文件数据。

建议在专用工作线程创建 Provider 与 COM 对象，用任务消息向 Vue 界面报告进度。安卓设备选择“文件传输 / MTP”后，枚举可访问的 DCIM、Pictures、Movies 等目录；这条路线通常无需手机安装额外 App，也不要求 USB 调试。

winmtp 内部依赖 windows 0.52，而当前 Photo Fusion 使用 windows 0.61.3；Cargo 可以并存不同版本，但不能跨版本混传其 COM 类型。正式接入时应隔离在适配模块并进行实际构建验证。本轮未改 Cargo 依赖。

### iSyncLocal：可参考，但须补齐校验

本轮查看了 `afc_client.py`、`sync.py`、`naming.py` 和 `pyproject.toml`：

- 使用 pymobiledevice3 读取 DCIM 和分块下载，存在 HEIC、MOV、AAE 等扩展名处理。
- `plan_transfers` 主要根据目标文件名和字节长度跳过文件，没有完成源目标内容散列比较；部分文件 stat 失败后被排除出结果，正式接入须改成显式失败清单。
- 目标名根据文件修改时间添加前缀，再扁平存放；需要改为保留相对目录，并用资产关联确认实况配对，避免重名及照片/视频时间不同导致配对困难。
- 它固定 `pymobiledevice3>=9.33.1,<10`，不能直接把当前 11.x 当作无改动兼容替换。
- “恢复”主要是保留完成文件、重连后继续任务，不能理解为所有中断大文件均已实现按字节偏移续传。

因此建议复用成熟的协议组件，依据现有 Photo Fusion 界面实现导入任务；不直接把这个小项目的“同步完成”当作“手机资源完整归档”。

## 本机实际验证

原始日志保存在 `work/usb-import-research-2026-10-20/`。

1. 从项目正式 Release 下载 mtp-rs CLI 0.9.1 的 Windows x64 ZIP，核对随发行版发布的 SHA-256 一致：`F9303D9FE4C1813BA23B321A00ECE74AD464C234655DC7271CADF32F793C1352`。保留其 MIT / Apache 许可证。
2. `--version`、`--help` 与 `--json devices` 均退出 0；设备列表包含 `USB 10/100/1000 LAN`，匹配原因为 `opened_descriptor_scan`。这是本机的候选误识别现象，不代表整个 WPD 后端均不可用，也不能据此认定 USB 照片传输已验证。
3. 从 NuGet 下载 MediaDevices 2.0.0，确认包内声明 MIT、目标 .NET 8/9/10、依赖组为空，并保留许可证。在本机 PowerShell / .NET 10.0.11 中加载其 DLL，执行 `MediaDeviceManager.Instance.GetDevices()` 成功，返回 0 个设备。
4. 本轮未枚举到可用手机，没有读取手机照片，没有进行设备配对、安装驱动或打开 USB 调试。pymobiledevice3 与 winmtp 完成的是文档/源码检查，未完成本机传输验证。

这验证了候选工具在当前 Windows 上的基础可运行性与 WPD 枚举入口，没有验证任何真实手机的完整导入、速度、实况播放或中断恢复。

## 必须保留的能力边界

- USB 只能复制手机实际保留、且接口允许访问的资源。iCloud“优化储存空间”留下的预览不能代替未下载原片，云端资源需先取回或另走网络补导。
- DCIM 文件集合不等于整个手机相册数据库：相册成员、收藏、隐藏状态、编辑过程、厂商私有动态格式等，需要分别核对或旁车保存。
- 苹果实况检查照片与对应视频；安卓保留整个原文件，包括内嵌视频和附加元数据。预览生成或视频提取不得覆盖源副本。
- 文件散列相同只能说明比较的源目标字节相同。只有完整资源清单对账，才能说明所选、可访问范围没有漏项。
- 硬件/驱动不支持任意偏移读取时，可以回退到整文件重试；不能承诺所有设备均可断点续传。
- 同名文件不覆盖，不依靠文件名和大小认定重复；手机端只读，导入后的删除或空间清理另设明确操作。

## 接入后的用户流程

连接 USB → 选择手机与导入范围 → 选择电脑目录 → 选择项目或导入全部 → 显示进度与失败项 → 显示实况缺组件等检查结果 → 加入 Photo Fusion 图库。

后续可增加“连接这台手机时自动导入新增内容”，与手动导入共用同一套清单、重试、冲突处理与校验逻辑。

本轮交付为 USB 选型、固定版本源码研究与只读运行核查；没有改动桌面程序或引入运行依赖，因此没有新的 Photo Fusion 桌面构建。
