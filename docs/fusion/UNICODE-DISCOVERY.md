# 共享 AI 索引的 Unicode 路径通知

Windows 文件通知保留原路径写法，通知去重继续有界；查询主图库目录时，对含非 ASCII 大小写字符的名称使用现有 SQLite 路径索引缩小候选，再用 Windows `CompareStringOrdinal` 核对。这样 `CAFÉ/ÉTÉ` 与通知中的不同大小写可以及时对应，中文及 SQL 通配符字符按实际路径处理。普通路径继续使用原有索引快速查询。

每次候选检查有上限；候选过多或两个不同大小写路径归一化后发生冲突时，原有持久分批修复会接手，避免依赖单次通知。路径比较仅用来寻找待检查的图库记录，原片仍按原有身份、来源和向量校验处理。新增文件仍需要相册扫描或导入登记，监听不替代目录扫描。

隔离测试覆盖重音、俄文、中文、路径通配符、长路径前缀、非等价 Unicode、大小写碰撞、128 项候选上限和修复游标；实际 Windows 原生通知和冻结运行时复现旧版漏匹配，并用生成图片验证通知触发共享原生 ONNX 索引更新。未用个人照片做写入测试；网络盘、所有文件系统和真机后台备份不在本次验收范围。

沿用已有 [watchfiles 1.3.0](https://github.com/samuelcolvin/watchfiles/tree/v1.3.0)、SQLite 与 Windows 系统接口，无新增第三方代码或模型。设计依据包括 [SQLite 对 NOCASE 的说明](https://www.sqlite.org/faq.html)和 [Windows CompareStringOrdinal](https://learn.microsoft.com/windows/win32/api/stringapiset/nf-stringapiset-comparestringordinal)。
