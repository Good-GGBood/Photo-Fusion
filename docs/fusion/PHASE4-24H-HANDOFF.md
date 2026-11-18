# 第四阶段协作任务准备 · 24 小时

准备日期：2026-11-18（Asia/Shanghai）。状态：准备完成，等待用户将提示词发到原协作对话后启动；准备阶段没有创建或启动 24 小时时钟。

## 目标与分工

本阶段检查 0.58 新增的持久文件身份与既有文件/目录任务日志的交互，优先处理改名/移动、复制/导入、回收/还原后的身份、元数据、重复提示、互斥、进程退出与幂等恢复。主线通过后，再做任务面板终态及迟到响应、有界混合稳定性和测试入口的收尾。

协作对话只开发、测试和交回本地补丁；主维护者继续独立审查、必要修正、新原生/HTTP 验证后决定合并与交付。此任务不等于整个整合清单完成。

## 基线与访问边界

- 来源：维护者已复核的 0.58.0，对应源码包提交 56d2246，另含 a88c9e5 的用户辅助 GUI 补充证据。
- 协作分支：codex/phase4-file-recovery-24h。
- 协作基线：f10de46f0e99ab390490b39c8017719e8907ce70。
- 原路径保留 Photo-Fusion-0.57.0-source 名字，仅为原对话定位和缓存复用；源码已经更新。第三阶段旧分支、handoff 和时钟保留，不重新启动。
- 项目操作、依赖和测试数据只在协作副本；无远端、无推送/PR/发布，无真实图库或个人凭据。公开系统工具可调用，不调整系统权限、沙箱或防护。
- 隔离审计比对 5,765 个共同源码文件，与主项目没有共享文件身份；除协作 AGENTS.md/.gitignore 外源码一致。提供的 Python 3.13.16 核心解释器也使用独立文件。未提供 ONNX 权重或整套冻结 HTTP 运行时。
- 新源码导出中的恢复清单、恢复工具和无关顶层文档未放入任务输入。原样导入的第三方样式问题保留为基线记录，不要求进行无关清理。

## 准备验证与首个排查项

- 24 h 计时、自启动幂等、命令成功/非零/超时、排他执行锁及子进程凭据环境筛选自检通过；实际任务 clock.json 不存在。
- 六个安全脚本中五个通过：文件计划、同卷 IO、目录回收、发现登记和监听公平性。
- 暂存导入脚本首个正常用例失败：native_file_incomplete；生成数据库为 needs_attention / filesystem_unavailable。失败夹具和日志已保留。尚未确定是长路径、环境、夹具还是生产缺陷；协作任务优先诊断，先保存失败证据再修复。
- 当前源码的独立 Rust 协调模块 4 项通过，并通过真实 Rust/Python 进程互斥和退出恢复。
- 没有据此宣称完整原生、ONNX、冻结 HTTP、GUI、跨卷或实体手机通过；历史脚本写死 D 盘/旧运行时的入口已列出，执行前须参数化并准确报告跳过。
- 补丁导出工具的基线/无远端/无脏跟踪文件/文本和范围检查通过，当前没有阶段功能提交。

## 任务输入与续接

协作副本的 work/handoff-input/phase4/ 包含 PLAN.md、PROMPT.md、BASELINE.txt、SYNC.json、ENVIRONMENT.json、SOURCE-MAP.md、TEST-ENTRYPOINTS.md、BASELINE-ISSUES.md、ISOLATION-CHECK.json、REFERENCES.md 及 runner.py/smoke.py/native.ps1/deliver.py。

状态和执行日志在 work/phase4/；交回在 handoff/phase4/。时钟从实际执行者首次 start 开始，固定 24 h，不重置；预留最后 60 分钟审阅与交接。完整可做目标提前闭环可交回，不空等或反复同样测试凑时间。系统/应用/额度中断按原时钟及检查点恢复，到期按实际状态报告。

完整 Cargo 重编译和大型资源恢复受磁盘门槛限制；优先轻量实文件/SQLite/子进程验证，缺少资源的证据由维护者补验。主维护者没有向另一对话发消息；由用户转发 PROMPT 后启动。

执行机制参考：[OpenAI Goals](https://developers.openai.com/cookbook/examples/codex/using_goals_in_codex)、[长任务与里程碑](https://developers.openai.com/blog/run-long-horizon-tasks-with-codex)。runner 是项目内执行工具，持续模型工作依赖 Codex 的 Goal 与正常运行状态。
