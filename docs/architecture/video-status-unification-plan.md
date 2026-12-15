# 视频状态统一重构计划

2026-12-15 12:31 CST · 基于 `claude/agent-video-status-tool`（d34bc8c8，PR #163）的代码盘点

## 一句话

现在“查视频好了没”有 **7 套各自写的服务商分派**、**9 处各自上传成片**、**11 处补封面**，分布在 App 接口、run 接口、定时任务、MCP、旧版 animate 接口和 CLI 里，已经互相走样。
重构后只剩三样东西：

1. **一张服务商表**：怎么查、怎么挂回调；
2. **一个推进函数**：拿到一次观测结果，统一负责写库、转存、封面、失败退款、结算；
3. **三种触发**：服务商回调、有人在看时的轮询、定时兜底。

所有入口（App、run 接口、CLI、MCP、Agent 工具、定时任务）都只是这三样的薄外壳。

## 一、现状盘点（已逐条核对源码）

### 1. 服务商分派写了 7 遍

| 代号 | 位置 | 用在哪 | 和最全版本的差异 |
|---|---|---|---|
| A | `src/lib/video-snapshot-status.ts:239` | App 轮询、Agent 工具 | **最全**：有 piapi；Omni 会带上已存的地址；fal H3 在请求内等 6 秒 |
| B | `src/app/api/agent/run/[id]/route.ts:75` | CLI `chat` / `responses get` | Omni 不带已存地址，**会被误判为失败**；没有 piapi；不处理 Remotion 导出 |
| C | `src/app/api/cron/video-poll/route.ts:109` | 定时任务（每 5 分钟，只扫 >10 分钟的） | 没有 piapi；Google 的 `data:` 地址会被直接存进库 |
| D | `src/lib/skills/get-video-status.ts:36` | MCP `makaron_get_video_status`、CLI `video status <taskId>` | **没有 `mc-` 分支**，Motion Control 会带着前缀去查 Kling；Omni 不带地址 |
| E | `src/app/api/animate/[taskId]/route.ts:38` | 旧版 v1 | 自己一套 |
| F | `src/lib/agent-video-status-tool.ts:57` | Agent 工具 | 只做任务 ID 映射 |
| H | `src/lib/video-snapshot-polling.ts:17` | App | 只决定轮询频率 |

HappyWan 结算这一行，A、B、C 各抄了一遍。

### 2. 成片转存写了 9 遍，封面写了 11 遍

- `uploadVideo` 的调用：A、B 三处、C、E、`agent-tools.ts` 两处、导入一处。
- Omni 的特殊取字节逻辑抄了 6 遍；B 的第三处和 C 没抄到。
- **路径记录不一致**：`uploadVideo` 实际写到 `{uid}/{pid}/videos/{id}.mp4`，但 A、B 在 `videoPath` 里记的是 `{uid}/projects/{pid}/animation/{id}.mp4`。这个字段被 `agent-tools.ts:1332`、`run/[id]/route.ts:467` 用来做媒体身份比对。
- 超分流水线的结果本来就是永久地址，A、B 又重新上传一遍。

### 3. 客户端各轮各的

| 谁 | 频率 | 超时 | 备注 |
|---|---|---|---|
| App 编辑器 | 4 秒（fal H3 前 10 秒内 0.5 秒） | 无 | |
| CLI `pollRun` | 固定 3 秒 | 3 小时 | **忽略服务端给的 `next_poll_after_ms`** |
| CLI `watchRun` | 遵守 `next_poll_after_ms`，否则 5 秒 | — | |
| CLI `pollVideo` | 10 秒 | 600 秒 | |
| Agent `get_video_status` | 10 秒 | 单次最多 240 秒 | |
| CLI `pollMusic` | 5 秒 | 300 秒 | **请求的 `/api/music/{taskId}` 不存在**，只能等到超时 |

同一个视频被 App、CLI、Agent 同时看着时，**每一次轮询都会打到服务商**：3 分钟的视频，光 App 就要查约 45 次。
没人看着时（用户关了页面），要等定时任务：10 分钟后才会被扫到，最慢约 15 分钟才发现完成。

## 二、服务商回调能力（已查官方文档）

| 服务商 | 我们的前缀 | 按请求传回调 | 签名 |
|---|---|---|---|
| EvoLink（Kling 4 / Seedance 2） | `task-unified-` | ✅ `callback_url` | 无 |
| 火山方舟 Seedance | `cgt-` | ✅ `callback_url` | 无 |
| Kling 官方 | 默认、`mc-` | ✅ `callback_url` | 可选（需在控制台开） |
| fal（H3 Max、Sync、超分、fal HappyWan） | `fal-h3max-` `sync3-` 等 | ✅ `fal_webhook` | ✅ ED25519 |
| Gemini Interactions | `google-omni-` | ✅ `webhook_config`（Beta） | ✅ |
| MiniMax | `minimax-h3-` | ✅，但要先通过 challenge 握手，且回调里没有视频地址 | 无 |
| MuleRouter Wan 3.0 | `mr-wan30-` | ❌ 只能在账户里统一配置 | ✅ HMAC |
| 阿里云百炼 HappyWan | `modelstudio-happywan-` | ❌ 只能经 EventBridge 账户级配置 | 无 |
| xAI Grok | `xai-` | ❌ 只能轮询 | — |

结论：
- 大多数服务商都支持回调，值得接。
- 但有三个限制：EvoLink 和方舟的重试窗口只有几秒；好几家没有签名；Gemini、MiniMax、百炼的回调里不带成片。

所以设计上**把回调当作“叫醒”，而不是当作“结果”**。收到回调后，用表里同一个查询函数按任务 ID 回查一次，再走统一的推进函数。好处有三点：

- 每家只需要写“从回调里取出任务 ID”这一行，不用解析各家的结果格式；
- 伪造的回调没有危害，因为最终以回查结果为准；
- 回调丢了也不要紧，原有轮询照常兜底。

## 三、目标结构

```
            ┌───────────── 触发 ─────────────┐
 服务商回调 ─┤  有人在看的轮询（App/CLI/Agent/MCP）├─→ observe(taskId)
 定时兜底  ─┘                                     │
                                                  ▼
                       providers[prefix].poll()  ← 唯一的服务商表
                                                  │
                                                  ▼
                       advanceVideoSnapshot(snap, observation)  ← 唯一的推进函数
                         · 条件更新（只从 processing 往前走，幂等）
                         · 转存（唯一 persistProviderVideo）
                         · 封面（唯一 ensureVideoPosterForSnapshot）
                         · 失败：handleVideoFailure + 退款 + 后续动作
                         · HappyWan / MCP 结算
                                                  │
                                                  ▼
                       数据库里的 video_meta  ← 唯一的真相
                                                  │
         ┌───────────┬───────────┬──────────┬─────┴─────┬──────────┐
     App 接口     run 接口      CLI        MCP      Agent 工具    定时任务
   （各自只是“把 video_meta 映射成自己原来的返回格式”的视图函数）
```

### 1. 服务商表 `src/lib/video-providers.ts`（取代 A–E 的 7 个分派）

每家一条记录，记录里的函数直接复用现有的 `getEvolinkTask`、`getSeedanceTask` 等，一行不重写：

```ts
{ match, poll(taskId, meta), attachCallback?(request, url), taskIdFromCallback?(req) }
```

- 以 A 为基准：A 最全，有 piapi、Omni 带地址、fal 在请求内等待。
- D 里按服务商写的提示文案，搬进 MCP 的格式化函数。

### 2. 推进函数 `advanceVideoSnapshot`

就是现在 `resolveVideoSnapshotStatus` 的核心，再补四点：

- 写库改成**条件更新**：`video_meta.status` 仍为 `processing` 才写。定时任务里已有这种写法，直接复用。这样回调、多个轮询方同时到达也只会处理一次。
- 9 处转存收成一个 `persistProviderVideo`：Omni 取字节、永久地址或流水线结果跳过上传、`videoPath` 与实际路径一致。`agent-tools.ts` 提交时同步完成的分支和 Omni 后台任务也改用它。
- `abandoned` 一律视为终态。
- Remotion 导出的同步逻辑，A 和 C 各有一份，合成一份。

### 3. 各入口变薄

| 入口 | 改成 | 对外返回 |
|---|---|---|
| `/api/video-snapshot/[id]` | observe → 读库 | 不变 |
| run 接口 v2 分支 | observe → 读库 → 原有“永久地址前显示 rendering”的视图映射 | 不变 |
| 定时任务 | 扫“有日子没被查过的 processing”，逐条 observe | 不变 |
| MCP `get_video_status` | 有快照就 observe，没有就用表查，D 的文案做格式化 | 不变（修 `mc-`） |
| v1 animate | 用表查，保留原来写 `project_animations` 的逻辑 | 不变 |
| Agent 工具 | 已经是这个形态 | 不变 |

### 4. 同一任务同一时刻只查一次服务商

在 `video_meta` 里记 `lastPolledAt`。observe 时，如果另一方在 N 秒内刚查过，就直接读库，不再打服务商：

- 接了回调的服务商，N 取 30 秒左右，基本只等回调；
- 没接回调的服务商，N 取 3 秒左右。

这样 App、CLI、Agent 同时在看一个视频时，打到服务商的次数从“每个客户端每次都查”降到“每个任务每 N 秒最多一次”。

### 5. 客户端统一节奏

- 服务端在所有状态接口里给 `next_poll_after_ms`：接了回调的给得长，fal H3 刚提交时给得短。
- CLI 的 `pollRun`、`pollVideo`，以及 Agent 工具，都改为遵守这个值。CLI 里收成一个 `waitUntil()`。
- **Agent 的 `get_video_status` 与 CLI 的 `video status --wait` 对齐**：入参一致（快照或任务 ID）、终态一致（completed / failed / abandoned / missing）、文案同源（D 的格式化）。
- 修 `pollMusic`：改为走已有的音乐状态查询。

### 6. 回调入口 `/api/provider-webhook/[provider]`

- 收到后：验签（有签名的家）→ 取任务 ID → `observe(taskId, { force: true })` → 返回 200。
- 提交时由表里的 `attachCallback` 统一挂上回调地址，每家一个开关，默认关：`VIDEO_WEBHOOK_<PROVIDER>=1`。
- 本地开发收不到公网回调，本地自动不挂，仍然走轮询。
- MuleRouter、百炼需要在服务商控制台做一次账户级配置，需要你来操作；xAI 只能轮询。

## 四、“表现跟线上一致”怎么保证

1. **先锁行为再动代码**：第 0 步写一组表征测试，固定现有的对外输出。
   - 矩阵是“入口 × 服务商前缀 × 状态”。状态包括 processing、完成但仍是服务商地址、完成且已是永久地址、失败、abandoned、快照已删、Remotion 导出中。
   - 服务商一律 mock。把每个入口现在的 HTTP 返回、CLI 输出、MCP 文本、数据库写入都录下来。
   - 之后每一步重构都必须让这组测试逐字节一致。
2. **只有下面这些地方会有意改变行为**，都是现有的 bug，需要你逐条点头：

| # | 现在 | 改成 |
|---|---|---|
| 1 | run 接口把已完成的 Omni 误判为失败并走失败处理 | 按已存地址判完成 |
| 2 | MCP 查 Motion Control 带前缀查 Kling，查不到 | 去掉前缀再查 |
| 3 | A、B 记的 `videoPath` 和实际文件路径不一致 | 记实际路径 |
| 4 | App 接口会把 `abandoned` 的视频重新查一遍，可能改回 completed | `abandoned` 是终态 |
| 5 | 超分结果被重复上传一遍 | 跳过 |
| 6 | 定时任务把 Google `data:` 地址直接存库 | 走统一转存 |
| 7 | CLI `pollMusic` 请求不存在的接口，必然 300 秒超时 | 走真实的查询 |
| 8 | CLI `pollRun` 忽略服务端节奏 | 遵守 |

“永久地址出来前 run 接口显示 rendering、App 接口显示 completed”是两个接口有意不同的约定，**保留**。

3. 每一步都单独开 PR 合进 dev，每一步都用最便宜的模型实跑验收：
   - App 一条、CLI 一条、MCP 一条、Agent 一条；
   - 再加一条回调路径（在 preview 环境用 fal 或 EvoLink 验）。
4. 不上生产，等你验收后再说。

## 五、步骤

| 步 | 内容 | 风险 | 规模 |
|---|---|---|---|
| 0 | 表征测试矩阵 | 无（只加测试） | 中 |
| 1 | 服务商表：A–E 改为查表，纯搬运 | 低 | 小 |
| 2 | 统一推进函数和转存：9 处转存、11 处封面收拢；条件更新；修 #3–#6 | 中（会动写库） | 中 |
| 3 | 入口变薄：run 接口、定时任务、MCP、animate；修 #1、#2 | 中 | 中 |
| 4 | 同任务限频 + 服务端节奏 + CLI `waitUntil`；修 #7、#8 | 低 | 小 |
| 5 | 回调入口 + 各家 `attachCallback`：先 fal、EvoLink、方舟、Kling，再 Gemini、MiniMax | 低（开关默认关，轮询兜底不变） | 中 |
| 6 | 可选：在终态那一个点发事件，推给 App 实时刷新、外部 `callback_url`、Agent 续跑 | — | 另议 |

预计净删代码：run 接口约 250 行、定时任务约 100 行、MCP 分派约 200 行、animate 约 70 行，加上 agent-tools 的两处转存。新增的只有服务商表、回调入口和 `waitUntil`。

## 六、效率能到多少（实话）

| 指标 | 现在 | 之后 | 倍数 |
|---|---|---|---|
| 没人看着时发现完成 | 10–15 分钟（等定时任务） | 回调到达后几秒内 | **约 100 倍以上**（仅限接了回调的服务商） |
| 有人看着时发现完成 | 每个客户端各自 4–10 秒一次 | 回调到达后几秒内 | 约 2–5 倍 |
| 每个任务打到服务商的查询次数 | 每个客户端每次轮询都查，3 分钟视频单 App 约 45 次，多端叠加更多 | 接回调：约 1–2 次；没接：每 3 秒最多 1 次 | **数十到上百倍** |
| 服务商分派 / 转存 / 封面的副本数 | 7 / 9 / 11 | 1 / 1 / 1 | — |

**生成本身的耗时不会变**：服务商出片多久还是多久。

xAI 和没配账户回调的 MuleRouter、百炼只能拿到“限频”这一半收益。

## 七、实际落地（2026-12-15）

- 第 4 步的限频没有写进 `video_meta`，而是用独立的 `video_task_checks(task_id, checked_at)` 表，避免触发快照的实时推送、也不和写 `video_meta` 抢。间隔取 App 轮询节奏的一半（fal H3 刚提交时 250ms，其余 2 秒），单个客户端永远不会被挡。迁移未执行前自动退回原行为。Retake、超分流水线不限频，它们每次都要推进自己的任务。
- 回调只有一个入口 `/api/video-webhook`。回调地址里带“我们的任务前缀 + 签名”，收到后用服务商任务号拼回我们的任务 ID、按任务 ID 找到快照（新增表达式索引），再以 `force` 走同一个推进函数。
- 开关：`VIDEO_WEBHOOK_SECRET`、`VIDEO_WEBHOOK_ORIGIN`（必须是公网 https）、`VIDEO_WEBHOOK_PROVIDERS`（如 `evolink,fal`），三者都配了才挂回调，默认全关。Vercel 预览部署不配 `VIDEO_WEBHOOK_ORIGIN` 时回调到自身（`VERCEL_URL`），并带 `VERCEL_AUTOMATION_BYPASS_SECRET` 穿过访问保护；生产永远不带绕过参数。
- 这一版挂上的：EvoLink（Seedance 2、MAGI-2、Kling 4）、fal（H3 Max Turbo、Sync 口型）。暂未挂：Gemini（Beta）、MiniMax（要握手）、方舟直连（当前不走）、超分流水线（任务 ID 对不上快照）、MuleRouter / 百炼（只能账户级配置）、xAI（不支持）。
- 没有快照的 MCP 任务收到回调后不处理，仍由定时任务结算。
- 两个迁移已于 2026-12-15 16:2x CST 在共享库执行（索引用 CONCURRENTLY 单独建），并记入 `supabase_migrations.schema_migrations`：`20261215140000_video_task_checks.sql`、`20261215141000_snapshot_video_task_index.sql`。旧代码不读这张表；索引让回调按任务号找卡片走索引扫描。
- 独立审查后补的：run 接口查状态时不再顺带跑 Remotion 导出；定时任务一律强制问服务商再判超时；没写进库的完成按库里的状态回答（不会把已取消/已失败的卡片说成完成）；转存只完成 processing/completed 的卡片；超分流水线带上实测宽高；找不到所有者的卡片照旧 30 分钟超时；Agent 报告完成前最多等 30 秒让别人的转存落地。
- 已知未处理：EvoLink 回调的任务前缀是空串，所以它的回调签名对所有 EvoLink 任务都有效；最坏情况只是被人用来刷查询（结果一律回查，伪造不了），开回调前可以再收紧。

## 八、验证记录（2026-12-15）

### 1. 影子对拍：线上代码 vs 新代码

线上 www 实际跑的是 dev 的 `df760b97`（CLI 部署），不是 main，所以以它为旧代码。

- 样本：近 120 天的真实视频卡片按服务商×状态分层抽 162 张，覆盖 EvoLink、MuleRouter、fal H3、HappyWan、MiniMax、Omni、Sync、xAI、Retake、超分流水线、Remotion 导出等。已完成、已失败的卡片再各造一份"处理中"的副本，让两边都去真实问一次服务商。近期没有数据的 Ark、Kling 运动控制、Kling 直连没覆盖。
- 做法：同一个测试脚本分别放进两份代码，跑 App 状态接口、MCP 状态、定时任务、Agent run 接口四个入口。服务商请求旧代码真实发出并录下，新代码回放同一份响应。写库、退款、上传、封面、Retake/流水线推进全部只记录不执行，非 GET 请求一律拦截。
- 结果：1,091 次入口调用里，925 次行为完全一致。剩下 166 次逐组归因：
  - 133 次是预期或统一带来的变化：
    - 写库加条件；`videoPath` 改成真实存储路径。
    - 定时任务给普通服务商存永久副本。
    - run 接口和 App 一致（记录 `providerUrl`；HappyWan 存好前保持处理中；Remotion 从导出任务结算；过期的 Omni 占位卡失败并退款）。
    - 流水线完成不再重新下载。
    - Retake 不再重复修封面，不再多调一次退款（Retake 模块自己处理，原来那次调用本来就是空操作）。
  - 33 次是测试脚本的问题：线上定时任务里 Retake/流水线的动态导入拿到了真模块，没有可比性，这部分靠读代码和单元测试覆盖。
  - 5 次是线上的 bug：run 接口遇到已过期的服务商地址，会把对方的 403/404 错误页当视频存进存储，并标成 1080×1920 已完成。新代码会拒绝存非视频内容。
- MCP 的 311 次输出全部一致。新代码没有发出任何旧代码之外的服务商请求。

### 2. 预览部署上的真实验收

预览地址 `ai-image-editor-git-claude-video-st-adb345-vegekyd-sys-projects.vercel.app`（分支级预览变量：`VIDEO_WEBHOOK_SECRET`、`VIDEO_WEBHOOK_PROVIDERS=evolink,fal`），用测试账号：

- **EvoLink 回调**：Kling 4 Flash 3 秒。提交约 95 秒后回调到达，同一请求里存好永久副本（720×1280）并生成封面。这段时间预览上没有任何状态轮询，限频表为空，所以完成完全由回调推动。
- **fal 回调**：H3 Turbo 5 秒 480p。约 10 秒后回调到达并存好（480×832）。
- **取消后回调**：卡片取消后回调照常到达（200），卡片仍是已取消，没有复制、没有复活。
- **限频**：同一卡片 3 个并发请求，只有 1 个问了服务商，另 2 个直接读卡片并带"4 秒后再查"；间隔够了以后再查一次服务商。
- **失败只退一次**：用测试账号自己一个真实失败的 fal 任务做"处理中"卡片（标记扣 1 点）。3 个并发请求后卡片变失败、`refunded=true`，余额 8227→8228，恰好 +1；失败卡片带"改安全点重试"等下一步。
- **Retake**：对 3 秒成片重做 1–2 秒。CLI `responses get --wait` 79 秒等到完成，返回存储地址和 720×1280，卡片有封面。
- **App 界面**：浏览器打开预览项目页，新卡片从处理中自动变成完成并能播放。页面约每 4 秒查一次，共 35 次；17:13:37 回调存好，下一次查询拿到完成。
- **MCP 状态文案**与线上一致。

### 3. 发现但不在本分支处理

- 线上已有 5,354 张视频卡片（近 30 天 1,009 张）的 `videoPath` 写成了不存在的 `…/projects/…/animation/…`。`media-sandbox`、`agent-tools` 会读这个字段，需要单独排查影响并修数据。
- MCP 用 `remotion-export-`、`fal-kling4-` 任务号查状态时会落到 Kling，返回"找不到任务"。线上和新代码一致，属于既有缺口。
- MuleRouter、百炼要在它们的控制台配账户级回调，还没配。生产要开回调需要配上述三个变量。

