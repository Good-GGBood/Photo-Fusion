# 0.62.0 第七阶段维护者复核

日期：2026-11-25。协作基线 `a096f2c0999c3563eac65ef7362012870a816c1b`，交付 HEAD `09ac8c30c58695607b9fdcadcab8a73ad010fa08`。核对最终 manifest 的 20 个文件及 12 个补丁顺序后，将补丁导入维护分支，再补修和独立验证。原交付中“11 个补丁”“交接刷新中”及 W8/W9 证据混用不作为最终状态；本文件与同版 Verification JSON 为维护者结果。

## 修复与保护

- CloudPhotoViewer/CloudMedia 使用当前元素、媒体代次和封面 keyed remount，避免旧照片/账号的迟到 error 覆盖新上下文。保护实况重试时的播放模式和未保存说明；切照片/账号仍清旧上下文。
- 修复原生媒体 fixture 仅允许 phase7、导致旧 integration-phase17 驱动退出 101 的回归。测试专用共享目录校验同时支持新旧根；缺旧根不再 canonicalize().unwrap() panic，在创建前拒绝根外、父级穿越和逃逸链接。4 项新增 Rust 行为检查及两个实际 native 服务启动/正常退出探针通过。采用 Rust 标准库 canonicalize/Path 分量检查，无新增运行时依赖，参考 https://doc.rust-lang.org/std/fs/fn.canonicalize.html 。
- 取消任务加入压力驱动最终核验，检查源摘要、目标不得发布及目录行不存在。报告明确基础 12 项、总计 15 项，66 个事件是固定确定性顺序，seed 只标识夹具。注入意外取消目标的反例现被断言拒绝，不再错误输出通过；这是测试断言修复，不宣称产品曾损坏原片。
- 深目录中的接收器测试改用同一工作区的 Windows 短路径拼写和短夹具名，避免随包嵌入 Python 的 MAX_PATH 限制。未更改接收协议、系统长路径设置或历史发行资源；这不证明任意用户长文件名均已验收。

生产移动源码、API 源码、deployment、schema 和 journal 协议没有改变，Android 仍为 0.6.27；移动目录新增两份集成测试。Rust 目录改动为版本和 cfg(test) fixture 路径校验，未更改生产媒体解码、文件执行或账号协议。

## 本轮实际验证

| 层级 | 当前结果 | 范围 |
|---|---|---|
| 前端 | JS 117、TS 26、任务 DOM 4、媒体控制 5、查看器 6、迟到事件 4、任务浏览器及 Vite 通过 | 当前组件；注入 error 的用例单独标记 |
| Rust | 172 通过，9 ignored | 新编译当前源，单线程；含 4 个目录边界行为检查 |
| 原生身份/日志 | 6 + 7 通过 | 当前 native/Python，实际 ONNX 哨兵、生成文件、退出恢复 |
| 自然检索 | 10 张真实公开照片、10 英文固定查询；Recall@1/3、MRR=1.0 | 实际 native ONNX、TopK、UUID/授权、冻结 HTTP；小样本不代表整体质量 |
| RAW | Canon CR2、Nikon NEF 4 项通过 | 实际 LibRaw 元数据、可解码预览、同尺寸源变更拒绝和原字节保护 |
| API | 498 通过，9 live-contract 跳过，typecheck 通过 | 当前 API 源码 |
| 移动端 | 105 套件/776 通过，1 套件/1 项真实服务集成默认跳过；typecheck 通过 | 默认测试不冒充已运行外部服务 |
| 真实服务移动专项 | 另行 1 项通过 | 实际 resumable/API 模块→冻结生产 HTTP；Node 文件/发送适配器；分块确认丢失、续传、显式完成、去重及原字节下载 |
| 实际整页/媒体/文件 | 5 项通过 | NativeCloudGallery/Viewer/FileManager→当前 Rust 路由→冻结 HTTP→实际 SQLite/文件 journal；H.264 解码、尺寸、播放进度、seek、206、生成实况、丢回执同 UUID 重试、页面重载读取完成状态 |
| 接收器/Range | 接收器 7、冻结 HTTP Range 60 通过 | 已分发 Rust helper/嵌入 Python；生成资源、实际 socket/HTTP、权限和摘要 |
| 压力/取消反例 | 66 事件/15 项；反例预期退出 1 | 生成同卷文件和 SQLite；不是随机调度或跨卷验收 |

整页专项核对手机 `md5+user` 别名与桌面 canonical UUID，不能直接拿手机别名比较内部图库 hash。真实上传的“分块接收完成”和 `/upload/complete/` 发布是两个步骤，受控 fixture 的自动 done 状态不能代替生产协议证据。生成的播放资源不是真实相机实况配对；浏览器入口明确适配 Tauri IPC/scheme，未叫作原生窗口端到端。

自然检索报告保存固定输入 manifest、vision/text/tokenizer 文件 SHA、实际 10 份向量 SHA、预处理参数及相关源码摘要；记录 ORT 默认 CPU 配置（load_session 未注册加速 provider）。中文默认模型实际返回 unsupported_language，未计作中文语义质量。全部样本原字节摘要及作者/许可保留在 scripts/fixtures/phase7；通过 prepare-phase7-media.py 可重新准备，不把媒体、模型或数据库纳入 Git。

新验证入口的失败历史保留在维护 work 中：缺少测试依赖入口、遗漏显式上传完成、夹具文件夹编号不匹配、误比手机别名和内部 hash、浏览器开始播放前等待就绪，以及接收器深路径；分别修正环境或测试入口后才计通过。未为变绿放宽产品权限、摘要或关键行为断言。

## 本轮包状态与剩余门槛

W0–W7、W10 的软件证据补强完成；W8 已用不依赖旧 qa.json/机器路径的新整页入口补齐本轮媒体/文件链路，其他任务详情/迟到状态沿用实际 SFC 回归。W9 是当前范围保护，不能冒充完整历史兼容矩阵。W11 的当前源套件、正式/独立 QA 构建及来源由同版 JSON 记录；W12 文本交接由维护者文档替换旧状态。

I01/I02/I03/I06/I07 保持进行中。实体 Android 后台/锁屏/系统回收、完整 Tauri 原生窗口输入/截图、真实跨卷/SMB、历史冻结运行时、广泛 codec/自然图库质量与规模仍需各自验收。未访问用户实际图库或真实认证资料，也未让协作模型写维护项目。具体复跑及后续观察点见 PHASE7-ACCEPTANCE.md。
