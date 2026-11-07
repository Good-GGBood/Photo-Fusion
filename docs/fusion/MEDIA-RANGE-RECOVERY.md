# 手机视频与实况尾段读取（Windows 0.51.0）

手机和网页读取 Photo Fusion 主图库的普通视频、安卓 JPEG 内嵌视频与苹果 JPG/HEIC 配对视频时，统一使用现有分享媒体读取器。支持完整读取、指定起止位置、从指定位置读到末尾，以及按长度读取文件末尾。请求超出资源范围时返回 HTTP 416 和资源总长度，播放器可以据此调整请求。多段范围请求继续明确拒绝；不声称新增多段响应。

响应保持原有授权检查和不缓存设置；安卓内嵌视频的范围从视频起点计算，不会读入前面的 JPEG。无效偏移不会暴露文件以外的数据。连接在开始或播放中关闭时，已打开的文件由响应正确释放。空的普通原片保持原来的读取行为，分享下载和空的内嵌视频保持原有严格检查。

苹果 Live Photo 通常由静态照片与配对视频组成。仅有 JPG/HEIC 时，无法从静态照片重建丢失的视频；需找到并导入原配套 MOV，再由现有资源标识及文件范围规则核对。此阶段不凭文件夹名称或同名视频伪造实况。

## 验证边界

旧版实际服务以生成的普通视频、安卓内嵌视频和模拟苹果配对资源复现尾段返回400、越界缺少总长度的问题。修复后的实际冻结 HTTP 服务覆盖完整文件、起止/开放/尾段范围、越界与无权限；固定 Django 运行时另测流关闭和空文件。共享相册密码、授权、图片和视频原有路径由独立的隔离服务回归。各计数与最终结果以同版 Verification.json 为准。

在用户授权的两张现有样本上仅做本地只读检查：安卓样本的内嵌视频与服务输出字节一致，并由本机 FFmpeg 实际解码视频帧；iPhone 静态图有配对标识，但同一文件夹未发现同名视频。原始照片、原始元数据、坐标和身份不随源码或便携包分发。最终新版运行与原样本的尾段响应是单独验证；手机播放器和实体机后台、其他厂商编码仍需继续验收。

## 来源

复用项目中已经随 LibrePhotos 适配器分发的分享媒体单段读取实现，没有引入新依赖或另一套图库。格式与范围行为参考 [Android Motion Photo](https://developer.android.com/media/platform/motion-photo-format)、[Apple 配对视频资源](https://developer.apple.com/documentation/photos/phassetresourcetype/pairedvideo)、[HTTP Range 规范](https://www.rfc-editor.org/rfc/rfc9110.html#name-range-requests)及 [Immich 元数据实现](https://github.com/immich-app/immich/blob/main/server/src/services/metadata.service.ts)；没有复制 Immich 代码，原有许可证继续保留。
