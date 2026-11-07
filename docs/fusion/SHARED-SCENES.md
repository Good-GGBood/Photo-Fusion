# 共享场景分类（0.38.0，Android 0.6.24）

电脑“智能图库→场景”和手机“相册→场景”展示家庭、孩子、宠物、人像、美食、运动、风景、夜景。与电脑“资料库→主题”复用同一份提示词、0.25 余弦阈值、当前原生文字模型和 `afiles.embeds`。一张照片可属于多个分类；阈值是检索相似度，不代表识别准确率或概率。用户手工标签单独管理，不会被分类任务覆盖。

`deployment/librephotos/fusion_scenes.json` 是唯一分类定义；Vue 直接读取、Rust编入、Python运行时通过原兼容文件清单打包。没有第二份目录扫描或图像向量。两个原生入口都调用 `AFile::shared_image_search_ids`；统一排除隐藏、回收、排除目录/格式、小图和实况伴随视频，拒绝损坏/非有限向量，分数相同时按原生编号稳定排序。

分类任务是现有持久任务表的 `scenes` 类型，进度按 8 类显示。后台在原生来源版本或文字模型来源变化后更新；整批共享索引未完成时等待，避免每分析一张图就重算所有场景。长列表按最多 1000 个成员分页读取，同一来源版本全部成功后才替换结果。任务租约、取消、进程退出与来源变化不会发布半成品；取消会暂停自动分类，点击“更新场景分类”可以恢复。

缓存仅保存分类成员、文件版本、实例编号及视觉内容指纹，不含图像向量或原片副本。每次读取核对可访问图库、当前可见性和实例；文件版本未变直接复用，改变时仅对候选成员核对原向量、文件大小及修改时间的 SHA256。收藏、说明和隐藏后恢复等元数据操作不会无故丢失分类，视觉内容变化则排除旧结果。旧成员不能越过权限或指向后来复用编号的照片。状态页和同步只读已发布结果，不等待推理；模型/原生连接故障不阻塞普通照片、账号登录或地点等同步。分类结果与模型切换采用后台任务最终一致更新，任务完成前可保留仍符合视觉内容的已发布结果，界面显示任务状态。

复用固定 MIT LibrePhotos 3735817d309579eb17cd2051f8c353197f62857c 的 Thing 列表、详情与增量 schema；0.6.24 将既有“物体”入口改名为“场景”，旧版 0.6.23 保持兼容。沿用原签名覆盖安装，照片 UUID、原生编号、手工标签、人物、用户授权和现有向量均保留。多图库分类编号隔离，手机不能发起电脑的分类任务或改自动分类名称。

实际旧 APK 测试发现连续返回前台时，第二次同步被一分钟节流直接丢弃。0.6.24 保留现有节流间隔，将期间多次唤醒合并为一次延后同步；旧工作执行中则等待其结束再同步。进入后台、断网、退出账号和解绑时取消等待，执行前重新检查前台、网络和当前账号，避免跨账号工作。此处是前台恢复修复，实体机锁屏/后台验收仍独立保留。

真实测试通过范围以 `Photo-Fusion-0.38.0-Windows-x64-Verification.json` 为准，未通过或尚未进行的原生界面/实体手机检查独立列出。状态故障注入使用替代桥接分页；真实模型、原生查询、实际HTTP、组件浏览器和模拟器分别记录，不互相代替。三个公开样例仅用于有限效果检查，不能据此宣称大图库分类质量或全部场景准确率已验收。

## 可重复检查

1. 按现有桌面构建说明准备本地资源，执行 `python scripts/prepare-scene-fixture.py`。样本固定 scikit-image v0.25.2提交 `e8a42ba85aaf5fd9322ef9ca51bc21063b22fcae`，执行时校验 SHA256；Chelsea由Stefan van der Walt发布为CC0，Coffee由Rachel Michetti发布为CC0，Astronaut由NASA发布为公有领域。来源与摘要写入 `work/integration-phase30/test-images/sources.json`。
2. 执行正常 release 配置的 `cargo test --offline --release --no-run --bin photo-fusion`，保留生成测试 EXE 的原路径与 release DLL 路径。该测试服务只编入测试二进制、限制到本项目 `work/integration-phase30` 的生成目录和最长 3 小时；不接触用户配置或主库。
3. 执行 `python scripts/test-native-scenes.py --binary <fresh-test-exe>`；可加 `--keep` 留给组件/模拟器操作，结束时创建 `work/integration-phase30/http.stop`。实际1000以上分页测试使用原生表中对真实向量的生成行克隆，明确不声称进行1002张不同原图推理。
4. `scripts/test-scenes.py` 是事务/取消/故障检查，使用上阶段生成原生 schema 的副本，桥接响应仅在此处替代；真实服务响应另经 `scripts/test-scenes-contract.ts` 中固定手机 schema解析。

来源：[Lap](https://github.com/julyx10/lap)、[LibrePhotos固定契约](https://github.com/LibrePhotos/librephotos/blob/3735817d309579eb17cd2051f8c353197f62857c/packages/api-client/src/schemas/albums.ts)、[CLIP零样本分类说明](https://github.com/openai/CLIP)、[scikit-image样本许可](https://scikit-image.org/docs/stable/api/skimage.data.html)。沿用原许可证，无新运行时依赖。
