# MAGI-2.5 经 EvoLink 接入与实测

2026-12-31 · B-20261230-sand-magi25 · 分支 `codex/magi25-evolink-b20261230`，起点为核对过的 `origin/dev`（`b96a1827`）。

**建议保留为显式候选，暂缓发布。** 文生视频、首尾帧、图视频音频混合参考三条任务均按指定模型完成，已保存并重新读取。续写对照中，2.5 用时更短，代价更高。单组样本未显示角色一致性的明显优势。商用授权范围与发布环境验收仍待确认。

## 调用合同

- [EvoLink 能力及价格](https://evolink.ai/magi-2-5)。Makaron 显式 ID 为 `magi-2.5`。保留 `magi-2`、Auto、既有默认和其他模型的 fallback。提交走 `POST /v1/videos/generations`，回查走 `GET /v1/tasks/{id}`。结果未知时只查原请求和原任务。
- [文生视频](https://evolink.ai/docs/en/api-manual/video-series/magi/magi-2.5/magi-2.5-text-to-video.json) 无媒体时用 `magi-2.5-text-to-video`。
- [首帧或首尾帧](https://evolink.ai/docs/en/api-manual/video-series/magi/magi-2.5/magi-2.5-image-to-video.json) 选择 `imageWorkflow=image-to-video`，按输入顺序给 1 或 2 张图，走 `magi-2.5-image-to-video`。此时不混入音视频。单首帧有自动测试，真实生成使用首尾两帧。
- [多模态参考](https://evolink.ai/docs/en/api-manual/video-series/magi/magi-2.5/magi-2.5-reference-to-video.json) 有媒体时默认走 `magi-2.5-reference-to-video`。图片最多 50 张，每张小于 30 MB、每边 16–10,000 像素、最高 16 MP。视频最多 10 段，每段 MP4/MOV、H.264/H.265、最多 200 MB。音频最多 10 段，每段 WAV/MP3、最多 15 MB。音视频各段 2–30 秒，分类型分别合计最多 30 秒。只测过下表规模，未压测最大组合。
- 均需非空提示词，至多 20,000 字符和 60,000 UTF-8 字节。输出固定 1080p、4–30 整秒，默认 5 秒。画幅支持 auto、16:9、9:16、1:1、4:3、3:4、21:9。同步声音默认开启，可关闭。
- 参考原片生成下一镜或描述变更可用。若只需从原片末帧起步，可截取末帧作首帧。两种方法均返回新片，无法承诺原时轴、局部保真、原声或自动拼接。EvoLink 本次核对的三条合同未提供专用 edit、extend 或 retake。拒绝这些请求并保留模型选择。[WaveSpeed 编辑](https://wavespeed.ai/models/sand-ai/magi-2.5/video-edit) 和 [前后续写](https://wavespeed.ai/models/sand-ai/magi-2.5/video-extend) 属于独立接口，本次未接入。

## 实测与成本

专用测试项目为「QA · MAGI-2.5 · B-20261230 · paper theatre」。未找到可复用的同题旧版完整素材，先生成纸偶原片，再把同一份图片、视频、音频、提示词和顺序交给新旧两版。以下耗时分别取 EvoLink 回执 duration 和本地开始提交至首次观察到完成的间隔，后者包含预检与轮询等待。

| 样片 | 请求输出 | 输入 | 供应商耗时 | 本地观察 | 回执美元 | Makaron 积分 |
| --- | ---: | --- | ---: | ---: | ---: | ---: |
| text.mp4 · 2.5 文生 | 5 秒 | 无 | 87 秒 | 97.8 秒 | 0.40 | 80 |
| frames.mp4 · 2.5 首尾帧 | 4 秒 | 原片首尾图，关闭声音 | 92 秒 | 110.6 秒 | 0.32 | 64 |
| reference.mp4 · 2.5 参考续写 | 5 秒 | 2 图、2 段视频、1 条 WAV | 111 秒 | 126.3 秒 | 0.64 | 128 |
| baseline.mp4 · 2.0 同题对照 | 5 秒 | 相同参考及提示词 | 203 秒 | 208.6 秒 | 0.36 | 80 |

- 三笔候选共 1.36 美元、272 积分。加上旧版对照，媒体共 1.72 美元。受控 Skill 路由预检使用 DeepSeek Flash，按未缓存输入 64,887、缓存输入 479,488、输出 7,023 tokens 和仓库费率估算约 0.031 美元。**本轮合计约 1.75 美元**，未计基础设施费用。项目中四笔预扣记录都为 completed，共 352 积分。积分与供应商费用是两套口径，不相加。旧版该笔回执 0.36 美元，Makaron 按现有 0.40 美元成本估算扣 80 积分，需另行核对，未改旧价。
- 2.5 按请求输出每秒 0.08 美元，另收实测参考视频每秒 0.05 美元，图和音频无附加费。混合样本含 2.4 + 2.4 秒视频，5 × 0.08 + 4.8 × 0.05 = 0.64 美元。先求和，最后一次向上取整为积分。CLI 同参数报价 128 积分，测试覆盖 4.81 秒为 129 积分、上限不足和价目缺项拦截。
- 四条均为 1920×1080、H.264、25 fps。首尾帧文件长 4.24 秒、无音轨，其余文件长 5.20 秒、AAC 双声道。原片是狐狸碰铃一次，兔子鞠躬。静音首尾帧出现双角色同时鞠躬。两版续写均保留左红狐、右蓝兔、中央铜铃和薄荷色舞台，动作主体换成兔子，能听到两下铃声，狐狸鞠躬。2.5 背景杂音较少，爪尖和铃铛的接触仍有偏差。两版开场都重置了姿态，不能当作无缝接片。仅一组对照，耗时与质量观察不外推。
- 当原片再次作为参考，按文件 5.2 秒计，不能沿用生成时的 5 秒。内置浏览器单独运行实际 AnimateSheet，选择保存原片时 5 秒输出报价为 132 积分，再加 2.4 秒片段为 156 积分。报价与提交均实测视频，提交重新检查积分上限。

## 验证边界

1. 本地调用 Makaron 的 video-snapshot POST 和实际预扣、EvoLink、回查、结算及原片转存代码。因共享库尚无新价目，仅在验证进程中按本分支 SQL 注入该行读取结果。服务端扣款、生成和存储均为真实调用。旧版对照走 submitMcpVideo，单独保留样片，未加到时间线。
2. 三条候选的供应商回执模型与请求逐一匹配。鉴权重新读取项目媒体，三条均已完成，有永久 CDN 视频和海报。重新下载、检查音视频流、抽帧及试听，在浏览器同步播放两版。相同 billingRequestId 重放混合参考返回原任务及快照，项目账本未出现第二笔。
3. 隔离 PGlite 环境两次执行候选迁移，读回唯一启用行，含更新时间、1080p、generate、0.08 / 0.05、50 张免费图片与 2 倍系数。用仓库 20261107223000 的预扣、提交确认和结算函数，余额底层函数替换为记账桩。提交拒绝、异步失败在重复通知后都只有一次扣 128、一次退 128，已完成后迟到的失败未触发退款，未知状态保留预扣。未人为制造线上失败。
4. 定向 Vitest 22 文件 254 项、TypeScript、四语检查、CLI 测试、Skill 构建与一致性检查均通过。六个通用 Skill 实时路由预检全部通过，媒体操作为零。CLI 0.17.52 仅为本地候选。未在完整 Preview 上跑自然语言问价与生成、旧 animate 独立付费生成或全站重开。

```sh
pnpm exec vitest run magi2 mcpVideo videoModel videoSnapshot modelPriceTool mediaPricing.test modelPriceCliRoute agentPromptPolicy iosAnimateSheet videoBillingBoundary seedance26 videoPollRemotion evolink klingMcp
pnpm exec tsc --noEmit --incremental false
pnpm run check:i18n-ui
pnpm --dir packages/makaron-cli test
pnpm run build:skill-sync
pnpm run check:skill-sync
makaron price video --model magi-2.5 --duration 5 --video-reference-count 2 --reference-video-seconds 4.8 --image-count 2 --audio-reference-count 1 --json
```

## 发布前核对

- [Sand AI 条款](https://sand.ai/terms-of-service/) 第 3、4、7 节涉及平台范围、接口转售限制及输出权利。所见文本点名 MAGI-2，不能据此认定经中间商调用 2.5 的全部权限。集成到自有产品和提供直接 API 访问的许可边界不同，输出权利的转让范围也不能保证独占或无侵权。[EvoLink 条款](https://evolink.ai/terms) 对未经许可转售 API 有限制。须书面确认上游授权链、付费 Web / CLI / MCP 的交付方式、白标或代理边界、输出商用和地域范围、对比评测及训练限制。
- 明确用户素材、肖像与声音权利，核实分包处理方、跨境处理、保存时长、训练使用与删除政策。不得把上游直接客户的承诺自动扩展到代理链路。
- 发布获授权后再执行共享价目迁移并回读。按同一候选提交在独立 Preview 验证网页、Agent 与 CLI，检查普通生成不调询价工具、单纯问价无媒体提交、异常时只回查原任务、保存重开及多文件极限下的耗时和内存。再按发布清单处理合入、部署与 CLI registry 全新安装。

## 复现提示词

### 原片

A single locked-off wide shot of a handcrafted paper theatre. Two distinct origami animals stand side by side on a pale mint stage: a vermilion fox with a white chest on the LEFT, a cobalt blue rabbit with long ears on the RIGHT. A small brass bell sits between them. The fox taps the bell once with its paw. A bright metallic ding. The rabbit raises both ears and bows. Keep both in frame. Soft studio light, audible paper rustle. No cuts, writing, dialogue or music.

### 首尾帧

One continuous silent wide shot. The red origami fox on the left and the blue origami rabbit on the right bow deeply to each other together, then return to the final pose. Keep both on screen with the brass bell in the middle. No text.

### 两版相同的续写

Continue after the end of Video 2. Video 1 and Video 2 show the same stage in chronological order. Keep both origami animals exactly as in Image 1 and Image 2. Locked wide shot. This time the cobalt blue rabbit on the RIGHT taps the bell twice with its paw. Two clear metallic dings like Audio 1. The vermilion fox on the LEFT bows in response. Keep their body colors, markings, positions, and the mint paper stage. No cuts, dialogue, text or music.
