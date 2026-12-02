# UNC 网络图库的共享服务启动修复

在独立 Windows QA 配置中，已导入的 Linux SMB 照片可正常浏览及原生索引。冷启动共享服务时却出现 Windows `os error 183`：旧的扫描目录兼容入口尝试把 UNC 照片根目录创建为 junction，留下不可解析的重分析点。

Microsoft 明确指出 Windows junction 不支持远程共享目录：
https://learn.microsoft.com/en-us/sysinternals/downloads/junction

修复只在生成旧扫描目录兼容视图时跳过规范化后的 UNC 和 extended UNC 链接目标。本地目录仍按原规则建立入口和检查冲突；网络照片继续通过主图库的 `afiles`、`afolders` 和统一媒体接口读取，不复制照片或重建索引。兼容视图的指纹由可链接的目录计算，因此不会重用此前失败的 UNC 入口。已有入口和原片不被删除。

Windows 本地盘、extended 本地盘、UNC、extended UNC 的路径回归通过。R6 实际冷启动共享服务，兼容视图只含有效本地入口，50 张网络照片仍保留原路径并通过原生复算、中英文语义检索、大图、原图字节和原图 Range 验证。R7 的原生源码树完全相同，仅补充侧栏刷新；最终优化构建与源码绑定见同版验证记录。
