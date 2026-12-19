# Seedance 2.6 与 Flash

对照 [标准版](https://evolink.ai/seedance-2-6) 和 [Flash](https://evolink.ai/seedance-2-6-flash) 2026-12-19 定价与十份 OpenAPI。两个显式 ID 分别为 seedance-2.6 和 seedance-2.6-flash。只点名 Seedance 的对话默认使用 Flash 720p，点名 2.5 时默认使用 Eco 720p。明确的型号和尺寸优先，普通 Auto 和旧 ID seedance（2.0）不变。失败不切换供应商。

- 以 ID 加上 -text-to-video、-image-to-video、-reference-to-video、-video-edit 或 -video-extend 请求 EvoLink。首尾帧模式只传一到两张图，单图默认走素材参考。编辑按首个视频时长，固定画幅跟随源，续写传新增时长。Flash 编辑仅一段视频，续写仅一段视频且无其他素材。
- 默认 720p、5 秒、有声。生成与续写使用 4–30 整秒，编辑跟源。两版支持 1080p，标准版支持 4K。高分辨率 MP4 为 HEVC，另可指定 MOV。为在提交前确定费用，不开放自动时长和加价关闭过滤。
- 标准版最多 30 图、10 视频、10 音频。Flash 为 10、5、5。每项视频或音频 2–30 秒，各类合计上限 30 秒，编辑主视频最短 4 秒。按素材实测时长计价。视频参考费率乘以输出秒数与输入、输出较大者之和。无视频只计输出。按公开美元单价和两倍系数向上取整为积分。
- 发布前应用 20261218200000_seedance26_evolink.sql 并回读 15 行价表。共享环境使用数据库价格，无需设置 SEEDANCE26_PREVIEW_PRICING。已存在的数据库行优先，停用不回退。
- 所有新路由绑定用户与请求 UUID，任务以 sd26- 或 sd26-f- 开头。回查验证用户、模型和上游回执，再按终态结算。超时、5xx、回执不明只核对原请求，禁止重投。

## Retake

两版均可通过编辑器内的 Agent、MCP 和 CLI 显式选择，默认仍为 Kling 4。选区为源片中的 0.1–15 秒，源片至少 4 秒。短选区会补足 4 秒上下文，计价按提交片段的实测时长，合成只替换选区。默认保留原声，生成声音只替换选区。可提供最多 6 张创意参考图，原生编辑不支持强制尾帧或中间帧。分辨率指编辑片段质量，成片沿用源画幅。

提交前需应用独立的 20261219032000_seedance26_retake.sql 以扩展任务表约束。任务表存储供应商子任务，积分按 video-retake- 根任务预留并在整片交付后结算。查询失败只重查原任务。例子如下。

```sh
makaron video retake --project "$PROJECT_ID" --video source.mp4 --start 2 --end 6 \
  --model seedance-2.6 --reference-image mascot.jpg --audio-mode original \
  --prompt "Edit @video1. Restore the wizard's pixel texture from @image1 and preserve motion." --wait --json
```
