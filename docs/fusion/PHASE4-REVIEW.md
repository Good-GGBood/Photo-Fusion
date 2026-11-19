# 第四阶段独立复核 · 2026-11-19

结论：收到两个补丁，长路径清理修复有效；当前交付尚不能认定第四阶段全部完成，不直接合并。两个默认本地操作测试在补齐正式捆绑运行时后仍失败，部分隔离参数和报告还需修正，文件身份与任务日志交互的完整证据未补齐。

## 核对范围

- 协作基线 f10de46f0e99ab390490b39c8017719e8907ce70，交回 HEAD 75d41b05587e6baa3561d6465e9967735e1c0d10。10 个改动文件；两个 format-patch 的字节数和 SHA-256 均与 MANIFEST 匹配。
- 主维护源码基线 bb0d5a1；仅在独立审查分支 codex/review-phase4 引入补丁。主分支产品源码保持 0.58.0。
- 初始过深的审查路径导致夹具 mkdir 先超过 MAX_PATH，该次 preliminary run 不作为生产修复证据。审查 checkout 移到当前任务工作区的短 work/phase4-review 路径，未改系统设置。
- 以已校验的 0.58 便携包清单独立复制完整 Python 运行时，10,928 个文件、145,294,399 字节逐项摘要匹配。包括 dateutil；未借用用户应用配置或真实图库。
- 之前提供给协作副本的是精简 Python 核心，缺少 dateutil 的结果是测试环境限制，不能据此判断正式 0.58 包缺依赖。

## 已确认有效的修复

相同生成边界夹具比较主分支旧模块与补丁模块：源文件路径小于 260 字符，cleanup 名称超过 260。旧代码 WinError 3，原片和已复制目标均保留；补丁完成清理、目标字节和摘要一致。新文件 IO 的 9 项及暂存导入检查通过。

八个独立入口的结果：
- 通过：test-file-io.py、test-staged-import-journal.py、test-file-execution.py、test-copy-file-journal.py、test-directory-copy-journal.py、test-folder-conflicts.py。
- 失败：test-local-file-operations.py、test-local-folder-operations.py。
- 使用生成文件、SQLite、真实子进程与正式包中复制的 Python。没有执行本轮真实跨卷、旧冻结运行时、ONNX/HTTP、完整 Rust 新构建、GUI 或实体手机。
- 机器证据在 work/phase4-review/runs.json、boundary-repro.json 和逐项日志；不把基线历史测试冒充本轮实跑。

## 必须修正的事项

### 1. 默认单文件恢复测试选用了不可达的退出点

scripts/test-local-file-operations.py:218 将 move_out 从跨卷改成同卷，却保留 copied:0。独立运行在第 229 行失败：('move_out', 'copied:0', 0, b'')。同卷移动成功正常退出，复制阶段不会发生，不能用它验证该退出点。应区分同卷移动与跨卷复制的阶段；本地可验证的真实阶段继续测试，缺少第二卷的阶段准确跳过。

### 2. 默认目录恢复测试保留了跨卷复制的前提

scripts/test-local-folder-operations.py:230–234 把用例变成同卷后仍断言复制后的源清理 warnings，完整默认运行在 234 行失败。后面的 changed-published-copy 和 directory_created/copy_created 等恢复用例也需要按实际 mode 区分；不能通过削弱断言来掩盖没有命中的退出点。保留真实状态不变量，明确哪些必须独立卷或显式复制操作。

### 3. legacy 参数没有真正选择隔离运行时

scripts/test-folder-conflicts.py:9 仅检测 --legacy-runtime-work 是否出现在 argv，未解析其值；第 14 行仍使用写死的外部 0.43 目录。即使提供副本内的根，--old-child 仍会读原外部路径。应真正解析、验证和传递所选根，缺少夹具时明确跳过或报错。此问题通过静态调用核对确认，没有为验证而执行外部旧运行时。

### 4. 79 是退出码，不是退出次数

scripts/test-discovery-registration.py 的一次子进程在第 60 行 os._exit(79)，第 147 行检查返回码 79；report 的 actualChildExit 字段保存这个退出码。交接 README/COVERAGE/RESULTS 与对话把它误写为 79 个退出点。当前脚本只有一次该子进程退出，应将次数和退出码分别报告，修正数量陈述。

### 5. 本阶段主线证据尚未完整闭环

补丁主要是三处 Python 文件 IO 适配与测试入口隔离，没有新增验证 fusion_file_identity 与正常原生扫描/发现、journal 完成/恢复互相交错的断言。现有 state 用例能证明其相应层，不等于本次计划要求的整条交互链路。任务面板终态/迟到响应扩展也没有交回新证据。合并说明须限定已完成范围，或补齐计划要求后再关闭阶段。

## 执行边界事件

协作报告承认：参数化前误运行过一次仍写死 D 盘的 test-file-execution.py；随后将该次结果排除，未继续访问或清理该卷。BLOCKERS.md 又出现“本阶段未访问外部 D 盘”的矛盾表述，需更正。记录指向生成测试夹具的跨卷分支；本复核没有访问 D 盘、真实图库或私人凭据，也不据此保证协作过程全程隔离。

## 后续门槛

保留有价值的长路径修复，先修正/验证两个本地入口、真正落实 legacy 根参数、校正证据与边界说明；补齐或明确延期身份 × journal 交互的验证范围。之后再决定合并、构建和新交付，不能把“已交补丁”写成“整阶段或整个项目验收通过”。
