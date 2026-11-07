> 0.9.0 起，桌面自动连接，手机账号由电脑设置；照片/相册等主接口直接读取 Photo Fusion 管理库。请先阅读 [DESKTOP-HOST.md](DESKTOP-HOST.md)。下文保留早期整合方式的历史说明。

# Photo Fusion · 桌面智能图库

0.8.0 起，智能图库日常操作默认使用桌面原生 Vue 界面，主搜索也可使用同一服务索引。完整 LibrePhotos 网页保留在“高级管理”；以下为账号、目录和原片连接方式。新增流程与整合边界见 `NATIVE-LIBREPHOTOS.md`。

## 使用

1. 打开 Photo Fusion，点击左侧底部“智能图库”。“整理中心 → 智能图库与手机”也能进入账号和连接设置。
2. 展开“服务设置与手机地址”，确认局域网 IP 与手机原片目录，保存并绑定当前图库，启动图库服务。已有配置和账号继续使用。更改地址或目录前先停止图库服务和原片接收器。
3. 在桌面内登录原来的账号。全新服务会显示“首次创建账号”；首个账号为管理员。已有账号的服务在智能图库的用户管理中增加其他用户。
4. 勾选现有照片文件夹，点击“关联目录并开始扫描”。默认保留账号以前关联的目录，并包含手机原片目录。原片保留在原来的位置，关联不会移动或复制原片。目录变更需要管理员，正在处理图库任务时请等任务结束。
5. 点击“打开智能图库”，在同一桌面原生界面浏览时间线、视频、人脸、智能搜索、相册、标签、收藏和任务。地图、共享及用户管理等完整功能可从“高级管理”使用固定版本 LibrePhotos 客户端。
6. 手机 App 填写页面所示服务器地址和同一账号。手机上传的照片与桌面智能图库共用数据库；两端访问需网络互通，电脑与服务保持运行。

## 原片与数据

- 服务数据库与缩略图继续使用原来的 `mobile-connect/librephotos-data`，没有重建或清空账号。局域网端口仍为 8000。
- 桌面在应用数据目录的 `mobile-connect/service-library/views/<图库>/<账号>/` 创建专用目录入口，通过 Windows junction 关联选中的文件夹。入口位于服务允许的照片根目录内，可以关联不同本地磁盘上的原片。先校验路径、重复根目录和循环；不覆盖已有非匹配入口。网络 UNC 目录受 Windows junction 能力限制。
- 手机 API 上传目录指向上述入口中的手机文件夹，实际字节保存到设置中的原片目录。原片投递接收器仍使用 8765 与独立投递码；它与账号密码是不同的认证方式。
- 原有本地工具继续保留自己的索引、标签、自定义字段与收藏集。智能图库的人脸、相册、收藏、标签及 AI 元数据由同一 LibrePhotos 数据库供桌面内部客户端和手机使用；本版不自动合并已有本地标签/收藏集和 LibrePhotos 同名数据。
- 完成云端扫描或上传后，桌面检测照片数量和任务变化，将关联原目录排队刷新到原本地索引。刷新本地索引可能需要时间。文件夹里的本地文件类型和排除规则不自动移植成 LibrePhotos 扫描规则。
- AI 功能需要本机服务下载相应模型、完成任务。人脸准确率、位置数据和语义搜索结果依赖模型和照片信息；扫描请求成功不等于所有 AI 任务完成。

## 实现与来源

复用官方 MIT LibrePhotos 1.4.0 Windows standalone、其完整前端与官方接口。Tauri 2.10.3 的 child WebView 位于现有桌面窗口内部，原生 Vue 界面负责账号、目录、服务和手机设置。会话 Cookie 在同一 WebView 配置中共享；原生层刷新会话、清除退出状态，密码不写入配置文件。内部客户端限定在已配置本机服务的同一来源，无远程 Tauri capability。

桌面主题通过严格颜色/数值校验的固定桥接脚本传给 Mantine CSS 变量，跟随桌面的明暗、背景、文字、强调色和圆角。首次打开内部图库时使用桌面的中文/英文选择，内部客户端仍可单独切换语言。WebView 与 Vue 的布局系统不同，未将 LibrePhotos 的所有组件重写成原本地控件。

目录关联使用 MIT `junction 2.1.0`，提交 `cdb1474a2e94d5b195689040434b36bb7cd81a17`。许可全文随包保留。

真实服务测试发现官方 Windows 包缺少动态导入的 ImageHash，并在完成分块上传后保留了暂存文件句柄。本版通过 `scripts/prepare-librephotos-compat.py` 补充 BSD-2-Clause ImageHash 4.3.2 和与运行库相同版本的 BSD-3-Clause SciPy 1.17.1 fftpack 文件，校验固定 wheel SHA-256 并保留许可。官方上传视图已关闭自己的文件句柄，但 libvips 操作缓存仍会占用文件；`deployment/librephotos` 通过 Django 设置和 middleware 采用 libvips 维护者在 https://github.com/libvips/pyvips/issues/249 提供的关闭缓存方案，仅作用于 API 进程，官方 EXE 不修改。补充文件及哈希见运行目录 `PHOTO-FUSION-COMPAT.json`。

## 构建

先准备官方运行库，再运行 `python scripts/prepare-librephotos-compat.py` 和 `python scripts/stage-librephotos.py`。后者将不变文件硬链接到 `work/librephotos-build/`，排除运行时产生的 8 个 worker EXE 别名，防止打包重复复制数 GB 文件。`scripts/build-desktop.ps1` 已包含这两个步骤。目录中的硬链接是独立文件名，移除工作目录不会移除源运行库。

验收范围和已知边界见 `DESKTOP-VERIFICATION.md`。手机真机后台自动备份、相应 AI 模型效果与所有原生交互不因网页组件测试而自动视为通过。

本版保留此前移除评分和点赞入口的产品选择：完整客户端以收藏模式显示，隐藏五颗星评分与切换评分模式控件，隐藏赞助入口；不删除照片原有评分元数据。该前端适配源码位于 deployment/librephotos/client-preferences.js 和 .css，注入记录及文件哈希见 PHOTO-FUSION-COMPAT.json。
