# Seedance 2.6 与 Flash

对照 [标准版](https://evolink.ai/seedance-2-6) 和 [Flash](https://evolink.ai/seedance-2-6-flash) 2026-12-21 定价与十份 OpenAPI。两个显式 ID 分别为 seedance-2.6 和 seedance-2.6-flash。只点名 Seedance 的对话默认使用 Flash 720p，点名 2.5 时默认使用 Eco 720p。明确的型号和尺寸优先，普通 Auto 和旧 ID seedance（2.0）不变。失败不切换供应商。

- 以 ID 加上 -text-to-video、-image-to-video、-reference-to-video、-video-edit 或 -video-extend 请求 EvoLink。首尾帧模式只传一到两张图，单图默认走素材参考。编辑按首个视频时长，固定画幅跟随源，续写传新增时长。Flash 编辑仅一段视频，续写仅一段视频且无其他素材。
- 默认 720p、5 秒、有声。生成与续写使用 4–30 整秒，编辑跟源。两版支持 1080p，标准版支持 4K。高分辨率 MP4 为 HEVC，另可指定 MOV。为在提交前确定费用，不开放自动时长。标准版五条路由（含 Retake 使用的编辑）默认发送 `content_filter: true`。仅当用户明确要求本次开启 Mature Mode 或确认审核失败卡片的付费重试时，传 `false`，EvoLink 放宽过滤并加收 10%，仍会拦截禁止内容。Flash 不支持此字段，保持原价。
- 标准版最多 30 图、10 视频、10 音频。Flash 为 10、5、5。每项视频或音频 2–30 秒，各类合计上限 30 秒，编辑主视频最短 4 秒。按素材实测时长计价。视频参考费率乘以输出秒数与输入、输出较大者之和。无视频只计输出。按公开美元单价和两倍系数向上取整为积分。
- 标准版按官网美元秒价，720p、1080p、4K 无视频分别为 0.293、0.721、1.164，有视频为 0.176、0.434、0.716，合计计费时长向上取整到 0.1 秒。仅 Mature Mode 在积分换算前乘 1.1，720p 5 秒文生视频默认 293 积分，开启后为 323 积分。CLI 询价传 `--content-filter false`，生成或 Retake 传 `--relaxed-content-filter`。
- 在 20261218200000_seedance26_evolink.sql 基础上，发布前应用 20261221090000_seedance26_standard_rates.sql 并回读 9 行标准版价格，保留运营调整及停用状态。仅独立 Preview 使用 SEEDANCE26_PREVIEW_PRICING=1 模拟新费率，停用不回退。
- 所有新路由绑定用户与请求 UUID，任务以 sd26- 或 sd26-f- 开头。回查验证用户、模型和上游回执，再按终态结算。超时、5xx、回执不明只核对原请求，禁止重投。

## Retake

两版均可通过编辑器内的 Agent、MCP 和 CLI 显式选择，默认仍为 Kling 4。选区为源片中的 0.1–15 秒，源片至少 4 秒。短选区会补足 4 秒上下文，计价按提交片段的实测时长，合成只替换选区。默认保留原声，生成声音只替换选区。可提供最多 6 张创意参考图，原生编辑不支持强制尾帧或中间帧。分辨率指编辑片段质量，成片沿用源画幅。

提交前需应用独立的 20261219032000_seedance26_retake.sql 以扩展任务表约束。任务表存储供应商子任务，积分按 video-retake- 根任务预留并在整片交付后结算。查询失败只重查原任务。例子如下。

```sh
makaron video retake --project "$PROJECT_ID" --video source.mp4 --start 2 --end 6 \
  --model seedance-2.6 --reference-image mascot.jpg --audio-mode original \
  --prompt "Edit @video1. Restore the wizard's pixel texture from @image1 and preserve motion." --wait --json
```
