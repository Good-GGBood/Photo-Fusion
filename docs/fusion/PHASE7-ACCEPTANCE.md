# 阶段 7 复跑与后续验收

所有命令从当前仓库根运行，先启用既有 Windows Python/Node/MSVC/Cargo 工具链和依赖；复用既有 target，不另建模型、运行时或 node_modules。将 TEMP/TMP/USERPROFILE/APPDATA/LOCALAPPDATA 指向同工作区全新 profile；浏览器依赖配置见 BROWSER-TESTS.md，Chromium sandbox 保持开启，所有服务只绑 127.0.0.1。维护 work 中的 .json 命令记录包含本次实际入口、退出码和源码绑定，里面的生成私有配置不加入 Git/交接。

## 可在当前软件环境重做

1. `python scripts/prepare-phase7-media.py`：核验或下载 10 张照片和 CR2/NEF（约 19.4 MiB），每份字节数/SHA 与公开许可 manifest 相符。只写 work/phase7/samples；不导入用户照片。
2. 在同一既有 target 重新编译本版测试程序：`cargo test --no-run --manifest-path src-tauri/Cargo.toml --bin photo-fusion --locked --offline -j 1`，记录完整命令、Git HEAD、src-tauri 树、程序 SHA、版本。运行产出的程序 `--test-threads=1`，应为 172 通过、9 ignored；不能用旧二进制验证新 Rust。
3. `python scripts/test-phase7-natural-search.py <刚编译的测试程序>`：10 图均实际编码、10 查询输出全部候选 TopK/分数/UUID；检查模型/预处理/向量摘要与授权交集。记录真实指标，不更改候选或查询来保证分数。默认模型中文 unsupported_language；多语言质量另测。
4. `python scripts/test-phase7-raw-media.py <测试程序>`：两份 RAW 元数据与可解码预览成功，源身份变更被拒绝，修改只作用于生成副本。原始公开样本的 SHA 不变。
5. 已配置 MSVC/Cargo 的环境运行 `python scripts/build-catalog-test-contract.py`，它引用当前 catalog_contract/sharing_contract 源码并复用本工作区 target。再运行 `python scripts/test-phase7-service-ui.py --contract <该脚本输出的适配器路径>`。此入口自行生成目录/SQLite/账号和服务，执行 actual mobile 测试，再挂载实际 Gallery/Viewer/FileManager；结果为 work/phase7/service-ui-report.json。
6. 整页期望：视频 readyState>=2、160×120、播放时间前进，seek 到 2.5s，实际生产 HTTP 返回 206；生成实况播放后可回静态；预览不执行改名；受理后故意丢回执，同 UUID 重发只完成一次；重载仍读到改名状态，localStorage 暂存清空。全部基线文件摘要不变。新测试适配 Node 文件/发送及 Tauri IPC/scheme，不模拟生产 HTTP/文件执行器。
7. 默认 mobile 测试中的 production integration 显式跳过。上一步会设置 PHOTO_FUSION_UPLOAD_QA 指向生成短时配置并实际执行该项；不要手填个人 token。分块/确认之后必须调用生产完成入口，核对原字节、目录中唯一结果、手机别名到 canonical UUID 和撤销后旧 token 401。
8. `python scripts/test-phase7-event-stress.py`：66 事件、基础 12/总计 15 项，真实子进程 exit 77，完成/重复/离线恢复/取消源摘要与目标状态全部符合。取消目标不得存在、不得有目录行。固定确定性顺序不是随机 fuzz。故意注入取消目标的维护反例必须失败，不把这种预期退出计作产品失败。
9. 补受影响 frontend/browser/Vite、API 498/9 skipped、mobile 776/1 skipped、两端 typecheck、接收器 7 和 Range HTTP 60。保存失败→修复→复验及当前文件摘要；不 forceExit、不丢断言、不把跳过计为通过。

## 仍需独立环境的场景

- **原生窗口**：使用新 QA identifier 和全新空 profile，仅导入上述公开样本。依次打开大图、切图/账号、播放实况、错误重试、编辑说明、收藏并重启；记录可见状态、焦点/Esc/左右键、文件句柄及重启后的持久状态。界面输入或捕获失败要记具体接口错误，不以 headless Chrome 代替结果。
- **手机**：由用户提供明确测试设备和生成测试账号，仅导出测试相册。断网/重连、丢确认、后台、锁屏、系统终止、账号 A→B→A；记录 session/队列归属、确认偏移、重复计数、文件 SHA 和恢复状态。没有设备时不下载 SDK/使用个人模拟器或签名钥匙来制造结论。
- **跨卷/SMB**：由维护者提供专用空测试根及可控断连方式。记录真实卷标识/网络提供程序，再跑 copy/move/replace/cancel/restart；核对原片、配套资源、ADS、目标摘要、临时归属和 journal。两个同卷目录、EIO 或受控中断不算该项通过。
- **历史与规模**：使用云端备份确认的旧冻结 runtime/数据库副本，保留旧 UUID/字段/任务记录验证升级；另用许可明确的代表性大图库和预先冻结查询核验相关性/吞吐/队列公平。10 张公开照片和当前 schema fixture 均不能代替。

这些门槛不阻止已完成的软件修复集成，但整个项目仍非全部平台验收完成。
