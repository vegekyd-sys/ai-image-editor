# HappyWan Standard

Makaron 模型 ID 为 `happywan`。新请求直连阿里百炼新加坡工作空间的官方 Standard 模型。服务端复用 `DASHSCOPE_API_HOST` 与 `DASHSCOPE_API_KEY`。原 fal 任务保留按任务 ID 回查，不参与新请求的路由。

默认 720p、5 秒、开启原生音频。生成和续写接受 2–45 秒的整数。编辑画面比例和时长跟随第一条源视频，供应商输出可能略短于原长度。向后续写返回新增段。单张图片作为主体参考。首帧、尾帧、双帧、生成自动时长、向前补写和 MOV 输出不在此候选范围内。

| 模式 | 官方参数 `reference_task_type` | 供应商计费长度 |
| --- | --- | --- |
| 文生视频 | `auto` | 输出 |
| 多模态参考 | `reference` | 输出和参考视频 |
| 编辑源片 | `edit` | 源片、额外参考视频和输出 |
| 续写片尾 | `extend` | 源视频和新增段 |

图片最多 50 张，每张 30 MB，每边 240–8000 px。视频最多 10 条，源视频计入数量，每条最多 100 MB、24–60 fps。参考音频最多 10 条，每条 15 MB，支持 WAV 和 MP3。视频和音频分别要求每条 2–45 秒、同类合计不超过 45 秒。续写仅提交视频素材。图片和参考音频不增加供应商费用。

新加坡 Standard 480p、720p、1080p 的输出与输入视频均按每秒 $0.05、$0.10、$0.20 计。45 秒仅图参考的官方价分别为 $2.25、$4.50、$9.00。 [官方 API](https://www.alibabacloud.com/help/en/model-studio/happywan-video-generation-api-reference) · [官方价格](https://www.alibabacloud.com/help/en/model-studio/happywan)

独立 Preview 可通过单次部署参数 `HAPPYWAN_PREVIEW_PRICING=1` 使用候选价格。生产依赖 `media_pricing` 迁移。生成前按已读取的源片和参考视频时长报价并预留积分。复用同一请求 ID 查询已提交任务，确认终态失败后退款。项目方式下使用项目存储保留素材。CLI 独立工具返回渲染结果链接，项目产物走项目入口。

## 历史供应商对照

正式价格行保留常规美元单价。480p、720p、1080p 的输出和输入视频均按每秒 $0.05、$0.10、$0.20 计。fal 的五折活动在北京时间 2026 年 12 月 14 日 08:00 截止，读报价时使用时间点对应的倍率。720p 文生 5 秒为活动 $0.25、常规 $0.50；5 秒输出加 3 秒参考视频为 $0.40、$0.80；编辑 5 秒源片为 $0.50、$1.00；8 秒源片延长 5 秒为 $0.65、$1.30。EvoLink 同口径的公示折后价分别为 $0.475、$0.760、$0.950、$0.475。EvoLink 公示九五折无到期日期，单向延长只计新增段。 [fal 计费](https://fal.ai/models/alibaba/happy-wan/extend-video) · [EvoLink 计费](https://evolink.ai/happy-wan)
