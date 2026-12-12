# Nano Banana 3

Google 在 2026 年 12 月 8 日开放 `gemini-nano-banana-3`。Makaron 模型 ID 是 `gemini-3`，服务端通过 Gemini Developer Interactions API 直连 Google。在编辑器选 Nano Banana 3、在对话中说「用 Nano Banana」，或在 CLI 传 `--image-model nano-banana`，都会使用 3。普通 Auto 优先使用 Flare。Flare 无法满足的兼容超宽画幅、方形 4K、8K 或精确像素请求可由 Nano Banana 3 处理。显式 `gemini-2.1` 继续使用 OpenRouter 的 2.1。Tips 图片预览默认使用 3，`TIPS_PREVIEW_IMAGE_MODEL` 可按环境显式选择。

- [Google 发布说明](https://blog.google/innovation-and-ai/models-and-research/gemini-models/nano-banana-3/)
- [Gemini 图像 API](https://ai.google.dev/gemini-api/docs/image-generation)
- [模型规范与图像 token](https://docs.cloud.google.com/gemini/platform/models/gemini/nano-banana-3)
- [Gemini Developer API 费率](https://aistudio.google.com/docs/pricing#gemini-nano-banana-3)

## 产品入口

| 用户任务 | Makaron 路径 |
| --- | --- |
| 生成、参考图编辑、抠图 | 图片模型选 Nano Banana 3，描述成品。默认 1K PNG。用 `background=transparent` 得到真 RGBA。在项目时间线上从上次保存的版本继续编辑。 |
| 指定大小 | `imageResolution` 接收 1K、2K、4K、8K 或 `WIDTHxHEIGHT`。精确尺寸范围以 0.26–4.2 MP、长宽比 1:8 至 8:1 为准，和比例参数互斥。8K 默认 JPEG，指定 PNG 后只交付实收的 PNG。 |
| 精准局部编辑 | 同时提供底图和同尺寸的二值 PNG。白色为编辑区域，黑色为保留区域。底图需不透明且不超过约 2K。边界混合允许微小像素变化。 |
| 拆图 | 指定 Nano Banana 3，让 Agent 拆开当前图。编辑器生成一张可移动、替换和重排图层的 Makaron 画布。CLI 下载背到前的独立 PNG 文件。已有自动拆层继续使用既有流程。 |
| 可编辑文字 | 指定分层 SVG，支持新图和参考图。SVG 保留文字节点、内嵌图层和局部样式，可下载到设计软件继续编辑。远程字体导入会移除，字体显示取决于使用端字体。 |
| 放大已有图片 | 使用原生 upscale，通过同一个图片工具提交。默认 2K，可选 4K 或 8K。8K 放大需要约 2K 或以上的原始图。 |

输入最多 14 张静态 PNG/JPEG/WebP，计入底图、参考和遮罩，每张限制 15 MiB，总输入限制 24 MiB。原始栅格文件上限 50 MiB，分层 SVG 上限 25 MiB。视频参考和搜索 grounding 只调研了上游能力。Makaron 继续使用项目版本历史，Google 请求设置 `store:false`。

## Nano Banana 3 深度图与法线图

Chat 可直接说「从这张原图分别生成一张深度图和一张法线图」。直接取 PNG 时用以下命令。每张单独计费，两次都传同一张原图。只需一张就只执行对应命令。

```bash
makaron edit --image photo.jpg --nano-task depth --out depth.png --json
makaron edit --image photo.jpg --nano-task normal --out normal.png --json "保留布料褶皱，忽略印刷图案"
```

默认 2K、high 推理，可选 `--image-resolution 1K`。仅传一张底图，不加遮罩、参考图、比例或透明背景。深度图按 Google 彩虹色标估算米制距离，近黑远白，不能直接按亮度取深度或当作精密测量。法线图为相机空间，右、上、朝向镜头为正，原始 RGB 按 `normalize(1-R/127.5, G/127.5-1, B/127.5-1)` 解码，跳过零向量。合成前核对尺寸和轮廓。

保存请求号。若连接中断，可用 `makaron edit --recover-png <原始请求号> --out recovered.png` 只读取回已保存的单张 PNG。未取回时保留请求号，不自动重提。

这两个预设使用 Google [稠密视觉感知](https://aistudio.google.com/docs/image-generation#promptable-dense-visual-perception)的图像加文字输入。CLI 在本地展开预设后调用普通 `gemini-3` 图片编辑，兼容已有托管服务。Agent 和 MCP 也接受 `nanoBananaTask` 的 `depth` 与 `normal`，共用编码指令。每次预检按一张图片计算，按实际用量结算。只读恢复依赖新版服务端。

## 定价与运行

Google 图像输出费率分别约为 1K $0.0336、2K $0.0504、4K $0.1134、8K $0.3402。输入按 $1.50/M tokens，文本和推理按 $7.50/M tokens。拆层按交付层累计。Makaron 预检返回所需积分估算，结算按 Google 报告的分模态用量和 `token_rates` 的独立倍率。

对已发起且结果不确定的请求保留请求号。网页按工具调用 ID 声明请求，托管 MCP/CLI 使用 `imageRequestId`。供应商请求只提交一次。8K、SVG 和分层等大文件通过存储返回原图链接。

```bash
makaron price image --model gemini-3 --operation edit --image-count 1 --resolution 8K
makaron edit --image-model gemini-3 --background transparent --out cup.png '一只陶瓷杯'
makaron edit --image-model gemini-3 --image poster.png --mask mask.png '只修改白色选区中的主标题'
makaron edit --image-model gemini-3 --image poster.png --output-format svg --out poster.svg '保留图层并让标题可编辑'
makaron edit --image-model gemini-3 --image poster.png --nano-task layers --out layer.png
```
