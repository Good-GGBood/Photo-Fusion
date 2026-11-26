# 0.64.0：SMB 共享断开与任务恢复

日期：2026-11-26。桌面 0.64.0，Android 保持 0.6.27。本轮由维护者直接推进，协作工作区未修改。

## 实际问题与修复

在现有 Windows SMB 服务上建立只供当前测试账号访问的临时共享，将生成目标放在 D 盘，通过 \\localhost\PhotoFusionQA_… 访问。实际连接记录为 SMB 3.1.1。复制所有权保存后撤下该共享，旧版把不可达路径当作不存在，回滚清掉计划和扫描屏障，任务进入 failed。重新建立共享后有 .part 残留，同一任务无法恢复；原片仍完整。

fusion_file_io.lexists 现在使用扩展路径 lstat，只把已确认的缺失返回为 false。Windows 网络错误继续上抛；普通缺失错误还需确认 UNC 共享根可访问。实际文件名大小写枚举同样保留不可用/权限错误。文件清理和目录回滚、清理统一使用这套检查，失联时不丢弃任务对暂存内容的所有权。恢复工作进程把此类 IO 错误记录为 needs_attention，继续保留计划与屏障，重连后处理同一回执。

没有新增依赖、下载模型、切换 Windows 长路径/安全策略、启动系统服务或修改其他共享。测试控制器只接受项目 work 中的生成 manifest，校验当前 SID、D 盘专用根的 marker、唯一名称、临时属性和路径；仅撤下/恢复这一个共享。原片和实际应用 profile 不用于写入测试。

## 证据

- 最终本地 C/D NTFS 与正常连接 SMB 分别运行七套现有文件/目录 journal 检查，各 97 项。两套各记录 112 个进程退出恢复场景，另含数据流变化保护与实际冻结 3.11 → 随包 3.13 恢复。相同检查在不同传输路径重做，不将其相加称为 194 种不同功能。
- 16 个实际共享撤下场景覆盖文件/目录复制中断、发布后/提交后中断、取消、外部内容保留、实际进程退出、共享源向本地移动、共享上的永久删除及冻结 3.11 子进程。恢复使用实际随包 3.13。每项记录原片/流、单一回执、元数据、屏障与临时归属；外部修改保持 needs_attention，成功或取消后清理自己的暂存。
- 公开的 0.63.0 适配文件逐份按旧包 manifest 校验后复制到隔离 work，用同一复制检查点复现 failed、计划/屏障丢失、临时副本残留。记录实际加载模块摘要；这只是旧适配器负例，不等于完整历史数据库升级矩阵。
- 实际冻结 HTTP、移动上传模块、Gallery/Viewer/FileManager 整页回归通过。Tauri IPC/scheme 和移动文件/传输仍有测试适配，不能替代完整原生界面/实体手机。
- Windows 标准全 LTO、独立 QA、随包文件 IO/通知/Range 与逐文件便携包校验通过；最终来源摘要和结果以 0.64.0-Verification.json 为准。

## 复跑

使用现有 PowerShell 7、Python、SMB 服务、原有依赖及运行时。先检查磁盘余量，由维护者在 D 盘创建一个全新空目录，名称为 PhotoFusionQA-SMB-YYYYMMDD-xxxxxxxx（末尾八位小写十六进制），并在当前项目 work 创建全新证据目录。不要复用历史任务的 manifest 或阶段号。

~~~powershell
# 下面两个路径必须是维护者刚准备的测试位置。
$manifest = Join-Path $PWD 'work/smb-new/share.json'
$backing = 'D:\PhotoFusionQA-SMB-20261126-1234abcd'
pwsh -NoProfile -File scripts/smb-test-share.ps1 -Action Prepare -ManifestPath $manifest -BackingRoot $backing
try {
    & 'C:/Program Files/Python312/python.exe' -B scripts/test-smb-disconnect.py --share-manifest $manifest --powershell '完整的现有pwsh.exe路径' --phase integration-phase120
} finally {
    pwsh -NoProfile -File scripts/smb-test-share.ps1 -Action Remove -ManifestPath $manifest
}
~~~

正常连接专项另外为共享内一个全新空子目录运行 test-cross-volume-acceptance.py，并保留控制器的 SMB connection 记录。UNC 字符串本身不能证明网络提供程序。控制器不删除底层测试文件；证据备份后由维护者按已核对的生成根清理。

## 仍未完成

本轮是同机 SMB 3.1.1 与单个临时共享撤下/恢复，未验证跨机器 NAS/第三方服务器、物理断网、服务器断电、长时间超时、网络认证变化及广泛硬件。原生 0.64.0 窗口可启动并读取空相册状态，自动点击仍报 coordinate input geometry is unavailable，完整原生操作继续待验。实体 Android、完整历史兼容、代表性自然图库/规模和广泛相机/硬件 codec 也继续保留；I01/I02/I03/I06/I07 不勾选整项完成。
