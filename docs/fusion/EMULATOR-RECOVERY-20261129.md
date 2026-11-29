# Android 虚拟手机启动恢复（2026-11-29）

当前状态：用户手动重启后，Windows 硬件加速、原专用镜像启动和 Android 11 桌面检查已通过。桌面产品版本仍为 0.66.0，手机端源码版本仍为 0.6.27；手机功能验收另行记录，不以启动成功代替。

用户手动启动后的原测试实例运行十多分钟仍 ADB offline，42 个线程挂起且 CPU 时间约 1.36 秒。独立空 AVD 在相同 37.2.12 上复现。随后从 Google 官方 SDK 仓库取得 37.3.10 稳定版，核对发布者 SHA-1 和 ZIP CRC，独立解包，不覆盖原 SDK。新版默认拒绝 `-accel off`；其提供的 TCG 兼容开关仍导致 42 个线程挂起。关闭窗口/GPU/相机的对照也有 26 个挂起线程，未进入 Android。未把这些失败或更新模拟器本身写为手机验收通过。

官方包：`https://dl.google.com/android/repository/emulator-windows_x64-16970787.zip`，456,613,348 字节；SHA-1 `7599293267e61ce67423f87848ff8219da09258b`；实际 SHA-256 `d069eab462ea1da4a18e21b0887c4f95ea240ffba26a1760db056a6f1b0c0338`。解包 386 个文件，逻辑大小 1,130,059,487 字节。初次长路径解包失败后移至独立短路径并完整重解；旧 SDK、原设备镜像均保留。

[Google 更新记录](https://developer.android.com/studio/releases/emulator)列有 37.3.10 修复的 Windows 路径、启动及 netsim 等问题；这些记录支持更新对照，不证明本机挂起的唯一根因。

## 已授权并执行的系统调整

本机 Windows 10 Pro 19045，固件虚拟化及 SLAT 开启；Windows Hypervisor Platform 原为 Disabled，VirtualMachinePlatform 已 Enabled，`hypervisorlaunchtype` 原为 Off，运行中的 Windows 未启动 hypervisor。用户明确批准“允许启用，暂不重启”后：

- 启用 `HypervisorPlatform`（含所需依赖），使用 `-NoRestart`。
- 当前启动项的 `hypervisorlaunchtype` 改为 Auto。
- 事后确认组件为 Enabled、启动项为 Auto；没有自动重启或关闭 Windows 安全软件。用户随后手动重启，实际 `-accel-check` 返回成功，报告 `WHPX(10.0.19045) is installed and usable.`。

本轮没有清空、删除或转换原测试手机镜像；没有重建个人图库。独立新 AVD 只作空配置对照，所有挂起的本轮测试进程已按路径/父进程/参数核对后关闭。没有关闭共享 ADB 守护进程或操作其他安卓模拟器。

## 重启后的入口与判定

重启后的首次启动停在标题含“选择”的模拟器控制台窗口，QEMU 仅创建少量线程，未进入 Android。核对并关闭该专用实例后，改用 `scripts/start-android-test-phone.py`，以 `CREATE_NO_WINDOW` 和文件日志启动进程，保留实际 Android 图形窗口。没有向控制台发送键盘输入。

桌面“Photo Fusion 测试手机”快捷方式直接调用 `pythonw.exe` 和该脚本；`scripts/start-android-test-phone.ps1` 作为相同入口的包装器。参数显式指定 SDK、37.3.10 运行程序、AVD 配置目录、名称、原数据目录及独立日志目录。启动前运行实际 `-accel-check`；加速未就绪时不启动软件模式。就绪后以硬件加速、无快照加载启动原专用镜像。同端口在线/离线实例均不重复创建。

实际验证：`emulator-5588` 为 `device`，`sys.boot_completed=1`，Android 版本 11；通过 ADB 获取并查看实际桌面截图。重复调用入口后仍只有一个原镜像实例。诊断收据的 `seconds` 是就绪检查耗时，不是完整开机耗时。

原镜像没有安装手机客户端，因此复用既有 Android 缓存离线构建 x86_64 客户端。最终包包含当前 0.6.27 维护源码及本轮小屏搜索布局修复，345 个生产源码文件与主仓库逐字节对应；实际重新生成 JS bundle。使用本轮临时 QA 签名，未读取正式签名私钥；APK 的 ZIP CRC、包名、版本和签名核验后安装成功。最终 APK SHA-256 为 `e72cf3354dddd912420d13d23430d6bc21948fb338e777f4f56e5fb5d68782bf`，大小 59,381,888 字节。这是模拟器验收包，不替代正式 ARM 发布包。

实际登录、两条固定中英文语义查询、各前六个结果顺序、大图完整解码及进程重启保留见 [手机验收记录](ANDROID-EMULATOR-ACCEPTANCE-20261129.md)。首次中文大图的 401 与随后恢复均保留，未把缓存预览误写为完整载入。

本地详细日志和授权后的配置结果保留在 `work/emulator-recovery-20261129/`；公共工具包的重复 ZIP 可清理，当前运行工具及原镜像继续保留。
