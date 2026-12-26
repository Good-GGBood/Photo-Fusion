# 来源、复用边界与许可

[加密传输组件与来源](docs/fusion/ENCRYPTED-TRANSFER.md)涵盖 rustls、cryptography、DPAPI 与 OkHttp。

## 0.66.9 Windows 私密相册

[私密相册](docs/fusion/PRIVATE-VAULT.md) 使用项目已锁定的 [ring 0.17.14](https://docs.rs/ring/0.17.14/ring/aead/struct.LessSafeKey.html) 提供 AES-256-GCM、系统随机源和 [PBKDF2](https://docs.rs/ring/0.17.14/ring/pbkdf2/index.html)，使用 [zeroize 1.8.2](https://docs.rs/zeroize/1.8.2/zeroize/) 清理部分敏感缓冲区。两者的许可与版权记录见 THIRD_PARTY_NOTICES.txt。密码派生参数参考 [OWASP 密码存储指南](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)。复用 rusqlite、image 与 BLAKE3。参考 [VeraCrypt](https://veracrypt.io/en/Command%20Line%20Usage%20for%20Windows.html) 的独立容器和锁定操作理念，PFV1 存储、会话及界面由本项目实现，未引入 VeraCrypt 代码、驱动或命令行调用。

## 0.53.0 三星 HEIC 动态照片

复用已包含的 [libheif 1.21.2](https://github.com/strukturag/libheif/tree/62f1b8c76ed4d8305071fdacbe74ef9717bacac5) 主图 XMP 与文件读取器 API，以及 `quick-xml`、`nom-exif`、`same-file` 的既有依赖。参考 [sm_motion_photo](https://github.com/g0ddest/sm_motion_photo) 的 HEIC 支持及固定提交 `e5f9d6b96d9f93e7dfd42dd06e4bd11077c84b59` 的测试样本；识别、边界检查和读取器适配由本项目实现，公开相机样本仅用于本机测试且不随包分发。许可证见 `THIRD_PARTY_NOTICES.txt` 与随包许可文件。

## 0.52.0 实况照片识别

针对 JPEG 元数据与内嵌视频，接入 `quick-xml` 0.38.4（MIT）解析 XMP 命名空间，`nom-exif` 3.8.0（MIT）解析限定范围的视频轨道，以及 `same-file` 1.0.6（MIT 选项）检查文件身份。对应许可证原文保存在 `docs/licenses/`。参考 [Android Motion Photo 格式](https://developer.android.com/media/platform/motion-photo-format) 和 [sm_motion_photo](https://github.com/g0ddest/sm_motion_photo)；公开相机测试文件只用于隔离验证，不随软件分发。识别器接入图库与缓存；结构验证不能代替完整播放验证。

记录日期：2026-10-29；当前开发版本 Photo Fusion 0.45.0 / Android 0.6.24。

## 0.45.0 共享搜索策略

复用已有原生 f32 排序、只读连接、图库修订及照片身份；移除手机服务独立 Python 余弦排序。Unicode 使用已锁定的 regex 1.12.3（MIT / Apache-2.0，https://docs.rs/regex/1.12.3/regex/ ），仅增加直接声明，无新增版本或模型下载。沿用固定 MIT LibrePhotos API 契约；核对上游官方搜索说明 https://docs.librephotos.com/docs/user-guide/search/ ，不直接覆盖固定上游。改造及验证边界见 SHARED-SEARCH-POLICY.md。

## 0.44.0 目录并发编辑与旧版恢复

继续沿用固定 MIT LibrePhotos `3735817d309579eb17cd2051f8c353197f62857c` 的文件/API 契约及既有 Photo Fusion 分组文件事务、OS 文件锁、SQLite 记录和原生解码器。核对固定上游 https://github.com/LibrePhotos/librephotos/blob/3735817d309579eb17cd2051f8c353197f62857c/apps/backend/api/photos/files.py 与 SQLite 官方隔离规则 https://www.sqlite.org/isolation.html 。复用已有版本/照片身份表，独立增加版本3目录快照、待移除目标的元数据/收藏集归属绑定和同一写事务复核；旧版43已提交清理、未提交可保留身份的移动继续恢复，缺少移除版本的旧任务恢复原文件后要求重新提交。没有新数据库、模型、任务队列或运行依赖；保留来源与版权。改造与验证范围见 FOLDER-CONFLICT-RECOVERY.md。

## 0.43.0 共享语义任务版本与恢复

继续复用固定 MIT LibrePhotos `3735817d309579eb17cd2051f8c353197f62857c` 的任务/手机 API 契约，既有 Photo Fusion ONNX 编码器、主库 `afiles.embeds`、同一 SQLite 队列与跨进程文件锁。本轮核对维护中的任务说明 https://github.com/LibrePhotos/librephotos/blob/dev/apps/docs/docs/user-guide/job-system.md 、SQLite 官方事务规则 https://www.sqlite.org/lang_transaction.html 及微软 FILE_BASIC_INFO https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-file_basic_info 。独立适配照片 incarnation、原片内容/显示方向、图像权重来源、取消和租约提交边界；不复制其他 AI 服务，不增加依赖、模型、索引或队列。旧索引来源明确标为保留历史结果。改动和实际验证范围见 SEMANTIC-JOB-RECOVERY.md；生成测试图不含第三方素材。

## 0.42.0 持久日期整理

复用固定 MIT LibrePhotos 文件契约、GPL Lap/Photo Fusion 原生元数据/时间/配对、现有文件回执/协调器和目录 IO；新 t_organize_sources.rs / fusion_organize.py 是同一任务的封存输入、日期目录与进度投影适配，不是第二套队列或索引。核对 https://github.com/LibrePhotos/librephotos/blob/3735817d309579eb17cd2051f8c353197f62857c/apps/backend/api/photos/files.py 、https://www.sqlite.org/lang_savepoint.html 和 https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-createdirectoryw 。保留来源/版权/许可，无运行依赖升级。Canon CR2 仅复用 work/integration-phase17/public-samples-report.json 记录的固定摘要与既有非商用 QA 来源，样本不随交付发布。实际边界见 docs/fusion/DATE-ORGANIZATION-JOURNAL.md。

## 0.41.0 文件夹持久复制

继续复用固定 MIT LibrePhotos 3735817d309579eb17cd2051f8c353197f62857c 的文件/冲突契约、GPL Lap/Photo Fusion 原生扫描/配对、既有目录 IO/CopyFileExW/协调锁及 SQLite journal；新 t_import_tree.rs / fusion_directory_copy.py 只适配完整目录复制和新编号入库，没有新队列、持久照片索引、AI模型或依赖。核对固定来源 https://github.com/LibrePhotos/librephotos/blob/3735817d309579eb17cd2051f8c353197f62857c/apps/backend/api/photos/files.py 、https://www.sqlite.org/lang_savepoint.html 和 https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-createdirectoryw 。保留既有许可证和版权；测试媒体仅在 work 生成/复用，不对个人原片写入。实际验证边界见 docs/fusion/DIRECTORY-COPY-JOURNAL.md。

## 0.40.0 剪贴板、网址与拖入导入

继续复用固定 MIT LibrePhotos `3735817d309579eb17cd2051f8c353197f62857c` 的文件契约/冲突设计，以及 GPL Lap/Photo Fusion 的剪贴板读取、reqwest 下载、MIME/文件头验证、原生元数据/实况配对和现有 journal/CopyFileExW/SQLite。新增 `t_import_sources.rs`、`importSourceBatches.js` 是本项目的持久输入适配；执行与回执仍在原任务中，没有第二份照片索引或模型。使用已打包 Rust 标准库的文件锁、时间和文件操作，Python 标准库 functools 缓存封存记录；无新增运行依赖或手机 SDK 改动。

本阶段核对 [固定 LibrePhotos 文件实现](https://github.com/LibrePhotos/librephotos/blob/3735817d309579eb17cd2051f8c353197f62857c/apps/backend/api/photos/files.py) 及 [tempfile TempDir 生命周期](https://docs.rs/tempfile/latest/tempfile/struct.TempDir.html)。采用已有持久 journal 和显式提交后清理，因为自动作用域删除无法保留待恢复输入；没有引入或复制 tempfile。保持原版权、许可证和来源；测试仅使用工作目录内生成/保留的媒体，具体边界见 docs/fusion/IMPORT-SOURCES-JOURNAL.md。

## 0.39.0 文件复制与选择文件导入

继续复用固定 MIT LibrePhotos `3735817d309579eb17cd2051f8c353197f62857c` 的文件分组/同名策略、GPL Lap/Photo Fusion 的原生元数据扫描、RAW/JPEG 与苹果实况配对、拼音键和目录表，以及已整合的持久 journal、Windows CopyFileExW 和 SQLite。2026-10-28 重新核对固定 GitHub 实现和官方系统/事务文档，现有组件适合当前 Rust/Tauri/Vue 与 Python 3.13.16 运行时，无需再引入另一套文件库、照片索引、模型或 SDK。新增 `t_copy_files.rs` 和 `fusion_copy_files.py` 为本项目适配；原版权和许可保留。实际采用与改造范围、生成资源验证及未完成项见 docs/fusion/COPY-IMPORT-JOURNAL.md。

参考：[LibrePhotos 固定文件实现](https://github.com/LibrePhotos/librephotos/blob/3735817d309579eb17cd2051f8c353197f62857c/apps/backend/api/photos/files.py)、[CopyFileExW](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-copyfileexw)、[SQLite 原子提交](https://www.sqlite.org/atomiccommit.html)。未下载新的照片素材；实际写入验证只使用工作目录内生成并保留的资源。

## 0.30.0 目录任务

复用已有共用文件 journal/OS lock/路由回执、固定 MIT LibrePhotos 3735817d309579eb17cd2051f8c353197f62857c 分组及同名策略、GPL Lap/Photo Fusion 目录表/缩略图/照片版本。新增 fusion_folder_io.py、fusion_local_folders.py 为本项目实现；目录复制沿用已有 CopyFileEx，目录元数据使用 Windows FileBasicInfo 和句柄身份校验，保持 PSF Python/SQLite 和原许可证。无新模型、解释器或依赖。仅 work/ 与 D:/PhotoFusion/work 的生成文件用于写入测试。来源和验证范围见 docs/fusion/LOCAL-FOLDER-JOURNAL.md；参考 https://learn.microsoft.com/en-us/windows/win32/fileio/moving-directories 和 https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-file_basic_info 。原 .29.1/.618 交付保留。

## 0.29.1 本地文件任务

复用既有 MIT LibrePhotos 固定提交 `3735817d309579eb17cd2051f8c353197f62857c` 分组/同名策略，以及 GPL Photo Fusion 的原生照片、目录、标签、向量、拼音排序和共享文件任务适配；原版权与许可保留。继续使用已经打包的 Python 3.13.16（PSF）与 SQLite，不新增解释器、模型或产品依赖。新增 fusion_local_files.py 是本项目的桌面本地执行适配，复用现有 journal/IO/OS lock；Tauri 通过 stdin 提交，公共 API 不能提交本地私有计划。参考 https://github.com/LibrePhotos/librephotos/blob/3735817d309579eb17cd2051f8c353197f62857c/apps/backend/api/photos/files.py 和 https://www.sqlite.org/atomiccommit.html 。没有下载新的照片素材，写入测试仅用 work/ 生成文件。原 .28/.618 交付保留。详见 docs/fusion/LOCAL-FILE-JOURNAL.md。

Windows 复制改用系统 Kernel32 CopyFileExW，并使用 FindFirstStreamW/FindNextStreamW 核对命名数据流，修复已复现的原始字节流复制漏掉 NTFS 附加流的问题；通过 Python 标准库 ctypes 调用系统接口，不下载或引入其他运行库。来源：https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-copyfileexw 、https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-findfirststreamw 。正文与附加流分别校验，保留原片至全部确认。

## 0.28.0 / Android 0.6.18 备份续传

复用固定 MIT LibrePhotos `3735817d309579eb17cd2051f8c353197f62857c` 的 ChunkedUpload、完成校验/导入、离线任务及 API 刷新，使用既有 Expo SDK57 分段文件读取和原生文件上传。参考 tus/tus-js-client 的确认偏移与恢复设计（https://tus.io/protocols/resumable-upload ，https://github.com/tus/tus-js-client ），未复制其代码或引入依赖，也不提供 TUS 协议。新增 fusion_upload_resume.py 和独立 OpenAPI 为本项目适配，实现账号/目标/原片校验范围、2 MiB 确认块、文件尾恢复及完成回执，原上传器仍持有唯一暂存和导入。修复既有队列漏掉未预先哈希的视频。无 SDK、模型或运行依赖升级，保留原许可证。仅生成视频与图片用于隔离测试，不分发 QA 原片。见 docs/fusion/MOBILE-BACKUP-RESUME.md。

## 0.26.0 / Android 0.6.16 实况播放器

继续复用 MIT LibrePhotos 固定提交 `3735817d309579eb17cd2051f8c353197f62857c` 的手机 VideoSlide/查看器/详情缓存/集合范围与媒体契约，适配已有 Expo SDK 57 / expo-video 57.0.4（MIT）的状态事件、结束回调及 Bearer headers，无新依赖和 SDK/模型升级。新增 LivePhotoSlide 组织显式播放、照片返回、错误重试和异步凭据边界；普通视频与实况共用原生解码。参考 https://docs.expo.dev/versions/v57.0.0/sdk/video/ ，保留原来源、版权和运行依赖许可清单。全部动态验证媒体为本机生成 JPEG/H.264/QuickTime，留在 work/，没有新下载素材。详情及验证边界见 docs/fusion/MOBILE-LIVE-PHOTO-VIEWER.md。

## 0.25.0 上传媒体、实况与预览

复用既有 Lap v0.3.3（GPL-3.0-or-later）的 AFile 元数据、文件夹实况配对、LibRaw/图片/FFmpeg 解码，抽取显式数据库连接核心并适配授权上传任务及缓存；沿用 MIT LibrePhotos 固定提交 `3735817d309579eb17cd2051f8c353197f62857c` 的上传与持久任务架构，不升级框架、模型或解码库。适配模块 fusion_media_jobs.py 和 t_cloud/media.rs 为本项目实现。来源、许可与实际验证边界见 docs/fusion/MEDIA-UPLOAD-INTEGRATION.md。

本机 QA 的 Canon/Kodak RAW 来自 rawpy 提交 `d050d8a1a061d84e8d4eb6bf3f68a22640aeade3` 测试目录，原说明明确 rawsamples.ch / CC BY-NC-SA 4.0，限本机隔离非商业验证，样本及其衍生预览不随交付分发；不将 rawpy 项目许可误套给图像。HEIC 来自 libheif 提交 `4b12fc8d6e0ee8b52f100ade37d2f179ce821aaa` examples，保留 examples/COPYING 和根许可；仅测试，无新增产品依赖。Git blob、SHA-256 与许可副本保留在 work/，源码包和便携包排除测试二进制素材。

人物整合复用 Lap v0.3.3 原有 SCRFD / MobileFaceNet、persons/faces 和 Chinese Whispers，改为固定图库、保留身份与手动归属、事务提交、统一任务与缓存权限。适配固定 MIT LibrePhotos 3735817d309579eb17cd2051f8c353197f62857c 的人物/人脸 API、手机查看器、outbox 与镜像。无新增运行依赖或 SDK/模型升级。实际范围与旧坐标边界见 docs/fusion/PEOPLE-INTEGRATION.md；公共领域 QA 仅用于隔离软件验证，来源和摘要保存在 scripts/prepare-people-fixture.py。原许可证和权重限制继续保留。

## 0.20.0 / Android 0.6.13 规则与事件

复用 Lap v0.3.3（GPL-3.0-or-later）的原始规则定义、Rust SQL 构建器、文件过滤器和已保存事件收藏集；手机和共享图库仅适配分页与展示，不另写规则计算器。沿用固定 MIT LibrePhotos 提交的 auto album 契约、SQLite/delta、FlashList、查看器和主题；参考 https://github.com/LibrePhotos/librephotos/blob/3735817d309579eb17cd2051f8c353197f62857c/apps/backend/api/models/album_auto.py 。修正普通 JPEG 编码误识别实况编号及旧错误编号连带隐藏问题，保留实际视频配对。为不同连接分开保存手机 SQLite 镜像和队列，沿用已存在的 @noble/hashes 2.0.1（MIT）计算连接文件名，不新增密码学实现。无新产品依赖、SDK 或模型。具体范围见 SMART-EVENT-INTEGRATION.md。

## 0.19.0 / Android 0.6.12 共用标签编辑

继续复用固定 MIT LibrePhotos commit 3735817d309579eb17cd2051f8c353197f62857c 的 api-client、标签按名称创建/沿用方式、手机 SQLite/outbox 和现有主题；写回 Lap v0.3.3（GPL-3.0）的 atags/afile_tags。增加照片与标签身份校验、原集合条件和事务回执。没有新增模型、第三方组件、SDK 或产品依赖。来源及许可沿用原清单，实际测试边界见 MOBILE-TAGS-INTEGRATION.md。

## 0.18.0 / Android 0.6.11 手机原片任务

复用 MIT LibrePhotos 固定提交 `3735817d309579eb17cd2051f8c353197f62857c` 的共享 API、SQLite/outbox/delta、查看器与任务 review，来源：https://github.com/LibrePhotos/librephotos/blob/3735817d309579eb17cd2051f8c353197f62857c/plans/mobile-v2/03-sync-engine.md 。增加原片契约、连接范围保护、稳定回执跟踪、离线任务和中英文面板，接用 0.17.0 原生文件服务。无新产品依赖、SDK 升级、后台补丁替换或第二份图库。许可和版权保留。验证边界见 MOBILE-FILE-OPERATIONS.md。

## 0.16.0 / Android 0.6.9 网络等待与恢复

- 沿用固定 LibrePhotos Mobile 的持久 outbox / job_queue / delta 和退避调度，未引入第二套自动重试库。
- 接入现有 React Native 0.86.3 / whatwg-fetch 3.6.20 的 AbortController → XHR.abort，以及 Expo SDK 57 / expo-file-system 57.0.7 的 UploadTask.cancelAsync、DownloadResumable.cancelAsync；复用其原生传输能力，不新增依赖或升级 SDK。来源：https://github.com/JakeChampion/fetch/blob/v3.6.20/fetch.js 和 https://docs.expo.dev/versions/v57.0.0/sdk/filesystem-legacy/ 。保留已打包的 MIT 来源与许可。
- 本项目适配 API 截止时间、上传无进展期限、网络中断时释放队列、重连等待旧任务、迟到进度抑制，以及凭据刷新临时失败时保留会话；仅针对当前手机原生传输验证，不宣称网页流式响应体同样受此截止时间保护。
- 实际范围和剩余项见 NETWORK-RECOVERY-INTEGRATION.md；整合清单其余项目保持原状态。

## 0.10.0 标签、回收与账号权限

- 继续复用固定 MIT LibrePhotos 1.4.0 / 提交 `3735817d309579eb17cd2051f8c353197f62857c` 的 tags、photosedit/hide、photosedit/setdeleted、outbox/delta API 契约及手机 UI；参考官方 `apps/mobile/README.md` 的先重放离线操作、再拉取增量约定。没有新增产品依赖或升级 Expo SDK。
- 新增共享 SQLite 软删除/隐藏状态和行版本触发器；桌面原生删除、手机操作、标签维护共用 Photo Fusion 实际文件与标签表。`fusion_mutations.py` 为本项目 GPL-3.0-or-later 适配，不复制第二份原片；回收保留元数据和原片，可还原。
- 沿用 Django/SimpleJWT，新增上传/编辑/删除独立授权、原生 nonce 限制账号管理、禁止旧账号/目录端点绕过主库配置。Vue 照片查看器和连接设置继承现有 daisyUI 主题；许可证和历史来源保留。
- 这是一批阶段实现；所有剩余项目及验证边界见 `docs/fusion/INTEGRATION-CHECKLIST.md`，未宣称 AI/人物/分享已全部完成。

## 0.9.0 电脑主图库与手机连接

- 复用同一固定 MIT LibrePhotos 1.4.0 的 Django 账号密码哈希、SimpleJWT、登录限流及原有分片/续传/校验上传；沿用 Tauri/Vue/daisyUI、SQLite、已有 MIT junction 组件，不增加产品依赖。
- 新增 `deployment/librephotos/fusion_host.py`、`fusion_catalog.py` 与原生本机连接管理，将共享 API 的照片/时间线/收藏/说明/目录相册/收藏集/标签及手机 delta sync 适配到 Photo Fusion 实际数据库。本机内部身份自动连接，手机账号与图库授权只在电脑设置；此版本取代下文早期版本的“双独立照片列表、桌面必须登录”流程。
- LibrePhotos 的 AI 分析数据仍是派生索引，未强制合并历史模型或重建用户数据库；高级功能不是全部改写。来源提交、版权与许可继续保留，详见 `docs/fusion/DESKTOP-HOST.md`。

## 0.8.0 原生智能图库与共享搜索

- 复用固定 MIT LibrePhotos 1.4.0 服务及官方提交 `3735817d309579eb17cd2051f8c353197f62857c` 的 API-client endpoint、media 与 schema 契约，在既有 Vue/Tauri/daisyUI 中整合常用页面与主搜索。沿用 Lap GPL-3.0-or-later 桌面代码和全部许可，无新增产品依赖；高级功能保留完整客户端入口。不是双数据库或历史模型向量强制合并，详见 `docs/fusion/NATIVE-LIBREPHOTOS.md`。

## 0.7.5 地点地图与页面视图记忆

- 复用固定 Lap v0.3.3 的 Leaflet 地图、聚合 Worker、Content 临时图集与现有网格，使用既有 Vue/Pinia/pinia-plugin-persistedstate 增加按页面隔离且只由主窗口写入的视图偏好存储；地点固定地图并精简工具栏，增加返回地图按钮与迟到查询失效处理。无新增产品依赖或媒体/数据库迁移，原作者、GPL-3.0-or-later 及其他许可保留；详见 `docs/fusion/LOCATION-VIEWS.md`。

## 0.7.4 资料库分类与查重角标生命周期

- 组合复用下方固定 Lap v0.3.3 的 Library、AlbumList、AlbumFolder，原有分类和目录查询共用资料库入口；新增只显示网格的相册视图，沿用 Content/GridView/Thumbnail 的检测结果缓存并按面板状态控制角标。无新增产品依赖、数据库迁移或媒体修改，保留来源及 GPL-3.0-or-later 许可；说明见 `docs/fusion/LIBRARY-LAYOUT.md`。

## 0.7.3 导航文案与页眉精简

- 复用既有 Lap 导航组件、ContextMenu、日期检索与选片状态能力，交换“相册/资料库”名称并精简两处页眉。库切换和管理迁入第二个图标右键菜单；无新增依赖、数据库迁移或媒体修改。原 GPL-3.0-or-later 来源及版权保留；说明见 `docs/fusion/SIDEBAR-CLEANUP.md`。

## 0.7.2 标签与智能相册统一入口

- 复用下方固定 Lap v0.3.3 GPL-3.0-or-later 底座的 Tag、SmartAlbumList、SmartAlbumEdit 及既有 Rust 规则查询；新增统一导航、组合面板、从所选标签创建规则相册和键盘切换。未新增框架、产品依赖或重建标签数据；来源及作者许可保留。具体流程、兼容方式和测试范围见 `docs/fusion/TAG-SMART-ALBUMS.md`。

## 0.7.0 桌面内完整 LibrePhotos 客户端

- 实际复用官方 LibrePhotos 1.4.0 前端、API、SQLite、后台服务，统一桌面内账号/目录/任务入口，通过 Tauri 2.10.3 child WebView 嵌入完整客户端，并桥接桌面主题。不再要求用户从外部浏览器注册和管理。`deployment/librephotos/client-preferences.js` 与 `.css` 将内部客户端固定显示为收藏模式、隐藏评分模式控件与赞助入口，保留原评分元数据；前端 HTML 注入哈希记录在 PHOTO-FUSION-COMPAT.json。
- 采用官方 MIT monorepo 提交 `3735817d309579eb17cd2051f8c353197f62857c` 的接口契约和会话 Cookie 约定。Windows 上传采用 libvips 维护者在 https://github.com/libvips/pyvips/issues/249 提供的关闭操作缓存方案；兼容适配位于 `deployment/librephotos/`，通过 Django 设置扩展运行；官方 EXE 字节不修改。
- 补充固定 BSD-2-Clause ImageHash 4.3.2，来源 https://github.com/JohannesBuchner/imagehash ，wheel 由 PyPI 元数据 SHA-256 校验，许可见 `docs/fusion/LICENSE-imagehash.txt`，运行目录记录完整哈希。
- 同时补充 BSD-3-Clause SciPy 1.17.1 的 fftpack 包（与官方运行库版本一致），固定 wheel SHA-256 `d30e57c72013c2a4fe441c2fcb8e77b14e152ad48b5464858e07e2ad9fbfceff`，仅补其遗漏模块并保留原冻结 FFT 实现和许可。`nuitka` 冻结包的搜索路径仅增加此已打包模块目录。
- 目录入口采用 https://github.com/tesuji/junction 的 MIT junction 2.1.0，提交 `cdb1474a2e94d5b195689040434b36bb7cd81a17`，锁定于 Cargo.lock；许可见 `docs/fusion/LICENSE-junction.txt`。
- 账号、照片目录、原有本地索引及元数据保留；桌面内部客户端与手机共用 LibrePhotos 数据，本地标签/收藏集未自动双向合并。实际检查和边界见 `docs/fusion/DESKTOP-INTEGRATION.md` 与 `DESKTOP-VERIFICATION.md`。

## Lap：实际源码底座

- https://github.com/julyx10/lap
- 起点：`v0.3.3`，提交 `f3e3de76347929507f15d03de10c415dd987c3e4`。
- 工作目录保留上游 Git 起点、许可证及作者信息；源码 ZIP 不含 Git 元数据，已包含原生子模块源码。主要新增代码见 `src-vite/src/fusion`、`src-tauri/src/t_fusion.rs`。
- 原项目 GPL-3.0-or-later，本整合扩展同样采用 GPL-3.0-or-later。

## TagStudio：组织模型参考

- https://github.com/TagStudioDev/TagStudio
- 研究提交：`b73fede0370791aaceae3fefafd9571301e8f423`。
- 参考现有文件夹之上的管理库、多上级标签、别名和自定义字段概念。未拷贝 Qt/Python 界面或 ORM 代码；在 Lap 的 Vue/Rust/SQLite 技术栈中实现。
- 其代码逐文件许可，部分核心代码迁移 MIT，Qt 界面保留 GPL-3.0。不能把整个 TagStudio 视为 MIT。

## LibrePhotos：时间事件分组移植

- https://github.com/LibrePhotos/librephotos
- 研究提交：`eda01cbfb4e55380f25c0075f6851e02931cb629`。
- `src-vite/src/fusion/core.mjs` 的 `groupEvents` 依据 `apps/backend/api/albums/auto_albums.py` 中 `_group_photos` 的排序与相邻时间差分组方式改写为 JavaScript，并增加输入检查、去重、命名及 UI 参数。
- 最初仅移植时间分组；0.6.0 另行引入官方独立服务，范围见下一节。
- 上游为 MIT；原始版权及许可全文保存在 `docs/fusion/LICENSE-LibrePhotos.txt`，随代码保留。

## LibrePhotos：Windows 配套服务和手机二开源码

- 官方仓库：https://github.com/LibrePhotos/librephotos ，MIT，版权和完整许可在 `docs/fusion/LICENSE-LibrePhotos.txt`、运行组件及 `mobile-client/LICENSE` 中保留。
- Windows 独立组件：官方稳定版 1.4.0（2026-10-17），不修改官方二进制。附件 `librephotos-1.4.0-windows-x64.zip` 为 450036585 字节，SHA-256 `e39f1de4da09c38ad7e623825f35179dc5e30ba1587aca6908942c27b65f33f7`，与官方 SHA256SUMS/GitHub 附件摘要一致。构建提交由运行 API 返回 `c480ce5`。
- 官方 Windows 包包含网页、Django 编译服务、SQLite、队列和机器学习 sidecar，随便携包整体保留所有上游许可。`scripts/prepare-librephotos.py` 固定版本、验证 SHA-256/CRC 并准备资源。运行数据与程序目录分开，不要求用户安装 Docker/WSL、Python 或数据库服务器。
- 手机源码来自同仓库官方 `apps/mobile`，固定提交 `3735817d309579eb17cd2051f8c353197f62857c`；完整可编辑 monorepo 在 `mobile-client/`。原始 codeload ZIP SHA-256 `1f7be5f445984ca47e7dc463da57ed7156aff82da4302487337563ef458f8d01`，元数据见 `mobile-client/PHOTO-FUSION-UPSTREAM.json`。上游 Mobile 尚未正式发布，没有把 Expo Go、源码或旧客户端下载入口称为正式安装包。
- 改造：保留上游登录、浏览、离线数据库与备份代码；新增独立选定原始文件投递路由，使用 Expo DocumentPicker/FileSystem、noble SHA-256 和 Zod。手机全文件散列/上传；接收器复用既有 Rust 完整性引擎，桌面加入绑定图库并排队索引。Android/iOS 使用独立标识 `local.photofusion.mobile`，不冒充上游正式客户端。
- 桌面使用已验证端点：健康/版本/首次设置、JWT 登录、管理员用户扫描和上传目录设置、扫描任务提交。账号令牌只留在窗口内存；投递码只在本地配置和手机安全存储保存。两个图库共享媒体文件，元数据仍各自管理。
- 原片投递是本项目 GPL-3.0-or-later 的服务端/桌面扩展；手机新增 TS 代码随 Mobile fork 采用 MIT（参照 `mobile-client/LICENSE`）。未修改其它上游应用代码。手机依赖由 root package-lock 固定；noble/hashes 2.0.1 为 MIT，Expo 模块 MIT，许可随依赖安装保留。

## 已退役的旧服务记录

旧 0.5.1 服务已停止，数据库先做可读取的自定义格式备份；数据卷、上传原件和账号数据库均保留。历史 Compose/恢复脚本在 `deployment/history/immich-0.5.1/`，历史验证和研究在 `docs/fusion/history/0.5.1/`。原 AGPL 许可仍保留于 `docs/fusion/LICENSE-Immich.txt`；历史内容不属于 0.6.0 当前部署要求。未删除数据或卸载全机虚拟化工具。

## AI 与媒体依赖

上游代码许可不替代模型权重、编解码器与原生依赖的许可。桌面包包含 Lap 使用的 CLIP/InsightFace 权重及 FFmpeg 组件，保留对应许可记录。InsightFace buffalo_s 预训练权重限定非商业研究用途；商业分发应替换为获授权的模型或另行取得授权。验证使用生成的测试图片和视频，没有读取个人照片，也未启动云服务。

## Windows 桌面构建记录

- 产品版本：Photo Fusion 0.6.0；目标平台 `x86_64-pc-windows-msvc`。

0.4.1 在现有 Lap 界面基础上移除评分功能和“关于”页的 GitHub 点赞入口，没有新增第三方依赖。Lap 的 GPL 许可证、来源记录及第三方版权说明仍随源码和便携包保留。
- 工具链：Rust 1.99.1、Node.js 24.20.0、Tauri CLI 2.12.3、Visual Studio 2022 MSVC 14.44、NASM 3.02。
- LibRaw：`b860248a89d9082b8e0a1e202e516f46af9adb29`。
- libde265：`3cd9fbf15ae30edafa22a29fdd8a89355ad52ad0`。
- libheif：`62f1b8c76ed4d8305071fdacbe74ef9717bacac5`。
- libjpeg-turbo：`9217719d3a58633923b096af4c1d50d304768a64`。
- FFmpeg/FFprobe：Lap 的 `lap-binaries` 项目 `ffmpeg-8.1` 发布；下载脚本及第三方许可随源码保留。
- 便携包随附 `manifest.json`，记录实际分发文件的大小和 SHA-256，DLL 已复制为真实文件而非构建机上的符号链接。

## 磁盘照片发现

0.4.0 搜索引擎直接使用 ripgrep 仓库的 `ignore =0.4.33`（https://github.com/BurntSushi/ripgrep/tree/master/crates/ignore），以及其 `globset 0.4.20` 依赖，均选择 MIT 许可；版权为 Andrew Gallant。许可全文保留于 `docs/fusion/LICENSE-ignore.txt` 和 `LICENSE-globset.txt`，随便携包分发。

整合前查阅 sharkdp/fd 的 `src/walk.rs`（https://github.com/sharkdp/fd/blob/master/src/walk.rs），采用同一个 `WalkBuilder::build_parallel` 遍历组件和有界通道输出方式；未复制 fd 的 CLI 或批处理实现。相册扫描关闭 VCS/ignore 过滤，加入照片特定的目录策略、增量结果、取消及稳定媒体编号。原有相册索引继续使用 `walkdir 2.5.0`（https://github.com/BurntSushi/walkdir，MIT / Unlicense）。

Windows 磁盘列表通过系统 GetLogicalDrives / GetDriveTypeW 以及 FindFirstVolumeW / GetVolumePathNamesForVolumeNameW 获得，包含网络映射盘、光驱、内存盘及目录挂载点；不依赖管理员权限或外部搜索服务。

搜索照片墙与大图复用 Lap 的 `Image.vue` 查看器以及 `t_image`、`t_libraw`、`t_video` 解码实现。新增图库/搜索任务范围内的媒体 URL、未入库预览、懒加载缩略图及跨页切图；组件延续 GPL-3.0-or-later 许可，无新增查看器依赖。

## 0.5.0 USB 手机导入（2026-10-20）

- iPhone 直接使用 [pymobiledevice3 11.40.1](https://github.com/doronz88/pymobiledevice3) 的 usbmux、Lockdown 与 AFC API，GPL-3.0-or-later；解释器为官方 Python 3.13.16 Windows x64 嵌入式分发，PSF 许可。采用异步、持久只读 AFC 会话，不调用写入/删除媒体或开发调试服务；只有明确的配对按钮会发起新的信任流程。
- 安卓使用 [winmtp 0.3.2](https://github.com/daladim/winmtp)，发布源码提交 `a2680c1f7d348a24ddad7bf59a6d7eec755b60ce`，MIT。源码保留在 `mobile-usb/vendor/winmtp/`，修补 `Open().unwrap()`、静默终止的子节点枚举、无效时间值，以及设置只读设备访问。完整修改说明见其 `PATCHES.md`。
- 任务引擎、事务暂存、散列校验、成组冲突、清单对账、GUI 与自动导入配置由本项目实现；通过独立进程隔离驱动和 Python 依赖。WPD 的 windows 0.52 类型不进入主程序 windows 0.61.3 接口。
- 文件锁使用 fs2 0.4.3（MIT / Apache-2.0）；Rust 依赖由 `mobile-usb/Cargo.lock` 固定。Python 的 93 个上游包解析结果由 `resources/mobile/requirements-lock.txt` / JSON 固定版本、原 URL 和 SHA-256；AFC 专用运行环境省略未调用的 PyAV 及其另一份 FFmpeg DLL，实际分发 92 个包，不提供完整 pymobiledevice3 CLI。随包 Python 源文件、原始许可与元数据保留；通知索引见 `docs/fusion/USB-DEPENDENCIES.json`。
- 主协议原许可文件位于 `docs/fusion/LICENSE-pymobiledevice3-11.40.1.txt`、`LICENSE-winmtp-0.3.2.txt`、`LICENSE-Python-3.13.16.txt`，便携包的 `mobile/licenses/` 与 Python dist-info 同时保留。没有复制 iSyncLocal 的文件名/大小去重实现，没有采用会误列 USB 网卡的 mtp-rs CLI，也没有把 .NET MediaDevices 混为已使用依赖。
- 实际检查边界：本机无可用手机；真实执行 WPD / usbmux 枚举与不可用诊断，另做受控资源流、协议分帧、取消进程树、真实生成 MOV 标识读取和模拟 IPC 界面检查。未宣称真机或完整原生端到端通过。

## 0.6.1 安卓应用（2026-10-21）

- 继续使用官方 LibrePhotos monorepo 的 Mobile 应用，固定提交 `3735817d309579eb17cd2051f8c353197f62857c`，MIT 许可；未回退到已归档的旧 React Native 手机项目。
- 保留 Expo SDK 57 / React Native 0.86.3 及根 npm lockfile。原生 Android 项目由官方 Expo prebuild 模板生成，使用 Google Android SDK、NDK、CMake 和官方 Gradle wrapper 进行本地编译。
- 本项目增加中文首次使用页、原片投递页与缩略图、服务身份检查、固定本地签名配置，并移除手机端评分入口。上游账户、相册、搜索和备份代码保留。
- 应用内“开源许可”展示锁定依赖的来源与许可全文；生成脚本为 `scripts/collect-android-licenses.mjs`，依赖清单与文本为手机源码中的 `licenses.generated.json`。私钥与 DPAPI 密码文件不进入源码包、APK 或验证报告。
- 复用上游 `recent` / `notimestamp` 筛选网格，首页提供全部照片及无拍摄日期入口，保持真实日期为空；原片接收状态空响应的查询重试为本项目实现，禁止自动重放 POST。
- 验证范围与真实安卓模拟器操作记录见 `docs/fusion/ANDROID-VERIFICATION.md`；模拟器和真机验证分别记录。

## 0.6.2 安卓中文默认与双语切换（2026-10-21）

- 复用已有 i18next 26.3.6 / react-i18next 17.0.11，不新增依赖或联网翻译服务。
- 中文术语来源为固定上游提交中的 `apps/frontend/src/locales/zh_Hans/translation.json`，79 个移动端词条保留上游对应译文，其余由本分支补译或按移动端语义调整；上游 MIT 版权说明保留。原网页翻译文件不修改。
- 移动端完整中文资源与英文资源同时打包，默认简体中文，仅展示实际已提供资源的两种语言。使用已有 Expo SecureStore 保存偏好，启动先恢复语言，再挂载界面。
- 欢迎页、登录、照片筛选、设置、同步状态、原片传输与开源许可等界面统一接入语言资源；文件名、用户数据、服务器诊断、技术日志和许可证原文不自动翻译。
- 交付版本 0.6.2 / Android versionCode 602，沿用已有签名、包名及数据。验证说明见 `docs/fusion/ANDROID-LANGUAGES.md`。

## 0.7.1 桌面登录编号兼容（2026-10-22）

- 复用固定 LibrePhotos 源码提交 `3735817d309579eb17cd2051f8c353197f62857c` 中 `packages/api-client/src/transport/jwt.ts` 的兼容规则，在原生 Rust 会话中同时读取文本和数字账号编号；MIT 上游来源、通知保留，无新增产品依赖。详见 `docs/fusion/LOGIN-COMPAT.md`。

## 0.6.3 桌面整理中心主题统一（2026-10-21）

- 复用相册已有的 [daisyUI 5.5.19](https://github.com/saadeghi/daisyui)（MIT）和 Tailwind CSS 4.2.2（MIT），没有增加 UI 框架或升级锁定依赖。原有第三方通知和许可证保留。
- 参照官方 [语义颜色](https://daisyui.com/docs/colors/) 与 [主题继承](https://daisyui.com/docs/themes/) 文档，三个整理页面直接使用现有按钮、表单、复选框类及 `--color-*`、`--radius-box` 变量。移除局部固定深色调色板、独立字体和固定圆角；页面随主窗口 `data-theme` 更新，不另存主题，也不重建页面。
- 本项目实现共享的 `workspace.css`、紧凑页面布局、主题状态提示及保留桌面标题栏的覆盖层。整理和连接业务逻辑保持现有实现。验证范围见 `docs/fusion/ORGANIZE-THEMES.md`。

## 0.6.3 Android 电脑主图库连接与备份恢复

- 复用固定 MIT LibrePhotos Mobile 的 Expo SDK 57、SQLite durable job/upload queues、原片上传及 expo-network 网络事件；原提交仍为 `3735817d309579eb17cd2051f8c353197f62857c`，无新增依赖或锁定 SDK 升级。
- 本分支修正离线冷启动后第一个可用网络没有触发恢复的初始状态，恢复连接时唤醒 pending 网络任务但保留失败次数及终态错误；完成数量按选定资源去重统计。首次使用及中文/英文登录指引统一到电脑“设置→手机连接”，账号无需网页注册。
- 相关回归使用真实 SQLite 和生成文件；Android Emulator 与实体手机单独记录。没有把完整文件重试称为逐字节续传，后者仍在整合清单中。

## 0.6.4 Android 后台与 0.11.0 共享媒体/地点

- 继续使用固定 LibrePhotos Mobile、Expo SDK 57 与 expo-background-task 57.0.19（MIT），不升级 SDK 或新增产品依赖。复用官方 TaskManager 全局 defineTask 和 WorkManager 队列；入口提前注册，后台恢复持久服务器地址，前台协作让步在后台不再等待暂停的 JS timer。
- expo-background-task 的 getWorkerInfo 对保留已完成祖先的 APPEND 链优先选择 RUNNING/ENQUEUED，防止恢复任务自行取消。补丁原始/结果 SHA-256、版本和位置记入 mobile-client/patches/expo-background-task-57.0.19.json，应用器严格校验未知源码并拒绝覆盖。保留原 MIT 许可。Android autolinking 将该模块从源码构建，APK DEX 中核对本分支标记，避免补丁被预编译 AAR 忽略。
- 官方文档：https://docs.expo.dev/versions/v57.0.0/sdk/task-manager/ 、https://docs.expo.dev/modules/autolinking/ 、https://docs.expo.dev/guides/prebuilt-expo-modules/ 。相关上游问题：https://github.com/expo/expo/issues/44581 。
- 媒体分类直接导出现有 Lap/Photo Fusion 原生 Rust 类型及扩展名；视频元数据和缩略图复用已分发的 FFprobe/FFmpeg 8.1。地方相册与地图复用主库原有 GPS/行政区信息，接口形状来自固定 MIT LibrePhotos packages/api-client；没有再建立一套照片扫描目录或引入在线地理编码服务。


## 0.12.0 共享本地 AI

- 沿用 Lap v0.3.3 原生 ONNX 引擎、模型和向量存储（GPL-3.0-or-later），及固定 LibrePhotos 1.4.0 上传校验/去重、设备时间解析、MIT Job/Search 手机 schema；上游提交仍为 3735817d309579eb17cd2051f8c353197f62857c。无新增产品依赖、模型下载或框架升级。
- 本项目实现带凭据的本机帧桥及可恢复 SQLite 任务队列，推理复用桌面现有 AiState，直接写 afiles.embeds；语义检索不再回退到旧 LibrePhotos Photo/index。原有许可证与通知保留。
- 参考官方 Tokio framing 文档 https://tokio.rs/tokio/tutorial/framing 、固定上游 packages/api-client/src/schemas/jobs.ts 和 search.ts，以及 https://docs.librephotos.com/docs/user-guide/job-system/ 。具体实现和实际验收范围见 SHARED-AI-INTEGRATION.md。

- Android 0.6.5 在同一固定上游 API 客户端中兼容服务实际返回的两种严格 schema，修正原搜索页固定传普通搜索参数导致语义响应报错；复用现有 React Query 用户偏好、主题及中英文资源，新增手机端搜索方式切换。不升级依赖，保留 MIT 来源。


## 0.13.0 / Android 0.6.6 共享地图及查看器

- 继续使用固定 LibrePhotos API 契约和原生 Photo Fusion/Lap 地图、GPS、文件身份；手机地图直接读取主库轻量照片/GPS feed。查看器复用原有 seed、FlashList、分页窗口和镜像元数据，为图集增加有边界的导航快照。
- 复用 Leaflet 1.9.4（BSD-2-Clause，桌面已有版本）、Leaflet.markercluster 1.5.3（MIT，官方 npm integrity 校验）及 React Native WebView 16.0.0（MIT，上游 React Native 0.86 开发版本）。原始脚本、CSS、许可、来源和 SHA-256 随源码保留；App 许可页展示原文。
- 地图脚本随 APK 提供，不从 CDN 执行脚本；地图文档没有账号/令牌/原片路径。浏览的 OSM 瓦片使用应用标识、正常缓存和署名，不预抓区域。
- Native WebView 的 AGP 后备依赖对齐应用现有 RN 工具链，不升级 Expo/RN；Google Maven AndroidX WebKit 1.14.0 仅增加一个所需依赖，缓存来源与校验值保留。完整范围见 MOBILE-MAP-VIEWER-INTEGRATION.md。
## 0.14.0 / Android 0.6.7 离线修改

继续复用 LibrePhotos 固定提交 `3735817d309579eb17cd2051f8c353197f62857c`（MIT）的 outbox、SQLite 镜像、增量和任务框架。基于其 `plans/mobile-v2/03-sync-engine.md` 改造原值检查、持久待处理状态、同字段依赖顺序及中文/英文处理界面；原许可保留。无新增第三方运行依赖，Expo SDK 57、React Native 0.86.3 和已有后台补丁保持。实际验证与未完成边界见 `docs/fusion/SYNC-CONFLICT-INTEGRATION.md`。


## 0.15.0 / Android 0.6.8 相册同步

- 直接接用固定 MIT LibrePhotos 提交 `3735817d309579eb17cd2051f8c353197f62857c` 的 `addPhotosToUserAlbumById`，手机加入相册不再提交旧标题。接口来源：https://github.com/LibrePhotos/librephotos/blob/3735817d309579eb17cd2051f8c353197f62857c/packages/api-client/src/endpoints/index.ts 。
- 沿用其 outbox、增量、SQLite 镜像和既有原值处理 UI，补充 Photo Fusion 原生收藏集事务、持久操作路由/创建回执、标题冲突、临时编号映射及取消依赖操作；照片与账号数据不重建。无新增产品依赖或 SDK 升级。
- 本阶段的实际服务/模拟器验证及原片文件操作等剩余边界见 `docs/fusion/ALBUM-SYNC-INTEGRATION.md`。原许可证和固定来源继续保留。

## 0.17.0 / Android 0.6.10 原片操作

- 适配固定 MIT LibrePhotos `3735817d309579eb17cd2051f8c353197f62857c` 的 `apps/backend/api/photos/files.py` 分组同名序号/跳过策略，保留 Copyright 2017 Hooram Nam 和现有 MIT 许可。来源：https://github.com/LibrePhotos/librephotos/blob/3735817d309579eb17cd2051f8c353197f62857c/apps/backend/api/photos/files.py 。目录、授权、恢复日志及原生身份由 Photo Fusion 管理，无第二份照片库。
- Rust/Python 标准锁与 Windows `MoveFileExW` 零标志用于互斥/不覆盖；无新增依赖。手机详情刷新沿用 React Query 5.101.4 与现有 SQLite 缓存和固定 API hook；未升级 Expo/RN 或更换后台补丁。实际测试及未完成手机入口见 FILE-OPERATIONS-INTEGRATION.md。

Android 0.6.10 非空时间线复用已有 FlashList 2.0.2（MIT）的下拉刷新能力，连接现有同步任务与 SQLite 删除标记；没有第二套手机照片表或手工改镜像数据。


## 0.22.0 / Android 0.6.15 原库分享与离线退出

- 改造并沿用 MIT LibrePhotos 固定提交 `3735817d309579eb17cd2051f8c353197f62857c` 的分享规则：`apps/backend/api/models/photo_share.py`、`album_user_share.py`、`api/views/public_photos.py` 与 `public_albums.py`。原拥有者范围、随机可撤销链接、有效期和默认私有元数据保持，授权引用改接 Photo Fusion 既有原库和账号权限。保留现有 Copyright 2017 Hooram Nam / MIT 许可。来源：https://github.com/LibrePhotos/librephotos/tree/3735817d309579eb17cd2051f8c353197f62857c/apps/backend/api 。
- 复用既有 Django 5.2 signing/password hashing 与节流，保留框架 BSD 许可；分享 cookie 按分享和版本签名。复用现有 FFmpeg 二进制与其许可，在既有持久任务队列内移除视频元数据并准备预览；Pillow 重新编码静态预览。没有第二套照片或 AI 索引。
- 复用 Vue 3 / Expo SDK57 查看器、React Query 5.101.4 和固定 API 客户端，将分享入口改为原库相册及选片授权；原 SDK、依赖与安卓签名保持。离线退出和刷新比较交换改造现有令牌/请求管理，未添加新产品依赖。实际实现、原片下载边界和测试范围见 SHARING-INTEGRATION.md。

## 0.23.0 模型下载与恢复

- 继续使用 Lap 多语言文本模型的现有上游资源（models / release319296355），按官方 SHA256 清单及 GitHub asset digest 固定身份，不升级模型。保留既有模型和 Lap 来源通知；照片视觉索引保持原存储。
- 参考 Hugging Face `huggingface_hub`（Apache-2.0）官方 incomplete-file、内容身份、校验后发布和有界网络重试设计：https://github.com/huggingface/huggingface_hub/blob/main/src/huggingface_hub/file_download.py ；以及 https://huggingface.co/docs/huggingface_hub/guides/download 、RFC9110 的 Range/Content-Range。下载和安装状态机为本项目使用已有 reqwest0.12.28 / Tokio1.50.0 / sha2 / Rust OS 锁重新实现，没有复制或引入整套 Hugging Face 客户端。
- UI 复用既有 Vue3、Pinia、vue-i18n 和 DaisyUI 主题；相册设置与智能图库任务共用一个组件及真实状态。保留 ORT/tokenizers 的现有版本，模型校验与切换继续在同一原生引擎中完成。实际结果和未验收范围见 MODEL-DOWNLOAD-RECOVERY.md 及交付 Verification.json。


## 0.24.0 Windows 局域网检测与地址恢复

- 先评估 https://github.com/LeoBorai/local-ip-address （MIT/Apache-2.0）及其 Windows GetAdaptersAddresses/路由枚举方案。该通用接口不能直接满足物理网卡、网关及手动地址意图要求，本阶段没有复制该项目代码或新增该依赖。
- 直接复用现有 windows-rs 0.61.3（MIT 或 Apache-2.0）对系统 GetAdaptersAddresses、GetIfEntry2 的绑定；仅开启 IpHelper、Ndis、WinSock 功能，没有升级 SDK/模型或安装网络服务。API/结构来源：https://learn.microsoft.com/en-us/windows/win32/api/iphlpapi/nf-iphlpapi-getadaptersaddresses 、https://learn.microsoft.com/en-us/windows/win32/api/netioapi/nf-netioapi-getifentry2 、https://learn.microsoft.com/en-us/windows/win32/api/netioapi/ns-netioapi-mib_if_row2 。
- Photo Fusion 独立实现私有地址选择、手动模式保留、离线本机回退与既有进程/会话恢复。继续使用原 Vue3、DaisyUI、Tokio 及 LibrePhotos 固定组件；许可证和上游版权说明保持。实际检查及边界见 LAN-ADDRESS-RECOVERY.md。


## 0.27.0 / Android 0.6.17 普通媒体恢复

继续改造固定 LibrePhotos MIT 手机端 useAccessToken、SecureStore 串行令牌存储和 API 单次刷新/连接检查；普通图/视频查看器复用 ZoomableImage、VideoSlide 与已装 Expo SDK57。固定来源：https://github.com/LibrePhotos/librephotos/blob/3735817d309579eb17cd2051f8c353197f62857c/apps/mobile/src/hooks/use-access-token.ts 。接口核对：https://docs.expo.dev/versions/v57.0.0/sdk/image/ 及 https://docs.expo.dev/versions/v57.0.0/sdk/video/ 。保留原许可及第三方清单；没有新依赖、SDK/模型升级或第二套刷新认证。改造和实际验证边界见 MOBILE-MEDIA-RECOVERY.md。


## 0.31.0 普通目录回收

复用固定 LibrePhotos MIT 标记回收/还原语义和既有手机接口，Photo Fusion 独立实现原生目录组、字段版本保护、SQLite 原子回执、扫描保留及主题一致的目录回收面板。来源：https://docs.librephotos.com/docs/user-guide/trash/ 、https://github.com/LibrePhotos/librephotos/tree/3735817d309579eb17cd2051f8c353197f62857c 。没有新增依赖、模型或第二份管理库；许可证保持。实现与验证边界见 LOCAL-FOLDER-RECYCLE.md。


## 0.32.0 / Android 0.6.19 相册权限、数量和深层目录

继续复用固定 LibrePhotos MIT 手机端的 album locked、User、增量 feed、离线 SQLite/outbox、共享 zod4 和 TanStack Query5，不升级依赖。来源：https://github.com/LibrePhotos/librephotos/tree/3735817d309579eb17cd2051f8c353197f62857c 。将电脑授权能力接入相册操作界面，加入锁定字段迁移，个人页数量复用现有 libraryStats。测试缓存设置参考官方 https://tanstack.com/query/v5/docs/framework/react/guides/testing ，仅测试环境使用 gcTime Infinity。Windows 深层目录沿用已有 fusion_windows_files.win_path；官方依据：https://learn.microsoft.com/en-us/windows/win32/fileio/maximum-file-path-limitation 。独立适配，无新第三方代码或依赖，许可证保持。实现与边界见 MOBILE-ALBUM-ACCESS.md。


## 0.33.0 / Android 0.6.20 照片操作权限与看图器分享

继续复用固定 LibrePhotos MIT 的 ViewerActionBar、PhotoInfoSheet、SQLite/outbox 和现有原生 FusionShareDialog/ShareSheet；固定来源：https://github.com/LibrePhotos/librephotos/tree/3735817d309579eb17cd2051f8c353197f62857c 。核对其单仓库手机端离线模型与 Expo57 官方文档：https://github.com/LibrePhotos/librephotos/blob/dev/apps/mobile/README.md 、https://docs.expo.dev/versions/v57.0.0/ 。评估 Immich 的编辑/只读角色说明（https://docs.immich.app/features/sharing/），本阶段未复制 Immich 代码。Photo Fusion 复用上一版的账号能力缓存和原生分享面板，改造权限显示、本地写入复核、目录成员保护及看图器分享，不新增依赖。保留许可证和既有来源通知，范围见 MOBILE-PHOTO-ACTIONS.md。
2026-10-27：实际 Android 详情面板拖动暴露 `snapTarget` 未声明 worklet 的线程调用崩溃；按 Software Mansion 官方 [Worklets troubleshooting](https://docs.swmansion.com/react-native-worklets/docs/guides/troubleshooting/#tried-to-synchronously-call-a-remote-function) 为现有纯吸附计算添加 `worklet` 指令。保持已有手势库及版本，未引入新依赖；修复后重新构建并以实际发布 APK 拖动验收。

0.33.0 实测追加：复用项目现有 `fusion_file_io._stat_key` 与 `fusion_windows_files.identity`，为分享原片路径校验和打开后的句柄校验传入实际路径/描述符，修复 Windows 分享图片、原片 Range 读取。保持 OS 文件身份检查与分享权限；未引入外部依赖。10 组已有真实冻结服务分享回归及 Android 仅分享账号预览/创建/撤销通过。


## 0.34.0 / Android 0.6.21 备份上传授权与电脑管理入口

继续复用固定 MIT LibrePhotos 的 SQLite 离线任务、上传队列、JobSeams、网络/电量 gate 与分片上传实现： https://github.com/LibrePhotos/librephotos/tree/3735817d309579eb17cd2051f8c353197f62857c 。本轮核对其维护中的手机同步实现 https://github.com/LibrePhotos/librephotos/blob/dev/apps/mobile/src/sync/run.ts 与要求的 Expo SDK57文档 https://docs.expo.dev/versions/v57.0.0/ 。复用上一版账号权限缓存、连接边界检查及 server-confirmed offset；新增每轮真实权限核对、按当前数据库的即时取消事件及许可暂停，不增依赖。保留全部许可证。Immich 自动备份说明地址已变更，本轮未从其页面或代码复制实现。


## 0.35.0 / Android 0.6.22 人脸与人物操作授权

继续复用固定 MIT LibrePhotos 3735817d309579eb17cd2051f8c353197f62857c 的人脸分页、AssignNameSheet、API schema 和请求实现。核对维护中的同组件 https://github.com/LibrePhotos/librephotos/blob/dev/apps/mobile/src/features/faces/FaceTaggingScreen.tsx 与固定 SDK57 文档 https://docs.expo.dev/versions/v57.0.0/ ，不升级依赖。将已有 Photo Fusion 账号授权缓存、连接检查和人物/人脸版本前置条件接入命名、确认、拒绝、人物合并；权限变化清除旧选择窗口。保留 MIT 来源及版权说明，无新第三方代码或素材。


## 0.36.0 / Android 0.6.23 统一拍摄时间

复用固定 MIT LibrePhotos 3735817d309579eb17cd2051f8c353197f62857c 的移动端查看器、离线队列、同步 mirror 和“手工时间优先于扫描、可恢复”的规则思路。核对 https://github.com/LibrePhotos/librephotos/blob/dev/apps/backend/api/metadata/photo_datetime.py 及官方 SDK57 文档，不引入第二份图库。Windows 时区读取使用已随服务打包的 python-dateutil 2.9.0.post0（BSD-3-Clause；https://dateutil.readthedocs.io/en/stable/tz.html#dateutil.tz.tzwinlocal），保留原许可证。自行适配 native SQLite UTC 秒、手工覆盖/来源、事务回执、扫描触发器、手机连接/权限和离线冲突确认，无依赖升级。


## 0.37.0 原生扫描与日历时间联动

继续复用本项目固定的 Lap 原生扫描器、SQLite 查询、date-fns4.1.0和Intl日期显示，不升级或引入依赖。检索现有维护项目 https://github.com/julyx10/lap 并核对SQLite官方UTC秒/本地日及范围说明 https://www.sqlite.org/lang_datefunc.html ，独立修正日期阈值、负数/零区间、JavaScript早期年份构造以及上传补齐的手工/来源分离。真实测试复用既有生成媒体原生fixture，新增仅编入测试二进制的扫描/日历入口；保留全部原许可，没有额外第三方代码或素材。


## 0.38.0 共享场景分类

复用固定 GPL Lap 已有 8 类主题提示词、原生 ONNX引擎/图像向量和余弦检索，以及固定 MIT LibrePhotos 3735817d309579eb17cd2051f8c353197f62857c 的 Thing 列表/详情/同步契约；没有引入独立 Places365/OpenCLIP 服务、第二份图片索引或运行依赖。核对维护来源 https://github.com/julyx10/lap 、固定契约 https://github.com/LibrePhotos/librephotos/blob/3735817d309579eb17cd2051f8c353197f62857c/packages/api-client/src/schemas/albums.ts 及CLIP官方零样本分类说明 https://github.com/openai/CLIP 。分类定义集中到 fusion_scenes.json，沿用原版权与许可证。

有限真实模型测试使用 scikit-image v0.25.2 / e8a42ba85aaf5fd9322ef9ca51bc21063b22fcae 的 Chelsea（Stefan van der Walt, CC0）、Coffee（Rachel Michetti, CC0）、Astronaut（NASA, public domain），按官方许可 https://scikit-image.org/docs/stable/api/skimage.data.html 使用，下载来源和逐文件 SHA256 由 scripts/prepare-scene-fixture.py 固定校验。样本只保存于 work，不随产品另发素材；复现说明保留来源。三个样例不能证明全库分类准确率，相关性及规模仍列 I03。


Android 0.6.24 沿用既有 LibrePhotos 手机端 React Native AppState/Expo Network 触发器和一分钟节流，独立实现一次合并的 trailing 请求，保留原签名、依赖和队列。核对对应 SDK57 文档 https://docs.expo.dev/versions/v57.0.0/ 、https://reactnative.dev/docs/appstate 及节流尾调用行为说明 https://lodash.com/docs/4.18.1#throttle ；没有复制或安装 Lodash，也未新增运行时依赖。


## 0.46.0 分批发现与搜索

复用固定运行时已有的watchfiles1.3.0（MIT）及其RustNotify/Windows原生通知；版本来源 https://github.com/samuelcolvin/watchfiles/tree/v1.3.0 ，许可全文保留在docs/licenses/LICENSE-watchfiles-1.3.0.txt和THIRD_PARTY_NOTICES.txt。新增适配只记录主库变更游标与通知提示，现有afiles/分析任务继续作为唯一索引和执行流程。TopK复用Photo Fusion既有f32排名函数，不新增Python向量计算。Tauri2.5.6官方JSON Merge Patch用于便携编译的资源复制配置，最终资源仍由便携打包器完整组装和逐文件校验。没有升级依赖或下载新模型。


## 0.47.0 索引化分析计划

参考Huey SQLite存储的逐条载荷设计：https://github.com/coleifer/huey/blob/448db31be8c757c7c633c9afad5b5662acc7dd9c/huey/storage.py （2026-10-29核查）。本项目独立实现关联条目/错误和分批准备，直接复用已有SQLite、任务ID、游标、租约与原生推理流程，没有复制Huey代码或新增其运行依赖。SQLite JSONB的O(N)限制依据官方文档 https://www.sqlite.org/json1.html 核查。固定LibrePhotos/模型/媒体工具、原有许可证继续保留；新增自有模块fusion_analysis_plan.py/.sql及适配版本以此对应源码为准。


## 0.48.0 / Android0.6.25 搜索反馈

在既有LibrePhotos Mobile搜索、API-client Zod4/React Query5、i18n和SQLite镜像上适配Photo Fusion本次搜索状态。保留原MIT来源与许可证；没有引入另一套搜索/模型依赖或更改固定Expo57/RN0.86版本。参考上游现有SearchScreen.tsx及官方Expo57、TanStack Query5查询键文档，链接及测试边界见docs/fusion/MOBILE-SEARCH-STATUS.md。修改仅在本分支组件/接口/中英fork字典；没有替换Weblate字典或下载dev版整套源码。


## 0.49.0 / Android0.6.26 共享任务与搜索刷新

继续复用既有MIT LibrePhotos Mobile/API-client、TanStack Query5、Zod4、SQLite及DRF分页形状，没有引入新的队列/任务服务/模型或依赖版本修改。读取既有查询观察器实现修正身份切换，并以SQLite显式读事务、索引分页扩展已有analysis任务存储。来源、兼容性与实际证据边界见docs/fusion/TASK-HISTORY-AND-SEARCH.md；原版权/许可证保留。


0.49.0 场景去重补充：沿用本项目既有fusion_discovery条件触发器和SQLite显式事务模式，为原图库新增单行派生来源计数，修正全库版本触发的重复分类。来源仍为原MIT项目与SQLite公开文档，没有增加模型或另外一份照片/向量索引。

## 0.50.0 场景任务并发

继续复用固定MIT LibrePhotos适配器、Photo Fusion场景/原生模型和SQLite；参考官方 https://www.sqlite.org/lang_transaction.html 、https://www.sqlite.org/isolation.html 、https://www.sqlite.org/partialindex.html 及 https://www.sqlite.org/queryplanner.html ，将来源缓存/订阅/索引检查与任务合并置于同一既有事务，增加非唯一的部分索引与按授权读取的状态快照。独立实现，没有复制第三方代码或增加依赖、模型、照片索引。Android0.6.26原源码/签名包保持，保留原许可。实际版本与范围见docs/fusion/SCENE-JOB-CONCURRENCY.md及同版报告。

## 0.51.0 媒体范围读取

电脑/手机共享媒体入口复用现有 `fusion_share_media.stream`，补齐尾段和416总长度，保持权限及不缓存；对响应提前关闭、空原片与无效范围释放文件句柄增加检查。不新增媒体/图库依赖。参考 Android 官方 Motion Photo、Apple pairedVideo、HTTP RFC9110，以及 Immich 开源元数据读取设计；未复制 Immich 代码。原样本仅在本机只读验证，未打包。来源及结果范围见 docs/fusion/MEDIA-RANGE-RECOVERY.md 和同版 Verification.json。


## 0.60.0 第五阶段复核

沿用 Photo Fusion/Lap、固定 MIT LibrePhotos Mobile/API client、TanStack Query 5、Zod 4、libheif 和现有 Vue 组件/原生任务桥。基于现有请求代次、终态 reducer、查询回收和 CMake 静态库搜索实现补修；没有新增依赖、模型、任务服务或另外一份图库。测试公共依赖复用既有协作目录，实际修改及来源范围见 PHASE5-REVIEW.md；原许可证和版权保留。本轮 Android 生产版本保持 0.6.27。

## 0.61.0 第六阶段复核

导入第六阶段 22 个文本提交，完善账号/图库范围的任务、文件草稿、分享和查看器状态隔离，以及等待/恢复状态和取消提交保护。维护者补修实况重试：只重载失败媒体资源，保留播放模式和未保存说明；切图或换账号时重置。继续复用现有 Vue 3.5、Vite、Tauri 和本地服务，不增加产品运行依赖、不更换模型或账号体系。浏览器测试复用既有 Playwright，明确开启沙箱，并改成可配置的测试依赖路径。来源及范围见 PHASE6-REVIEW.md 和 BROWSER-TESTS.md；原许可继续保留。Android 0.6.27、API 和数据库格式未修改。


## Phase 7 public QA samples (0.62.0)

Ten natural-photo fixtures use pinned scikit-image v0.25.2 data registry/license records: https://github.com/scikit-image/scikit-image/blob/v0.25.2/skimage/data/_fetchers.py . Two camera RAW fixtures are the individual CC0 Canon EOS 350D (record 758) and Nikon D70 (record 2060) entries from https://raw.pixls.us/ . Exact source URLs, author/credit, upstream transformations, licensing and SHA-256 are retained in scripts/fixtures/phase7/PHOTO-DATASET.json and RAW-DATASET.json. Media bytes are downloaded only into work by prepare-phase7-media.py, not committed; no personal media is supplied. Native model/runtime/license provenance remains the existing pinned distribution.


## 0.63.0 / 2026-11-26 Windows 私有路径

维护者继续使用既有 LibrePhotos 固定运行时和 Kernel32 CopyFileEx/Windows 文件身份 helper，统一长私有路径的存在性、所有权、清理与元数据 IO。没有新增第三方依赖、模型或全局系统设置。生成 C/D NTFS 与旧适配代码反例入口、范围和许可来源沿用 WINDOWS-PRIVATE-PATHS.md 与原有说明；旧发行资源使用原子替换保护，未原地修改其硬链接。

## 0.64.0 / 2026-11-26 SMB 恢复

复用 Python 标准库 lstat/stat、既有 Windows 扩展路径和 journal，以及本机已运行的 Windows SMB 服务及原生 SmbShare cmdlet。修复共享不可达被当作缺失导致的恢复归属丢失；生成临时共享验证正常连接、撤下、恢复和外部内容保护。没有引入依赖或修改其他共享、服务/防火墙/认证配置。可复跑入口、旧版适配反例和同机 SMB 范围见 SMB-RECOVERY-ACCEPTANCE.md；既有上游许可证及固定运行时来源保持。
