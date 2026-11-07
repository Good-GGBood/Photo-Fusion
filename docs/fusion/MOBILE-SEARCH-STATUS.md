# 手机搜索状态（Windows 0.48.0 / Android 0.6.25）

手机的“搜索”继续使用电脑 Photo Fusion 的同一图库、原生模型和图片索引。手机没有另外下载或运行一套搜索模型。本阶段沿用 LibrePhotos Mobile 的搜索页面、共享 API-client/Zod、React Query 与离线 SQLite 镜像，没有新增运行依赖。

搜索结果上方显示电脑为**本次请求**返回的状态，支持中文/英文及现有主题：

| 提示 | 含义及操作 |
| --- | --- |
| 已使用电脑的本地 AI 搜索 | 电脑成功执行了语义搜索；文字匹配在前，再补充可访问图库中的视觉相关照片。 |
| 当前 AI 模型不支持这次搜索的语言 | 保留文字、标签和地点匹配；在电脑端配置支持该语言的多语言模型后再试。不会在手机上偷偷更换电脑模型。 |
| 这个图库的 AI 搜索尚未就绪 | 保留文字匹配；在电脑端“智能图库 → 任务”运行照片分析，然后重新搜索。没有结果不等于连接失败。 |
| 电脑的 AI 暂时不可用 | 照片接口仍成功返回文字匹配；保持电脑相册运行，检查 AI 引擎再重试。这与手机离线不同。 |

只有当前成功响应中的 `fusion_search` 可以决定提示。输入正在防抖、请求/模式正在切换、请求报错或手机离线时，不显示旧的 AI 提示；旧服务没有该扩展、未来未知原因或扩展格式损坏时，继续显示合法的照片结果，不推测是否用了 AI。接口中的技术详情、内部路径和模型编号不会出现在提示里。有效的必需照片数据仍严格校验。

继续使用现有按关键词/模式区分的查询键，以及按服务器、用户和登录状态独立的 QueryClient。离线仍明确标为离线结果，只查手机镜像。修改后的搜索页面拆成长度受控的组件，原来的近期搜索、分组、缩略图和查看器入口保留。

对应证据在本版 Verification.json 与 work/integration-phase40。组件测试使用实际 API-client/Zod、React Query、i18n 和测试 SQLite，HTTP 与原生解码在这些测试中有替代，不能称完整手机或 Windows 原生端到端验收。APK 签名、实际模拟器界面与升级范围分别记录。真机锁屏/后台/OEM恢复仍待用户稍后连接实体手机。

参考现有 LibrePhotos 源码及其保留的 MIT 许可证；依赖版本维持 Expo SDK57 / React Native0.86 / React Query5 / Zod4。核查来源：

- https://github.com/LibrePhotos/librephotos/blob/dev/apps/mobile/src/features/search/SearchScreen.tsx
- https://docs.expo.dev/versions/v57.0.0/
- https://tanstack.com/query/latest/docs/framework/react/guides/query-keys

本地固定上游来源/版本仍见 FUSION-SOURCES.md 与对应源码；以上链接是设计/文档参考，没有从 dev 分支替换整套依赖或下载另一个模型。
