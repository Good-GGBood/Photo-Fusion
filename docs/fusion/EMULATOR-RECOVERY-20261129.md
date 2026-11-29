# Android 虚拟手机启动恢复（2026-11-29）

当前状态：等待用户手动重启 Windows，Android 启动与本轮手机验收尚未通过。桌面 0.66.0 产品代码、APK 0.6.27 和既有交付不变。

用户手动启动后的原测试实例运行十多分钟仍 ADB offline，42 个线程挂起且 CPU 时间约 1.36 秒。独立空 AVD 在相同 37.2.12 上复现。随后从 Google 官方 SDK 仓库取得 37.3.10 稳定版，核对发布者 SHA-1 和 ZIP CRC，独立解包，不覆盖原 SDK。新版默认拒绝 `-accel off`；其提供的 TCG 兼容开关仍导致 42 个线程挂起。关闭窗口/GPU/相机的对照也有 26 个挂起线程，未进入 Android。未把这些失败或更新模拟器本身写为手机验收通过。

官方包：`https://dl.google.com/android/repository/emulator-windows_x64-16970787.zip`，456,613,348 字节；SHA-1 `7599293267e61ce67423f87848ff8219da09258b`；实际 SHA-256 `d069eab462ea1da4a18e21b0887c4f95ea240ffba26a1760db056a6f1b0c0338`。解包 386 个文件，逻辑大小 1,130,059,487 字节。初次长路径解包失败后移至独立短路径并完整重解；旧 SDK、原设备镜像均保留。

[Google 更新记录](https://developer.android.com/studio/releases/emulator)列有 37.3.10 修复的 Windows 路径、启动及 netsim 等问题；这些记录支持更新对照，不证明本机挂起的唯一根因。

## 已授权并执行的系统调整

本机 Windows 10 Pro 19045，固件虚拟化及 SLAT 开启；Windows Hypervisor Platform 原为 Disabled，VirtualMachinePlatform 已 Enabled，`hypervisorlaunchtype` 原为 Off，运行中的 Windows 未启动 hypervisor。用户明确批准“允许启用，暂不重启”后：

- 启用 `HypervisorPlatform`（含所需依赖），使用 `-NoRestart`。
- 当前启动项的 `hypervisorlaunchtype` 改为 Auto。
- 事后确认组件为 Enabled、启动项为 Auto；没有执行重启或关闭 Windows 安全软件。现有系统仍需重启后才能验证硬件加速。

本轮没有清空、删除或转换原测试手机镜像；没有重建个人图库。独立新 AVD 只作空配置对照，所有挂起的本轮测试进程已按路径/父进程/参数核对后关闭。没有关闭共享 ADB 守护进程或操作其他安卓模拟器。

## 重启后的入口与判定

桌面“Photo Fusion 测试手机”快捷方式保留原入口，包装脚本改用已校验的 37.3.10，调用 `scripts/start-android-test-phone.ps1`。通用脚本接受 SDK、运行程序、AVD 配置目录、名称及数据目录；先运行实际 `-accel-check`。硬件加速未就绪就输出明确原因，不再启动已知会挂起的软件模式；就绪后以硬件加速、无快照加载启动原专用测试镜像。已在线/离线的同端口实例均不重复创建。

当前系统下实际 `-DiagnoseOnly` 返回 `acceleration_not_ready`，且没有创建 QEMU。重启后应依次核对：`-accel-check` 成功、专用 `emulator-5588` 由 offline 进入 device、`sys.boot_completed=1`、Android 桌面可操作，然后才继续 APK 与中英文共享检索验收。开启组件不等于这些项目已经通过。

本地详细日志和授权后的配置结果保留在 `work/emulator-recovery-20261129/`；公共工具包的重复 ZIP 可清理，当前运行工具及原镜像继续保留。
