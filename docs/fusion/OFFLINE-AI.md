# Photo Fusion 0.68.0 离线检索预览

## 在电脑上试用

在图库中导入测试照片，在左侧「搜索」里确认「搜索图库」选中「本地索引 · 离线搜索」。再打开 **设置 → 搜索 → 离线检索**。本机预览使用独立的应用目录。请保留整个程序目录，单独复制可执行文件会缺少模型和运行库。

1. **搜画面**。在 Chinese-CLIP 旁点「更新索引」。完成后在照片搜索框输入「红色双层巴士」。自动模式在已有中文向量时使用 Chinese-CLIP，正在建索引时只会搜到已经处理的照片。未建立中文索引时，若已安装太乙，自动模式用太乙搜索已有的基础照片索引。也可手动选择「太乙 · 轻量」或「沿用原设置」。
2. **搜图里的字**。需要时再为「图片文字 · OCR」点「更新索引」，然后搜索 `文字:杭州西湖`、`文字：发票` 或 `ocr:Photo`。按连续文字匹配，忽略英文大小写。当前针对水平印刷文字，每张最多处理 96 个候选框，竖排、倾斜、小字和手写内容可能漏识别。识别文字以明文保存在本机图库数据库内，也可能进入图库备份。请按原片的保密要求保管数据库和备份。
3. **中途停止**。一次处理一种索引。点「暂停」后等待当前照片处理完成。重启、切换图库或添加照片后，再点「更新索引」即可补齐缺项。外部替换或移动原片后，先刷新图库再更新索引。跳过的文件请检查原片是否可读，修复后重试。
4. **加速**。默认使用 CPU。支持 DirectML 的 Windows 构建可勾选显卡优先，仅影响新处理的中文图像向量。启动时会交替输入两张内容不同的测试图，与 CPU 输出逐一比较。如设备不可用或精度检查失败，将切换至 CPU 并在进度下说明。更新索引没有缺项时不会加载视觉模型。
5. **人物与手机**。装有新人物模型且尚无人脸向量的图库使用 YuNet 和 SFace。保留原有人脸向量的图库沿用旧模型，分组时忽略不同维数的配对。无需重置旧人物。已连接的手机通过配套的电脑服务检索授权范围内的照片，查询内容会传到该电脑。无需将新模型放进手机。旧版服务沿用基础检索协议。

中文 B/16 图片向量和识别文字保存在图库的独立表内。英文和以图搜图继续使用原有 B/32 图片向量。索引属于各自图库，中文选项和加速偏好由同一应用目录下的图库共用。缺少中文包时可继续使用基础功能。应用在推理时读取本地文件，不向模型提供方发送照片。

## 准备可选模型包

本地预览已备好四个模型包，运行时无需 Python。源码构建者可在应用关闭时用下列脚本分别准备 `cnclip`、`taiyi`、`ocr` 和 `faces`。把示例中的 `dist` 换成可执行文件所在目录。已有目标目录时脚本会停下，避免覆盖。

```sh
python -B scripts/prepare-offline-ai.py cnclip --cache work/ai-cache --output dist/models/offline-v1
python -B scripts/prepare-offline-ai.py taiyi --cache work/ai-cache --output dist/models/offline-v1
python -B scripts/prepare-offline-ai.py ocr --cache work/ai-cache --output dist/models/offline-v1
python -B scripts/prepare-offline-ai.py faces --cache work/ai-cache --output dist/models/offline-v1
python -B scripts/test-offline-ai.py
```

导出验证环境为 Python 3.12.5、torch 2.12.1、transformers 5.12.1、tokenizers 0.22.2、onnx 1.22.0、onnxruntime 1.27.0、numpy 2.4.6、requests 2.34.2。脚本直连下载，核对源码中固定的 SHA-256，使用本地加载器导出 ONNX opset 17。中文编码器通过原模型数值对照后生成 ready.json。应用加载模型时复核本地清单。只使用可信来源的程序及模型包。Windows 加速构建需为 Cargo 启用 `offline-directml` 特性并提供兼容的 [DirectML 运行库](https://onnxruntime.ai/docs/execution-providers/DirectML-ExecutionProvider.html)。

## 来源与适用范围

- [Chinese-CLIP](https://github.com/OFA-Sys/Chinese-CLIP) 使用 [ViT-B/16](https://huggingface.co/OFA-Sys/chinese-clip-vit-base-patch16) 图文双编码器，单独建立中文向量。下载源为 ModelScope 的 AI-ModelScope/chinese-clip-vit-base-patch16。
- [太乙](https://huggingface.co/IDEA-CCNL/Taiyi-CLIP-Roberta-102M-Chinese) 使用中文 RoBERTa 102M 文本编码器，与现有 [CLIP](https://github.com/openai/CLIP) ViT-B/32 图片向量配对。下载源为 ModelScope 的 Fengshenbang/Taiyi-CLIP-Roberta-102M-Chinese。
- [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) PP-OCRv5 中文移动版检测和识别模型来自 [RapidOCR](https://github.com/RapidAI/RapidOCR) 的 RapidAI/RapidOCR v3.10.0 ONNX 包。识别字典从模型元数据提取，应用自行完成候选框提取和解码。
- OpenCV Zoo 的 [YuNet 2023mar](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) 和 [SFace 2021dec](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface) 使用本地 ONNX 推理、五点对齐和 128 维归一化特征。沿用项目已有的 Chinese Whispers 聚类。旧图库仍需对应的 [InsightFace](https://github.com/deepinsight/insightface) 模型文件。

本次源码变更不包含权重、图库或照片。使用和分发模型前请分别核对各发布方对代码、权重及用途的条款。

## 对照结果与边界

同一批 1,000 张公开 COCO 测试照片，100 条固定中文描述，另用 100 条改写短语对照。表中为指定目标照片出现在前 1、5、10 名的查询条数。每个查询只认一个指定目标。

| 本地模型 | 固定描述 | 改写短语 |
| --- | --- | --- |
| Chinese-CLIP B/16 | 56 / 86 / 90 | 37 / 74 / 87 |
| 太乙 + CLIP B/32 | 39 / 69 / 86 | 33 / 61 / 76 |
| 原多语言模型 | 34 / 67 / 77 | 19 / 47 / 67 |

这是编码器离线排序对照，未应用界面阈值。结果只描述这组查询，不能直接推算个人图库命中率。Windows 原生窗口另用 17 张公开测试照片和 1 张生成的文字图验收。暂停后保留了 2 项，重启后补齐其余 16 项。设备曾返回重复向量，加入交替输入的精度检查后，本次自动回退至 CPU。18 项特征均不同，逐项对比独立 ONNX Runtime CPU 输出的最低余弦相似度为 0.99983。原有 B/32 索引内容未变化。切换太乙和自动模式均找到了指定巴士，英文查询及中英文图片文字检索也找到了目标图。新人物索引扫描 18 项，记录 7 个人脸特征，仍需独立评估人物分组准确率。

手机桥接测试使用模拟宿主，覆盖协议、授权过滤和异常响应。本次没有进行实体手机与新版电脑的联机验收，也未证明显卡在其他设备上的性能。
