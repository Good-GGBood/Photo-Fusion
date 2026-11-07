# 0.23.0 共用模型下载与恢复

相册设置的“本地 AI”和智能图库的“任务”使用同一模型控件、下载任务及原生 AiState。默认模型随桌面便携包提供；多语言文本模型为可选下载，照片视觉向量仍保存在原图库的 `afiles.embeds`。本阶段没有增加第二套 LibrePhotos 推理引擎或索引。

## 使用方式

在任一入口点击“下载多语言模型”，可查看总字节数、当前进度、校验和安装状态。暂停、断网或程序退出后保留已收到的内容，重新打开页面会读取真实任务状态。只关闭设置页面会继续下载；关闭整个程序后，下次可点击“继续下载”。

临时连接、读取超时及可重试 HTTP 错误最多尝试三次，按已保存的字节继续。长时间等待仍未恢复时显示失败及继续按钮。暂停可打断连接、响应头、响应体或重试等待。永久 HTTP 拒绝、无效范围和校验错误不会被当作临时网络问题反复重试。

下载完成后自行选择“多语言”；完成下载不会自动覆盖当前模型选择。切换到多语言前检查已安装记录及原生模型兼容性；失败时保留原来的 tokenizer、session 和模型种类。照片视觉模型及既有索引无需因此重建。

## 保存与安装

- 沿用 Lap 上游现有多语言模型，发布记录为 `julyx10/lap-binaries` 的 `models` / release `319296355`。文本 ONNX 为 540652152 字节，SHA-256 `5bd22dbfc18be10318d51db3512a700fbbe54a2954eb1385e4a58cbe1bb6f48e`；tokenizer 为 2919615 字节，SHA-256 `2559494e39f3b9db569650f75dd5cee79571a63950be9f4d52bafb453fe6e793`。本阶段没有升级模型。
- 按预期 SHA 和文件名保存 `.incomplete`，完成后校验长度及 SHA。续传严格检查 `206 Content-Range`；服务忽略 Range 时重写完整响应，不能追加两份内容。损坏的完整文件不能进入可用缓存。
- 下载、安装及恢复共用 OS 文件锁，多个桌面窗口和进程不会同时替换同一模型。进程结束后锁由系统释放，不靠删除猜测的“过期锁文件”。
- 新包在独立目录完成字节、tokenizer、实际 ONNX 加载与文本/视觉维度探测，再用持久安装记录和目录改名提交。失败保留旧包；中断后恢复旧包或确认已提交的新包。仅清理已确认属于模型包的固定文件，未知文件予以保留。
- 进度 JSON、下载缓存和安装记录放在应用数据的 `models` 中。它们没有手机账号、原片路径或个人照片副本。个人模型选择不会因测试或下载完成而更改。

## 验证范围

最终发布结果以 `Photo-Fusion-0.23.0-Windows-x64-Verification.json` 为准。下面分别记录各个边界；实际 Windows 打开、主库只读对照和交付文件核对另记该报告。

- `scripts/test-model-download-http.py` 启动真实 HTTP 服务，运行使用当前生产传输模块的实际 Rust 子进程，覆盖进程结束、断网、卡住、Range、内容校验、取消和有限重试。它验证传输边界，不是 ONNX 或 GUI 验收。
- `scripts/test-model-pack.py` 使用实际 Windows 文件、OS 锁和子进程，检查安装、旧包保留、恢复及未知文件保护；其引擎拒绝为注入回调，目录改名恢复状态明确构造，不冒充观察到的崩溃点。
- `scripts/test-model-control-ui.mjs` 使用真实 Vue、Pinia、中英文与主题资源，验证关闭/重开、暂停、旧事件、完成下载不改选择，以及下载时后来的选择不被覆盖。Tauri IPC/进度响应为替代，不能称为完整 Windows 原生端到端。
- 实际官方下载在真实网络停顿后保留约 296 MB，再从 338115164 字节继续完成。最终两份文件与上游大小、SHA 一致；记录包含先前暂停、两次实际读取超时、续传起点与最终结果。该结果本身不证明 ONNX 兼容或语义质量。
- `t_ai::model_recovery_tests::shared_model_real_pack_and_rollback` 为单独显式执行的真实 ONNX 检查，已通过默认→多语言→默认、中文 512 维向量、语义上错误的 ONNX 拒绝、安装拒绝后旧文件不变、切换失败后 tokenizer/session/种类恢复、视觉向量结果一致。此处为 f32 数值比较，主库持久向量的字节及 NULL 状态另外核对。使用工作目录和原生现有资源，没有 AppHandle/窗口 IPC、个人模型选择或语义相关性效果评测。

I03 的规模和语义相关性效果仍按主清单继续；I01、I02、I05、I06、I07 其余边界及实体机验收保持原完成标准。本阶段没有手机源码变动，Android 0.6.15 及既有签名包继续保留。

## 复用来源

参考 [Hugging Face 下载与缓存设计](https://huggingface.co/docs/huggingface_hub/guides/download)、[官方 incomplete-file 实现](https://github.com/huggingface/huggingface_hub/blob/main/src/huggingface_hub/file_download.py) 与 [HTTP Range 语义](https://www.rfc-editor.org/rfc/rfc9110.html)。使用现有 reqwest 0.12.28、Tokio 1.50.0、SHA-2、ORT 和 tokenizers 实现，无新增运行依赖或 SDK 升级。未复制另一套模型下载框架；原有 Lap / LibrePhotos 和全部依赖许可继续保留。
