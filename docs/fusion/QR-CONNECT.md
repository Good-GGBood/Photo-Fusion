# 扫码连接电脑

适用版本为 Windows 0.67.1 和安卓 0.6.46。

1. 电脑打开「设置 → 手机连接」，开启「允许手机连接这台电脑」。使用当前局域网或电脑热点地址。仅本机模式下不显示二维码。
2. 手机连接同一网络，选择「我的 → 连接电脑 → 扫码连接」。对准电脑上的二维码，或点「从图片识别」选取电脑二维码截图。
3. 确认手机已显示目标电脑，输入电脑端创建的手机账号和密码。第一次登录请核对电脑和手机上的五组识别码，完全一致再确认。

网络地址变更后请重新扫码。自动查找和手动连接仍可用。二维码不会代替密码或开启远程访问。原片投递沿用独立的投递码。

## 实现和验证

电脑在本地用 [toqr 0.1.1](https://github.com/kitten/toqr) 生成黑白二维码。只编码局域网 HTTPS 地址和公开识别码。安卓使用 [ZXing Android Embedded 4.3.0](https://github.com/journeyapps/zxing-android-embedded) 和 [ZXing Core 3.5.3](https://github.com/zxing/zxing) 在本地识别。只接受 Photo Fusion 的 PF1 格式、私有 IPv4 和图库端口 8000。扫码后不会自动登录。身份与所选二维码不符时会停止登录。

安卓首次构建需从 Maven Central 获取这两个依赖。离线构建可通过 PHOTO_FUSION_QR_MAVEN 指定按 Maven 布局保存这两个文件的本地仓库，版本和 SHA-256 如下。

- zxing-android-embedded-4.3.0.aar  4ab03353127c34e55cbb80fbc9a34031decbcfb1ec5e8f991944d2d494621a33
- core-3.5.3.jar  8d8064c1636fdaef7189dd9055c7d59950a8940a12f2293956446ec3c109fd82

未对实体手机摄像头的对焦、弱光识别和不同品牌手机进行验收。
