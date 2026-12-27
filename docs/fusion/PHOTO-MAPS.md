# Photo Fusion 照片地图

适用于 Windows 0.67.2 和 Android 0.6.48 QA。两端默认使用本地地图。安卓可直接在相册里查看高德在线地图。高德原生 SDK 和电脑内嵌地图需要各自的密钥。请勿将密钥、证书私钥或照片发到聊天或提交到仓库。

## 手机

- 未登录时，进入「照片」或某个相册，点标题右侧的地图图标。Android 10 及以上读取拍摄地点需要照片位置权限。只读取已获准访问的媒体，不开启实时定位。可在手机设置中撤销权限。没有地点时会显示西湖示例区域，示例不代表你的当前位置。
- 已连接电脑时，从照片地图或相册地点页打开地图。电脑可关闭地图展示。服务器图库的标记取自可访问的地图接口，首次加载需要连接电脑。
- 在地图标题栏点「高德」。没有已授权的原生密钥时，直接在相册内打开[高德在线地图](https://lbs.amap.com/api/uri-api/guide/mobile-web/point)。初次打开显示杭州西湖示例。在线浏览需要联网，高德会收到请求的网络信息。点「选地点」后，列表仍由相册显示。点选实际地点才向高德传递那一个地点的经纬度，地点名称固定为「拍摄地点」。应用不发送照片、文件名、私有地点名称或照片编号。点「看照片」返回该地点对应的相册照片。按返回键关闭在线页。
- ARM 手机可点「原生版」或长按「高德」查看当前应用包名和签名证书 SHA-1。按[申请 Android Key 的说明](https://lbs.amap.com/api/android-sdk/guide/create-project/get-key)为该包名和证书申请密钥。QA 包名为 `local.photofusion.mobile.qa`。在手机内粘贴密钥并同意后，才会启动高德原生 SDK。之后点击「高德」直接进入原生版，长按可改用在线页。长按「高德」可更改或移除本机保存的密钥。
- 在高德平面地图右上角选择「离线城市」，按需下载或管理城市包。是否能下载、更新或使用取决于高德当前的服务及帐号权限。可以先下载一个城市，完全退出后断网再打开同一区域验证。即使已有底图，获取尚未同步的电脑照片仍需连接电脑。
- 地图使用高德 Android 3D 地图 SDK 10.1.700 的普通平面模式。点聚合数字放大，再点单个地点查看对应照片。SDK 只提供 ARM 库，x86 模拟器可使用本地地图和在线页。设备地图的地点标记在本次浏览中生成，关闭后不会写回照片。
- 进入高德后 SDK 可能处理坐标及设备、网络信息。应用不给高德提供照片文件和文件名。[高德隐私政策](https://lbs.amap.com/pages/privacy/)

## Windows

点击地图右下方「高德地图」。可选择在浏览器中打开单一地点或当前中心，或输入[高德 Web 端 JS API Key 和安全密钥](https://lbs.amap.com/api/javascript-api-v2/guide/abc/jscode)，打开内嵌在线平面地图。密钥仅保留在当前窗口内，可点击「清除密钥」。用自己的密钥进行本地测试，避免使用公共或生产服务的共享密钥。受限域名、离线、鉴权失败时，可随时返回离线地图。

Windows 使用 JS API 2.0。它不能加载 Android SDK 或手机离线城市包。高德网页在独立的受限 iframe 中运行，仅接收坐标、数量和临时序号，不接收原图、缩略图、照片名称、照片编号或账户口令。点击某一地点后返回相册查看照片。经纬度转换仅用于地图展示，不修改原图和元数据。

## 本地地图范围

内置浅色地图含全球和中国区域概览、杭州西湖附近街道。其他地区可移到目标区域，放大后点「下载周边离线地图」并再次确认。应用会按区域从 Protomaps 直连获取公开瓦片并保存到本地网页数据库，服务提供方可见请求所在区域和 IP。切勿把局部下载当作整省、全国或所有缩放级别的离线包。清除应用数据或浏览器存储会影响已下载区域。照片和离线底图分开保存。

## 实现与来源

- [官方 Android 示例](https://github.com/amapapi/Android_3D_Demo)、[高德 SDK 更新日志](https://lbs.amap.com/api/android-sdk/changelog/3d)、[离线地图接口](https://lbs.amap.com/api/android-sdk/guide/create-map/offline-map)。参考 [expo-gaode-map v2.2.45](https://github.com/TomWq/expo-gaode-map/tree/v2.2.45) 的依赖选择，采用独立 Kotlin 桥接，固定 Maven Central 合包 `com.amap.api:3dmap-location-search:10.1.700_loc6.5.1_sea9.7.4`。离线编译时可通过 `PHOTO_FUSION_AMAP_JAR` 指向已校验的官方 JAR。SHA-256 为 `d4768dba1b4b65415761f054d5babed5ec9df002c6fd7dd870acbfe1cabf12d4`。不在仓库中分发 JAR。
- [服务协议](https://lbs.amap.com/pages/terms/)与相关产品授权适用。使用 10.x 无法保证当前或未来的授权范围、价格和离线服务可用性。
- [gcoord 1.0.8](https://github.com/hujiulong/gcoord) 在 Windows 本地将 GPS 坐标转为高德地图显示坐标。安卓使用 SDK 的 CoordinateConverter。
- [Protomaps](https://docs.protomaps.com/basemaps/downloads) 20261226 区域摘录，© [OpenStreetMap 贡献者](https://www.openstreetmap.org/copyright)，ODbL。Leaflet 1.9.4，MarkerCluster 1.5.3，pmtiles 4.3.0，protomaps-leaflet 5.1.0。许可和校验值见 THIRD_PARTY_NOTICES.txt 及 mobile-client/apps/mobile/assets/maps/SOURCES.json。
