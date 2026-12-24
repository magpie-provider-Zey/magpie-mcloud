# 云盘「AI 空间 / 灵犀」协议笔记

每条实现都有证据。证据分三级：**抓包实证**（真实账号经插件链路）、**反编译实证**（APK 内 JS/Dex 的文件与偏移）、**配置实证**（接口字段原文）。未标注的结论不得当事实使用。

## 一、来源

| 项 | 值 |
|---|---|
| 版本 | 中国移动云盘 Android 13.4.2（build 30134229，2026-12-10） |
| 下载 | `POST https://m.mcloud.139.com/ycloud/ad/getAdvertInfo {"adpostid":2701}` → `https://yun.mcloud.139.com/mCloud/mCloud_13.4.2_30134229_000.apk` |
| 文件 | 329 770 661 字节，SHA256 `b0a5e894f565281ab92f203cd5a2a4be7d79173c28845921a01ab0ebf68b59d8` |
| AI 前端 | `assets/ai-helper.zip` → `ai-helper/assets/indexed608ef9.js`（3.5 MB，Vue3 + Vite） |
| 原生 | `classes.dex`（294 MB，单 dex），用于字符串扫描 |
| 接口清单 | `docs/reverse/mcloud/endpoints.json` |
| 原始帧 | `docs/reverse/mcloud/captures/`（真实账号） |
| 对账 | `docs/reverse/mcloud/reconcile.md` |

## 二、通道与端点

灵犀通道用 SSE。请求 `POST {routerMap.ai}/api/outer/assistant/chat/v2/add`，兜底 `https://ai.yun.139.com`。App 的基址是 `${pl.ai}/api/outer`（`@128081`），本插件只实现灵犀；MClaw 是 WebSocket 订阅通道，不做。

请求头：`Authorization: Basic base64(前缀:手机号:令牌)`、`x-yun-api-version: v1`、`x-yun-app-channel: 101`（AI_HELPER 的 `sourceChannel`，`@1909xxx`）、`x-yun-client-info`、`x-yun-tid`（每次一个 UUID）、`Accept: text/event-stream`。`config` 系列用 v2。

## 三、请求体

`dialogueInput` 的字段以 App 的 `getAddChatData` 为准（`@3301947`）：

| 字段 | 结论 | 来源 |
|---|---|---|
| `dialogue` | 当前轮文本；上限等于当前模型 `maxInputLength` | 抓包 |
| `prompt` | 自由提示位，不参与长度校验；插件放 system、历史、工具清单 | 抓包 |
| `command` | `{command, subCommand, entityMap}`；`{command:"002"}` 是文生图 | 反编译 `@3301947` + 抓包 |
| `attachment` | `{attachmentTypeList, fileList[{fileId,name}]}`；3=图片，5=文档，10=个人云盘文件 | 反编译 `@3158129`、`@3158752` |
| `enableModelThinking` / `enableForceNetworkSearch` | 布尔；能力位与账号开关相乘 | 反编译 `@2036595`、`@2041591` |
| `versionInfo.h5Version` | 13.4.2 为 `3.5.2` | 反编译 `@1909xxx` |
| `toolSetting.imageToolSetting.enableLlmDescribe` | App 固定 `true`；服务端替非视觉模型描述图片 | 反编译 `@3157001` |

请求体没有模型字段。模型是账号级状态，改模型调 `POST /api/adapter/assistant/agent/config/set {agentModelCode}`。

OpenAI 兼容参数 `max_tokens`、`max_completion_tokens`、`temperature`、`top_p`、`stop` 上游没有对应字段：插件先校验类型与范围（非法值 400），合法值仍忽略，并在响应头 `x-magpie-ignored-params` 列出；`response_format` 只接受默认文本，`json_object`/`json_schema` 明确返回 400。图片 `/v1/images/generations` 的 `response_format` 支持 `b64_json`（默认，立即下载）与 `url`（不下载，直接返回上游签名地址），其余值 400。聊天与图片生成按上游默认行为执行。

### 长度与耗时

`dialogue` 的字符上限等于 `maxInputLength`，超了返回 HTTP 200 + 帧 `code 10030301`。实测（2026-12-05）：DeepSeek-V4.1-Flash 39500 通过、40000 拒；九天 8555 通过、12034 拒；Qwen3.8-Max 45000 通过。`prompt` 不校验：13 个模型 45000 字符全部正常，840000 字符也正常。

同样 16000 字符，放 `dialogue` 约 12 秒，放 `prompt` 约 3 秒。历史因此放 `prompt`。

历史预算默认 840000 字符（`historyBudget`）。超出时从头部丢弃，保留最近内容，并在开头留「更早的历史已省略」标记。

服务端意图路由只读 `dialogue`。当前轮仍在 `dialogue`，所以当前轮的功能卡片照旧触发；历史进了 `prompt`，不参与路由。

## 四、响应

每行一个 `data: {…}`。`flowResult.outContent` 与 `reasoningContent` 是**增量**，拼接才是全文（实测 60 帧拼出完整回答，见 `captures/chat-text.sse`）。收尾看 `finishReason:"stop"` 或 `isTypeWriteEnd`。

流式收尾与超时：`readSse` 支持多行 `data:` 拼接；收到 `finishReason:"stop"` / `isTypeWriteEnd` 或 `data: [DONE]` 后立即停止读取并取消上游 reader，不等连接关闭。无尾换行的最后一行在 done 分支处理后清空缓冲（避免纯文本/JSON/SSE 回调两次导致文本与 usage 翻倍）；缺 content-type 或 `text/plain` 响应按 SSE/JSON/纯文本分类，`data:`/`:` 开头普通文本按纯文本保留，不误判为 SSE、不追加 `[DONE]`、usage 不变。默认首包 60 秒、空闲 120 秒超时（超时 504 `upstream_timeout`），不再有 300 秒整请求硬上限。
响应 `model` 回显规则：统一改写为请求的公开模型 id（公开 id / 旧 id 别名 / 上游 code / 显示名 / `mcloud/` 前缀都归一；请求未带 model 时用解析到的当前模型公开 id）；上游帧缺 `modelType` 时不返回空串，回退请求/当前模型公开 id；流中换模型、未知上游值也不透传 raw id，首个 role 帧、delta/reasoning/tool 帧、收尾 usage 帧与非流式同一规则。思考内容同时写 `reasoning_content` 与 `reasoning`。

| 字段 | 含义 | 来源 |
|---|---|---|
| `flowResult.resultType` | 1 大模型、2 富文本、3 搜索、4 图片、13 视频、15 图文混排、16 视频创作、17 图文搜人 | 反编译 `resultTypeMap` `@1901xxx` |
| `flowResult.fileList[]` | 图片结果：`{fileId, category:"image", content:URL}` | 抓包 `captures/image-generation.json` |
| `flowResult.modelType` | 实际回答的模型 | 抓包 |
| `outputCommand.command` | 意图指令，见下表 | 反编译 `INTENTION_COMMANDS` `@1902422` |
| `outputCommand.subCommand` | 子意图 | 反编译 `SUB_INTENTION_COMMANDS` `@1902xxx` |
| `leadCopy.promptCopy` | 卡片文案（用户可见） | 抓包 `captures/chat-card-021.sse` |
| `leadCopy.intentionCommand` | 卡片点击后要发的指令 | 抓包 `captures/chat-card-036.sse` |

意图指令（`INTENTION_COMMANDS` + `ABILITY_INTENTION_COMMANDS` + `SEARCH_RESP_COMMANDS` + `IMAGE_INTENTION_COMMANDS`）：

| 码 | 名称 | 码 | 名称 |
|---|---|---|---|
| 000 | 文本回答 | 021 | 功能搜索 |
| 002 | 文生图 | 024 | 写笔记 |
| 012 | 搜图 | 032 | 发邮件 |
| 016 | 搜文件 | 036 | 文本指令 |
| 020 | 活动搜索 | 040 | 邮箱助理 |
| 035 | 知识库 | 043 | 文件整理 |
| 045 | 视频创作 | 046 | 会议纪要 |

子指令（`SUB_INTENTION_COMMANDS`）：`036001` AI生成PPT、`036002` AI会议纪要、`036003` AI代码助手、`036004` 拍照解题、`036006` 拍照问答、`036025` 找合照、`036030` AI相机、`040001` 搜邮件、`043002` 文件整理。

`command !== "000"` 且没有正文时，App 显示功能卡片或推荐。宿主不能渲染卡片，插件把卡片作为正常回答返回：`【云盘卡片 021（功能搜索）】<promptCopy>`，`finish_reason:"stop"`。没有 `promptCopy` 时写「上游只返回了卡片指令，没有卡片文案；这类卡片需要在中国移动云盘 App 里操作」。不再返回 400，也不写「没有回答正文」。

### 文生图是两段式（抓包 `captures/chat-text2photo-002.sse`）

1. 用户在 `dialogue` 说「画一张…」，上游回 `outputCommand.command:"002"`，`outContent` 是润色后的提示词，`finishReason:"stop"`。
2. App 用这段提示词再发一次请求，带 `dialogueInput.command:{command:"002"}`，这次 `flowResult.resultType:4`，`fileList` 给出图片 URL。

插件在 `/chat/completions` 里自动完成第 2 步，把结果作为 `![图片](url)` 正文返回。图片 URL 是签名地址，`X-Amz-Expires=86400`（24 小时）；`/v1/images/generations` 生成后立刻下载图片并返回 `b64_json`（下载失败才回退 `url`），宿主不依赖会过期的地址。

### 错误形状（实测）

| 情况 | 上游响应 |
|---|---|
| 令牌不认 | 带版本头：HTTP 406 + `01000002`；不带：HTTP 200 + `01000005`（两者都按 401 `session_expired` 处理） |
| `01000001` | 参数错误（模型不在白名单、附件参数不合法都可能）。文案点名模型才按 404 处理，否则按 400 |
| 输入超长 | HTTP 200 + 帧 `10030301` |
| 无权限 | HTTP 200 + `05050006` |
| 方法不对 | HTTP 405 + `Allow: POST` |

`flowResult.errorMessage` 正常时是「请求成功」，只有失败文案才当错误。

登录失效：所有 401（`01000002` / `01000005` / 本地过期）响应都带 `X-Magpie-Sign-In: expired`。
限流：429 读取并透传 `Retry-After`（秒数或 HTTP 日期，统一换算剩余秒）与 `x-ratelimit-*`，按账号记冷却（默认 60 秒、封顶 30 分钟，超大值不原地等待）；冷却期内该账号返回 429 `account_cooldown` 且不发上游；402 冷却 30 分钟，风控 403 冷却 10 分钟。
403 分三档：`risk_control`（风控拦截）、`content_filtered`（内容审核）、`permission_denied`（无权限），各附中文提示；`AbortError` 映射 499 `request_aborted`；错误文案与 body 摘要经 `src/redact.mjs` 脱敏。

## 五、附件与视觉

`attachment.fileList[]` 只认个人云盘里的 `fileId`，base64 与外链无效。所以先上传到用户云盘 `/AI空间/AI助手/对话文件`：

```
① POST https://personal-kd-njs.yun.139.com/hcy/file/create
   { fileRenameMode:"auto_rename", contentType, type:"file", name, size,
     contentHashAlgorithm:"sha256", contentHash, parallelUpload:false,
     partInfos:[{parallelHashCtx:{partOffset:0}, partNumber:1, partSize:size}],
     parentPath:"/AI空间/AI助手/对话文件" }
   → data.fileId / data.uploadId / data.partInfos[].uploadUrl / rapidUpload
② PUT  <uploadUrl>                       （秒传时跳过）
③ POST …/hcy/file/complete {fileId, uploadId, contentHash, contentHashAlgorithm:"sha256", size}
```

- 文件名必须带内容哈希：`ai_<sha256前12><ext>`。上游按名字去重。
- 图片：`attachmentTypeList:[3]`；文档：`[5]`；可混用。
- 公网图片 URL：插件先下载（带浏览器 UA；Wikimedia 对无 UA 请求返回 400），再按上面三步上传。
- 实测（2026-12-13）：公网 Python 官方 logo 经 URL 提问，回答「Python」（`image_url` 真送到上游）；256×256 纯红 PNG 经 data URI 提问，回答「红色」；PDF 读出 7391、DOCX 读出 4826。
- PNG 格式矩阵（2026-12-14）：RGB 8 bit（32/64/256）、RGBA 8 bit、调色板 1/8 bit、灰度 1/8 bit 全部被上游接受。之前判断「1 bit PNG 被拒」是误判：失败文件的 IHDR/IDAT CRC 坏、块边界断裂。
- 插件上传前校验 PNG 块结构与 CRC：CRC 坏但结构完整就重算 CRC（像素数据不动）；结构断裂返回 400「图片不是完整的 PNG：<原因>」。实测：改坏 IHDR CRC 的有效 PNG 修复后上游回答「红色」；截断 PNG 返回 400。
- 工具结果里的图片：扫描全部消息（含 `role:"tool"` 的 content parts）上传图片附件；同一图片来源只上传一次。渲染历史时保留工具结果文字说明，并把工具结果里的 image part 迁移到紧随其后的 user 消息（`工具结果附带的图片：`），让上游在工具结果之后看到 `[图片]` 占位。

## 六、工具调用

13.4.2 的 AI 前端没有原生工具协议：`tool_choice`、`tool_calls`、`function_call`、`toolList`（除推荐区）在全量 bundle 中 0 命中（反编译实证）。本插件用提示词约定 + 文本标记实现，**不是原生协议**：

- 工具清单写进 `prompt`；每次 chat 请求生成一次性随机 `request_id`，提示词要求工具调用块带匹配属性：`<tool_call request_id="…">{"name":"…","arguments":{…}}</tool_call>`；也兼容 `<tool_call name="…">`、`<invoke><parameter>`、`<tool_calls>` 包裹与代码围栏，但都必须带匹配 `request_id`（外层 tool_call 的 request_id 可由内部 invoke 继承）。
- 用户消息、工具结果、历史文本里的 `<tool_call`、`<tool_calls`、`<invoke`、`<parameter`、`<arg_value` 字面标签在进入提示词前转义为 `&lt;…`，防止模型回显历史/注入文本误触发解析。
- 只有带匹配 `request_id` 的工具调用才会被解析；缺失或不匹配的标记记入拒绝原因，不执行。正文段落里的普通 JSON 不解析（保持原规则）。
- 执行结果回灌到 `dialogue` 的 `【工具结果 id=… name=…】` 块；最后一条是工具结果时补一句「请根据上面的工具结果回答我。」
- `tool_choice:"none"`：不发工具清单，并剥离正文里的标记。
- `tool_choice:{type:"function",function:{name}}`：只发该函数的清单，并加「本轮必须调用工具」。
- `tool_choice:"required"`：全量清单 + 必须调用。
- 参数只校验「是 JSON 对象」，必填与类型交给工具属主。
- 实测（2026-12-13）：`tool_choice` auto/required/函数对象三种都返回 `get_server_time` 调用；`none` 不出标记；带工具结果回传的第二轮有正文。`request_id` 与标签转义为本轮新增的安全契约，已补单元测试。

## 七、额度

主源只有一个：`POST https://ypqy.mcloud.139.com/isbo2/openApi/queryAvailableBenefitV2`，body `{account:{userDomainId}, benefitNo:"RHR135"}`。原文见 `captures/usage-benefit.json`：

| 字段 | 含义 |
|---|---|
| `userAvailableBenefitList[].benefitValue` | 授予总量（字符串，示例 500000） |
| `userAvailableBenefitList[].benefitUsed` | 已用（字符串，示例 26760） |
| `benefitName` / `benefitDesc` | `aitokens` |
| `reserve3` | `[50万 tokens/月]Token`：单位 Token，周期月 |
| `includeMemberBenefit` | `0` |

单位词取 `Token`。卡片不写 `until`、`renew`，只写 `user`、`signIn`、`plan`（有值时）与窗口。

套餐：`POST …/isbo2/openApi/queryUserBenefits {account:{userDomainId}, isNeedBenefit:0}` 可用同一 Basic 令牌调用，返回 `userSubMemberList[]`，每项有 `memberLevel` / `memberLvName` / `chargingPolicyList[0].prodName`。本账号返回空列表（无付费会员），卡片不写 `plan`；有值时 `plan` 取 `memberLvName`。

扣费：`queryMonthlyTokenConsumption {account:{userDomainId}}` 返回 `{month, totalTokens}`，与 `benefitUsed` 同值。实测（2026-12-14）：DeepSeek-V4.1-Flash 一轮 999 字正文 + 4803 字思考、Qwen3.8-Max 一轮 1499 字 + 18279 字思考，`benefitUsed` 与 `totalTokens` 前后都是 26760（中间等待 65 秒）。`agent/list` 全部模型 `paid:false`、`tokenRatio:null`。`tokenRatio` 为 null 不写 `rate`；`paid:false` 按上游字段写 `free:true`（扣费实测为 0 与之一致）；不写静态倍率表。

窗口：有总量与已用 → 画条并给 `marker`；只有剩余 → 余额窗口；授予 0 → 「已用尽 / 无可用额度」。判定见 `src/usage.mjs`。

## 八、模型与对账

上游目录：`agent/list.modelList` 13 个聊天模型 + `config/get.imageModelInfoList` 2 个图片模型（Seedream-5.0-flash、Wan2.7-Image）；实际只列 13 聊天 + 1 个实测可路由图片（Seedream），`Wan2.7-Image` 不列，`provider.models` 条数 = 14。`agent/list.modelList` 非空优先；缺失、为空或过滤后无有效条目时回退 `config/get.modelList`（回退仍过滤明确禁用项）；`config/get` 失败不拖垮聊天白名单；两路都没有可用模型且无错误才报 502；图片过滤分两层：`accountModels()` 从 `imageModelInfoList` 映射时过滤明确禁用项（`enabled:false`/`enable:false`/`disabled:true`/`available:false`/`unavailable:true`，布尔值 trim/lower、字段名大小写兼容）与未实测可路由项，并保留 `tag` 字段；`fromAccountConfig()` 构建目录时再过滤明确禁用项（字段同上）且图片要求 `api.id` 在 `VERIFIED_IMAGE_MODEL_IDS`，并复核目录携带的 `disabledModels`/`disabledImageModels` 禁用集合，图片 `tag` 裁剪到 ≤16 字且代理对安全；过滤为空不回退禁用或未验证图片，已禁用图片模型在请求入口本地拦截；`provider.models` 仅无凭据时用兜底表，鉴权失败报 signIn expired；上游 200 但全部模型禁用时标记 `allModelsDisabled` 并抛 403，不回退 last-good；仅上游故障才回退 last-good（`stale`），回退保留本次明确禁用集合并从 stale 目录剔除禁用聊天/图片，全部被禁用时抛错；`provider.models` 与 loader 继续本地拦截。

| 项 | 结论 | 来源 |
|---|---|---|
| 真实 id / 名称 | 上游 `modelCode` / `description`；对外公开 id 全部用干净 slug 并与稳定显示名一一对应：`huoshan_deepseek_v4_1_flash` → `deepseek-v4.1-flash-1017`（DeepSeek V4.1 Flash 1017）、`huoshan_glm_5_3` → `glm-5.3`（GLM-5.3）、`blian_qwen38_max` → `qwen3.8-max`（Qwen3.8-Max）等 13 聊天 + Seedream；`api.id` / `apiId` 保留上游真实 id；旧 code 与旧 description（如 `豆包-2.0-Lite`、`九天大模型`、`DeepSeek-V4.1-Flash`）作请求别名，不列在模型表；显示名去掉非字母数字后包含公开 id 字母数字串，前端不触发 rawId | 接口字段 + 宿主 rawId/tell 显示规则 |
| 生图模型目录 id | `kind=image` 且 id 不含 `image`（大小写不敏感）时目录键/id 加 `-image` 后缀，如 `Seedream-5.0-flash` → `Seedream-5.0-flash-image`；`api.id` / `apiId` 保留上游真实 id；名称取稳定 `Seedream-5.0-flash Image`（含 id 字母数字串）；`fallbackModels()` 与 `fromAccountConfig()` 同一规则；过滤职责：`accountModels()` 负责从上游 `imageModelInfoList` 映射时过滤明确禁用项（`enabled:false`/`enable:false`/`disabled:true`/`available:false`/`unavailable:true`，布尔值 trim/lower、字段名大小写兼容）与未实测可路由图片并保留 `tag`，`fromAccountConfig()` 负责目录层再过滤禁用项（字段同上）且图片只留 `api.id` 在 `VERIFIED_IMAGE_MODEL_IDS` 的项，并把已有 `tag` 裁剪到 ≤16 字；已知未验证限制：目录 id 与显示名均含上游 raw id `Seedream-5.0-flash` 子串，因兼容保留，宿主是否按 rawId 规则标记未验证，不猜宿主规则改动 | 宿主 DrawsID 路由要求（含 `image`） |
| 生图请求模型解析 | `/v1/images/generations` 接受已实测可路由的账号默认生图模型别名（`Seedream-5.0-flash-image`、`mcloud/Seedream-5.0-flash-image`、`Seedream-5.0-flash`）；上游请求体无模型字段（见三），固定走账号默认生图模型。`Wan2.7-Image` 等未验证可路由的图片模型返回 501 `not_implemented`，不发上游；响应 `model` 统一为请求公开图片模型 id，上游 raw `flowResult.modelType` 经目录身份映射不透传；未带请求且上游未报时省略 | 真机复测（Seedream）+ 代码审查 |
| `limit.context` | `maxInputLength`（Qwen 系 800000，DeepSeek/GLM/豆包 40000，九天 9000）；真实 ≥1,000,000 时 `limit.context` 统一写 1000000（前端 ctxShort 显示 1M，不写 1,048,576 变 1.0M）；<1,000,000 保留真实值。模型 `tag`：<1M 写 `Math.round(context/1000)+"K"`（800K/40K/9K），已有 tag 合并 `上下文 · 原tag`；已有 tag（含合并、≥1M 与图片模型分支）统一裁剪到 ≤16 字且不拆代理对；≥1M 不写 K tag；图片模型不写 limit | 接口字段 + 宿主 ctxShort/modelTag 规则 |
| `limit.output` | 32768（上游 `maxOutputLength` 等有值时用上游值；否则仅 context ≥ 32768 时回退写 32768，九天 context 9000 不写） | 实测下界（文档记录，非上游字段）：0.1.25 基线 2026-12-13 DeepSeek-V4.1-Flash 单轮输出 133346 字符、`finishReason:"stop"`，约 33k token，保守取 32768 |
| `capabilities.toolcall` | 按模型实测 | 实测（2026-12-13，见 `reconcile.md`）；2026-12-24 复测 `glm-5.3` 返回 `tool_calls` 改 true，`jiutian` 未复测保持 false |
| `capabilities.input.image` | true | 真图实测（含 URL 与 data URI） |
| 能力字段五键 | `input` 与 `output` 都显式写全 `text/image/audio/video/pdf`；缺失项写 `false` | 宿主契约 1.4 |
| `rate` / 倍率 | `tokenRatio` 为正数才写 `rate`；`paid:false` 写 `free:true`，`paid:true`/缺失不猜 | `tokenRatio` 全为 null；扣费实测为 0（见七） |
| 视频模型 | 不列 | 见下节：契约不完整、账号额度不够 |
| 白名单外模型 | `01000001`，如 Kimi、MiniMax、R1 系列 → 不列 | 实测（2026-11-29） |

`variants` 不再输出：上游只有布尔思考开关，没有强度档位。

### 视频生成：只取到部分契约

接口（`endpoints.json` 有偏移）：`/api/videosec/videocreation/config/get`、`task/estimate`、`task/create`、`task/query`、`task/batchGet`、`task/myWorks`、`task/retry`、`task/delete`、`task/transferFile`、`prompt/polish`、`videoGc/task/cancel`。

| 项 | 结论 | 证据 |
|---|---|---|
| `config/get` | 返回 `modelInfoList[]`：`modelCode`、`generateModeList`、`promptLimit`、`imageLimit`、`ratioList`、`durationList`、`qualityList`、`tokenRatio`、`tokenUnitPriceList` | 实测 200 |
| `estimate` | body `{userId, channelId, modelCode, generateMode, prompt, ratio, duration, quality}` → `{estimatedTokens, promptCopy}` | 实测 200 |
| `create` | 同 estimate 字段 → `{taskId, estimatedTokens, userBalance, sufficient, promptCopy}` | 实测 200 |
| `query` | body `{userId, channelId, taskId}` → `{taskId, taskStatus, progress, file, errorCode, errorMessage, consumedTotalTokens, lingXiErrorMessage}` | 实测 200 |
| `generateMode` | 1 = 图生视频（缺图回「请提供图片素材再生成视频」）；2 = 文生视频（创建成功）；3 = 参数错误 | 实测 |
| 失败态 | `taskStatus:3` + `errorCode:"10000007"`「您的Token不足」 | 实测 |
| 单价 | wan3.0 720P 5s = 2,106,500 tokens；HappyHorse 720P 5s = 2,528,000；Seedance 4K 15s = 105,337,500 | 接口 `tokenUnitPriceList` |
| 缺口 | 成功态 `file` 结构、`taskStatus` 0/1/2 的含义、下载字段、图生视频的图片字段名 | 未核实 |

本账号余额 473,240 tokens，最便宜的 5 秒 720P 视频要 2,106,500，`create` 返回 `sufficient:false`，任务以 `10000007` 失败。没有模型能实测成功，所以不列进 `provider.models`，也不实现 `/v1/videos`（成功态与下载字段未核实，不猜）。

## 九、登录

网页版 `https://yun.139.com/w/#/` 把登录态放在 `window.MCloudVM.$store.state.auth`，字段 `token`、`accountPhone` 等；cookie `token`、`auth_token`、`skey`、`a_k` 非 HttpOnly。插件用受控 CDP 窗口读取，临时 profile 每次新建、结束删除。

无浏览器（或 `MCLOUD_DISABLE_CDP=1`）时不再直接失败：返回 `method:"code"`，给出登录地址与粘贴路径——在另一台电脑打开登录页，F12 → Console → `MCloudVM.$store.state.auth.token`，拼成 `mobile:手机号:令牌` 或整条 Basic 令牌粘回。另有「粘贴令牌」方法做同一件事。

登录成功立即 `client.auth.set` 写账号库，并先用同一凭据调 `user/getUser` 校验。

## 十、性能基线

本机实测（`node --test` 同机，临时脚本）：

| 场景 | 结果 |
|---|---|
| 1000 条消息切历史（旧实现：每轮 sort） | 1.60 ms → 0.78 ms |
| 1000 条消息整轮本地开销（含请求序列化） | p50 9.1 ms，p95 13.2 ms |
| 40 轮历史（47k 字）整轮本地开销 | p50 2.3 ms，p95 4.1 ms |
| 4MB 图片首次（解码 + 一次哈希 + 三步上传） | 79.6 ms |
| 4MB 图片重复轮（上传缓存命中，0 次上传请求） | p50 18.1 ms |
| 1000 帧流式切分 + 解析 | 5.5 ms |

本地可控开销只剩「解码 + 一次 sha256 + 字符串拼接」。不可压缩部分是上游推理与网络 RTT。

## 十一、环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `MCLOUD_AI_BASE` | `https://ai.yun.139.com` | 对话与模型网关；灰度环境用登录响应 `routerMap.ai` |
| `MCLOUD_USER_BASE` | `https://user-njs.yun.139.com` | 换 userId |
| `MCLOUD_BENEFIT_BASE` | `https://ypqy.mcloud.139.com` | 权益与额度 |
| `MCLOUD_PERSONAL_BASE` | `https://personal-kd-njs.yun.139.com` | 个人云盘（附件上传） |
| `MCLOUD_SOURCE_CHANNEL` | `101` | `sourceChannel`；App 云盘侧是 10104 |
| `MCLOUD_H5_VERSION` | `3.5.2` | `versionInfo.h5Version` |
| `MCLOUD_BROWSER_EXE` | 空 | 指定浏览器可执行文件 |
| `MCLOUD_DISABLE_CDP` | 空 | `1` 时不启动登录窗口，改走粘贴令牌 |
| `MCLOUD_FIRST_PACKET_TIMEOUT_MS` / `MCLOUD_STREAM_IDLE_TIMEOUT_MS` | 60000 / 120000 | 首包与流空闲超时（毫秒） |
| `MCLOUD_MAX_COOLDOWN_MS` / `MCLOUD_REQUEST_INTERVAL_MS` / `MCLOUD_REQUEST_JITTER_PCT` | 1800000 / 0 / 20 | 冷却上限、账号级最小请求间隔（0=关）与抖动百分比（重复命中冷却按 2 倍递增） |
| `MCLOUD_EXPORT_CREDENTIALS` | 空 | `1` 时「导出账号」显式写完整凭据；默认只写脱敏元数据 |

## 十二、能力边界与未决

| 项 | 状态 |
|---|---|
| 流式对话、思考内容 | 已实现，真实账号实测 |
| 工具调用（提示词模拟） | 已实现，真实账号实测；本轮补一次性 `request_id` 与历史标签转义契约（单元测试覆盖） |
| 图片生成 `/v1/images/generations` | 已实现，真实账号实测（Seedream 返回 2 张，按 `n` 截取）；当前仅 `Seedream-5.0-flash` 实测可路由，`Wan2.7-Image` 等未验证模型返回 501；响应 `model` 统一为请求公开图片模型 id，不透传上游 raw |
| `chat` 里要求画图 | 已实现两段式，真实账号实测 |
| 视觉（data URI / 公网 URL） | 已实现，真实账号实测；工具结果图片迁移到工具结果后的 user 消息并上传附件 |
| PDF / Word | 已实现，真实账号实测 |
| 额度卡片 | 已实现，真实账号实测；`plan` 来自 `queryUserBenefits`，本账号为空 |
| 卡片回答 | 作为正文返回（命令 + 原文），真实账号实测 |
| 图片 `b64_json` | 生成后立即下载，真实账号实测（早期抓包文件名为 `.jpg` 的 6.25 MB 出图，格式与大小以当时下载为准） |
| 生图水印裁剪 | 可选，默认关：`watermarkCrop`/`MCLOUD_WATERMARK_CROP` 开启（插件选项只认布尔 `true`，其余按关），比例 0.005–0.5（默认 0.07，`watermarkCropRatio`/`MCLOUD_WATERMARK_CROP_RATIO`）；仅非隔行 PNG 裁底部后经 `/hcy/file/create`+PUT+`/hcy/file/complete` 重传到对话文件并用 `/hcy/file/getDownloadUrl` 换链（聊天回答的图片链接随之变为该 15 分钟地址），JPEG 等非 PNG 或失败保留原图；真实出图水印位置与格式未实测 |
| PNG 校验与 CRC 修复 | 真实账号实测（坏 CRC 修复后识别成功；截断文件 400） |
| 视频生成 | 未实现：创建/查询契约已实测，成功态与下载字段未核实；账号额度不足，模型不列 |
| MClaw 智能体 | 不做（WebSocket、订阅制） |
| 倍率 | 不写：扣费实测为 0，旧表已删 |
| 无浏览器登录的窗口路径 | 单元测试覆盖；本机有 Chrome，窗口路径未在无浏览器机器上复跑 |
