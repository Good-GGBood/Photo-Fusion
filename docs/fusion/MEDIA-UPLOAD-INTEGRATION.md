# 0.25.0 上传媒体与原生解析整合

本轮完成手机上传后的原生媒体信息任务、实况配对和共享预览。电脑继续使用 Photo Fusion 主图库，Android 仍为既有 0.6.15；I06 整项保持进行中。

## 用户入口与行为

- 手机完成上传后，先按既有校验流程保存原片并入库，再自动排入“上传媒体信息与实况配对”任务。格式识别不等待 AI 模型下载或初始化。
- 电脑“智能图库 → 任务 → 修复上传媒体信息”可补处理上传目录中已有的记录。页面显示进度、错误与取消；不会在启动时擅自重扫全部个人原片。
- 安卓 JPEG 内嵌视频沿用原生 Motion Photo 解析；苹果图片和同名 MOV 沿用文件夹范围及经确认的 ContentIdentifier 配对。两种上传先后顺序均可处理，配对后时间线保留图片身份，MOV 成为伴随资源。
- 沿用原生 JPEG、LibRaw、FFmpeg 预览能力，使上传 RAW/HEIC 可通过共享接口显示；保留原始文件字节。当前旧版手机查看器能显示静态图，但没有实况播放入口，需后续 Android 版本补齐。
- 任务在原生服务中断时保留游标，恢复后续做；单个文件解析失败记入任务并继续后续文件。取消不禁用独立 AI 分析订阅。

## 实现与保护

复用 Lap v0.3.3 的 `AFile` 元数据解析、实况配对、RAW/图片/视频解码；抽取接受显式连接的配对核心，支持授权的非当前图库。现有本地扫描仍调用同一核心。兼容层复用固定 LibrePhotos 的持久任务及上传完成流程，通过本机认证桥调用原生功能，无新增解码库、模型、SDK 或第二份目录索引。

上传完成只提交任务；原生解析在 Python 文件操作独占锁释放后执行。原生侧核对可信配置、图库数据库、文件编号、版本指纹、排除条件和已批准上传目录；不能用请求传入任意路径索引其他原片。预览结果限制在原生缓存和大小上限内，媒体指令在 AI 初始化前分发。

窄列更新保留原照片 ID、收藏、评分历史、选片、旋转、说明、标签、人物和向量。拍摄时间继续沿用现有 Photo Fusion 本地墙上时间约定，本轮没有改变时区存储策略。配对也不会仅凭同一编号跨文件名误连。

## 实际验收

| 范围 | 实际结果与边界 |
| --- | --- |
| 原生代码与实际服务 | 正式 Rust 解析/配对/解码函数经认证 TCP 测试服务接入固定官方独立服务，14 项通过；含真实上传、分片 TCP 传输、两种苹果顺序、错误身份/版本拒绝、上传目录外原片拒绝、非当前图库、去重、原生进程和独立服务重启恢复。不是完整 Windows GUI 端到端。 |
| 实况资源 | 生成合法 JPEG/XMP/H.264/QuickTime，实际上传后检查 Motion Photo 偏移、苹果配对、增量删除独立 MOV、字节精确 HTTP 206、原始 SHA 不变。未使用实体手机导出的全套资源验收。 |
| 真正 RAW/HEIC 解码 | Canon CR2、Kodak KDC、HEIC 实际上传并由原生解码后返回 JPEG HTTP 200；非仅扩展名或元数据替代。样本不能代表所有相机、HDR、旋转、损坏格式。 |
| 队列与桌面控件 | 13 项实际 SQLite 队列检查通过（原生 RPC 有意替代以注入中断/竞态）；5 项 Vue/Pinia/主题操作通过（Tauri IPC 替代）；既有 JS 20 项、媒体 9 项、实况状态 4 项及 Vite 构建通过。 |
| 现有 Android APK | API30 模拟器实际运行 0.6.15，独立只读账号登录、缩略图时间线、文件名搜索、安卓实况静态大图打开通过。实况没有播放入口，明确未通过播放验收。 |
| 模拟器恢复 | 测试后恢复原加密连接凭据且字节一致；原 5 个数据库保留，4 个分连接库全部表值一致；旧库照片、相册、outbox 和上传队列一致。仅 legacy 库后台任务/同步游标/日志自然变化，新增隔离测试连接库保留。原连接 17 照片/1 视频/4 相册重新显示。 |

证据在本地 `work/integration-phase17/` 的 native-media-http、media-queue、media-control-ui、legacy-media、motion-state、android-emulator 报告。交付版编译、实际打开及个人主库只读对照，以同版本 Verification.json 为准。

## 来源与测试素材许可

- [Lap](https://github.com/julyx10/lap)：既有固定 GPL-3.0-or-later 原生实现，不升级运行版本。
- [LibrePhotos 固定提交](https://github.com/LibrePhotos/librephotos/tree/3735817d309579eb17cd2051f8c353197f62857c)：MIT 上传、任务与客户端契约。
- RAW QA 样本来自 [rawpy 固定提交的测试说明](https://github.com/letmaik/rawpy/blob/d050d8a1a061d84e8d4eb6bf3f68a22640aeade3/test/README.txt)，原始来源 rawsamples.ch，**CC BY-NC-SA 4.0**。仅保留在本机隔离非商业测试目录；不作为 MIT 素材，不将样本或其预览放入便携包/源码包。
- HEIC QA 样本来自 [libheif 固定提交](https://github.com/strukturag/libheif/tree/4b12fc8d6e0ee8b52f100ade37d2f179ce821aaa/examples)，保留 examples/COPYING 及仓库许可。本轮 work/ 下载目录与预览不额外打包；源码中原有 third_party/libheif 的 examples 和 fuzzing 测试源素材按原许可保留。没有新增 rawpy/libheif 运行依赖。各下载文件的提交、Git blob 和 SHA-256 记录在本机 public-samples-report.json。

后续 I06：Android 实况按钮和播放器、实体机相册资源选择/导出与备份、更多格式及旋转时间策略。I01/I02/I03/I05/I07 原清单剩余项不因本轮交付而勾选完成。
