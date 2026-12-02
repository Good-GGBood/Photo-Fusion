# Android 0.6.27 ARM64 手机安装交付

本轮应用户要求，使用现有源码、工具链、依赖及构建缓存生成 ARM64 实体手机测试 APK；手机与 Windows 产品源码均未改动。编译源码快照：`5ce7b5994a1b035e3d1b42f28769fdea28a6e787`。应用名称 Photo Fusion Mobile QA，独立包名 `local.photofusion.mobile.qa`，沿用此前隔离 QA 证书。最低 Android API 24。内嵌运行代码，无需 Expo Go 或 Metro。

- 本地 APK：`C:\PhotoFusion\outputs\Photo-Fusion-Mobile-0.6.27-Android-arm64-QA.apk`。
- 桌面安装文件：`C:\Users\Example\Desktop\Photo Fusion 手机安装包-0.6.27.apk`，与交付 APK 为同一 NTFS 文件的硬链接。
- APK SHA-256：`091ce858de3574bdc60b503a876259f743f39698829ab2d8514da8a4d48b6a23`。
- 私有草稿：[手机安装包与校验资料](https://github.com/Good-GGBood/Photo-Fusion/releases)；全部附件的服务器摘要和实际完整正文均与本地字节一致。

签名、版本、包名、非 debuggable、ZIP CRC、真实 AArch64 ELF、内嵌代码与 384 份移动端生产源文件对应核对通过。未访问正式签名私钥，未封装密钥、DPAPI 或服务端凭据。未在实体手机安装运行，本轮不替代厂商后台/锁屏等验收；Windows 0.66.2 已有程序摘要保持。

## 保留 1000 张照片与打开位置

用户于 2026-12-02 明确要求暂不删除这 1000 张照片。1000 个原文件的大小与 SHA-256 全部匹配，共 164193107 字节；Default Library 中仍有 1000 条照片记录。照片未打入 APK，仍保留在电脑。除非用户后来明确授权，不得在清理中删除或移动它们及关联目录、图库和索引。保留标记位于原图目录同级 KEEP-COCO-1000.txt。

- 原图目录：`C:\PhotoFusion\work\project-github-recovery\repository\work\final-acceptance-20261128\coco-images`。
- 桌面“Photo Fusion 1000 张测试照片”打开原图目录。
- 桌面“Photo Fusion 0.66.2 测试相册”打开隔离 Windows 测试程序，选择 Default Library → 全部文件；相册为 COCO 2017 · 1000 public QA photos。

## 手机连接

把桌面的 APK 文件发送到 ARM64 安卓手机后点击安装。手机与电脑连接同一局域网，在电脑“设置 → 手机连接”开启并设置账号及授权图库，按电脑实际显示的地址填写。实体手机不使用 localhost、127.0.0.1 或模拟器专用地址 10.0.2.2。账号密码在应用中自行设置，不需要提交给开发对话。

完整证据见同名 JSON；更广历史配置、大图库与实体设备验收仍待补充，不能据此宣称整个项目已完成。

云端备份包含 56 份分卷和拼包工具等共 62 个附件，所有远端正文与本地字节一致。发布的拼包工具已实际运行，重建完整 APK 的每一字节及 SHA-256 均与原包一致；没有声称重新从云端下载过一个完整 APK。本地桌面的 APK 已是完整文件，无需拼包。云端验证后，仅删除本轮分卷暂存和重建副本，保留完整安装包、校验资料、所有照片及图库索引。
