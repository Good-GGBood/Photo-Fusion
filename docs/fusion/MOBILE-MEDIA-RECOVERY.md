# 普通照片和视频的连接恢复

Photo Fusion 0.27.0 / Android 0.6.17。主库和手机账号保持同一套；本阶段不增加播放器、SDK 或依赖。

普通照片首先显示已有缓存。加载失败时显示“重新载入”，通过现有 API 客户端更新临近过期的凭据并复核当前照片权限，再重新请求图片。失败会保留手动入口，不无限重试，不因为临时离线清空登录和备份队列。安全存储中的刷新完成后通知现有图片订阅者，避免一直使用旧令牌。

普通远程视频只为当前可见页创建播放器。播放前使用同一 API 鉴权和权限检查；播放期间固定该次请求凭据，后台刷新不会无故重建正在播放的视频。原生错误后可重新载入；后台释放播放器，返回时由“继续播放”恢复。错误和后台记录当前播放位置，重试时交给原生播放器定位。切图、关闭和未完成请求的迟到结果不能重新启动已离开的页面。

缓存图和本机照片的首次打开不依赖新增网络请求；重试需要电脑在线。无权限、隐藏、回收或已删除照片不会被重试当成有效媒体。连接地址或刷新凭据变化会使准备中的结果作废。

复用并改造固定 LibrePhotos 提交 3735817d309579eb17cd2051f8c353197f62857c 的 useAccessToken、串行 SecureStore、API transport、ZoomableImage 和 VideoSlide；保留 MIT 及依赖许可。按当前 Expo SDK57 Image headers/onError 和 VideoSource/statusChange/useVideoPlayer 接口实现，无依赖升级。来源：[LibrePhotos](https://github.com/LibrePhotos/librephotos/blob/3735817d309579eb17cd2051f8c353197f62857c/apps/mobile/src/hooks/use-access-token.ts)、[Expo Image](https://docs.expo.dev/versions/v57.0.0/sdk/image/)、[Expo Video](https://docs.expo.dev/versions/v57.0.0/sdk/video/)。

测试将组件中的替代原生模块、真实 API 客户端刷新、实际签名 APK/隔离服务/模拟器分别记录。最终结果以同版本 Verification.json 为准。实体机后台/锁屏、更多视频编码、相机实况原始资源和时间/旋转策略仍保留在整合清单。
