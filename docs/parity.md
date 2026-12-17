# 与桌面端对齐（11 维）

对照对象：中国移动云盘 Android 13.4.2（`assets/ai-helper.zip`）。证据见 `../protocol.md` 与 `reverse/mcloud/`。

| 维度 | 桌面端行为 | 插件行为 | 差距 | 结论 |
|---|---|---|---|---|
| 会话生命周期 | 一段对话一个 `sessionId`，随帧返回并回传 | 每轮无 sessionId，由上游新建；帧里的 `sessionId` 只用于图片二段式 | 无（宿主不提供会话持久化） | 已对齐 |
| 流式中发消息 | 输入区禁用，不支持 steer | 不支持；新请求独立 | 无 | 不适用 |
| 会话标题 | 服务端给 `title`，App 展示 | 宿主管标题 | 无 | 不适用 |
| 历史与上下文 | 全文 `dialogue` 递增，超 `maxInputLength` 报错 | 当前轮进 `dialogue`，历史进 `prompt`（不校验长度） | 位置不同，模型可见内容一致 | 已对齐 |
| 附件 | 上传云盘后挂 `fileId`，3=图片 5=文档 | 同字段；支持 data URI 与公网 URL；PNG 先校验块结构与 CRC，坏 CRC 无损修复 | 无 | 已对齐 |
| thinking | `enableModelThinking` 布尔，`reasoningContent` 增量 | 按 `enableSetThinking` 固定开；JSON 与 SSE 同时写 `reasoning_content` 与 `reasoning` | 无档位（上游确实没有） | 已对齐 |
| 模型目录 | 13 聊天 + 2 图片；视频模型另有 3 个 | 13 聊天 + 1 可路由图片（`Wan2.7-Image` 未验证可路由不列）= 14 个；`agent/list.modelList` 非空优先，缺失/为空或过滤后无有效条目时回退 `config/get.modelList`，`config/get` 失败不拖垮聊天白名单，两路都无可用模型且无错误才报错；显式禁用字段 `enabled`/`enable`/`disabled`/`available`/`unavailable`（布尔 trim/lower、字段名大小写兼容），禁用项不列且请求本地拦截；图片只保留未禁用且实测可路由项，过滤后不回退未验证条目；仅无凭据用兜底表，鉴权失败报 signIn expired，上游 200 全部禁用时不回退 last-good（403 `allModelsDisabled`），上游故障才用 last-good（`stale`）并保留本次明确禁用集合、从 stale 目录剔除禁用项；视频不列（契约不完整 + 额度不足）；公开 id 全部干净 slug，显示名含 id 字母数字，`api.id` 保留上游 code，旧 id/描述仅作请求别名；Seedream 公开 id/显示名与 raw id 子串重叠属已知未验证限制（兼容保留，宿主 rawId 规则未验证）；满 1M 写 `limit.context=1000000`，不满 1M 保留真实值并写 K tag（已有 tag 含满 1M/图片分支裁剪 ≤16 字且代理对安全）；`limit.output` 仅 context ≥ 32768 时按文档实测下界写 32768（来源 `docs/protocol.md` 八）；`tokenRatio` 正数写 `rate`，`paid:false` 标 `free`；不贴可用性标签 | 视频缺口 | 未对齐 |
| 额度 | `RHR135` 的 `benefitValue`/`benefitUsed`，单位 Token，按月；会员等级来自 `queryUserBenefits` | 同一接口，画条 + `marker`；`plan` 取 `memberLvName`（本账号为空） | 无 | 已对齐 |
| 错误与重试 | 200 + 业务码；空流重试 | 401 带 `X-Magpie-Sign-In: expired`；403 三分类（`risk_control`/`content_filtered`/`permission_denied`）+ 中文提示；429 透传 `Retry-After` 并记账号冷却（重复命中递增）；非法参数 400、忽略参数写 `x-magpie-ignored-params`、`response_format` json 明确 400；SSE 首包/空闲超时、stop/[DONE] 停读；空流重试 1 次；错误脱敏 | 无 | 已对齐 |
| 会话管理 | 新建、改名、删除、置顶 | 宿主负责 | 无 | 不适用 |
| 未用到的网关方法 | PPT 轮询、知识库、搜索卡片、视频任务 | 不调用，只记录在 `endpoints.json` | 无 | 不适用 |

## 工具调用（补充）

上游没有原生工具协议（`tool_choice`/`tool_calls` 全量 0 命中），插件用提示词模拟（每次请求一次性 `request_id`、转义历史标签、工具结果图片迁移到后续 user）。2026-12-16 真机：`huoshan_deepseek_v4_1_flash`（公开 id `deepseek-v4.1-flash-1017`）非流/流式工具调用 200 `finish_reason=tool_calls`，`role:"tool"` 回传第二轮 200 `stop`；工具结果图片迁移有假 upstream 端到端测试。这一维不在 11 维表内，单列在此以免误读为「原生」。
