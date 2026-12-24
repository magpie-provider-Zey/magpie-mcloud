# mcloud 对账

对照 `docs/protocol.md` 的每条结论与代码落点。日期 2026-12-13。

| # | 结论 | 代码落点 | 一致 | 处理 |
|---|---|---|---|---|
| 1 | 聊天端点 `POST {ai}/api/outer/assistant/chat/v2/add` | `src/api.mjs:postChat` | 一致 | 无 |
| 2 | `dialogueInput` 字段以 App `getAddChatData` 为准 | `src/api.mjs:postChat` | 一致 | 只填用到字段 |
| 3 | `h5Version` 13.4.2 为 `3.5.2` | `src/api.mjs:h5Version` | 不一致（原 2.4.2） | 改为 3.5.2 |
| 4 | 意图指令表（000/002/021/036/040/043/045…） | `src/protocol.mjs:COMMAND_NAMES` | 新增 | 从 App `@1902422` 抄录 |
| 5 | 子指令表（036001…043002） | `src/protocol.mjs:SUB_COMMAND_NAMES` | 新增 | 同上 |
| 6 | 卡片 = `leadCopy` 或非 000/002 指令且无正文 | `src/protocol.mjs:parseFrame` | 不一致（旧版只认 036/021） | 改写 |
| 7 | 卡片归因带指令码、中文名与 `promptCopy` | `src/chat.mjs:cardMessage` | 不一致（旧版固定「没有回答正文」） | 改写，返回 400 `upstream_intention` |
| 8 | 文生图两段式：002 → 再发 `command:{command:"002"}` | `index.mjs:imagesForTurn` | 不一致（旧版把润色文案当正文） | 新增第二段，正文扣住不流 |
| 9 | 图片结果在 `flowResult.fileList[].content` | `src/protocol.mjs:imagesOf`、`src/images.mjs` | 一致 | 补 resultType 4 分支 |
| 10 | 附件类型 3=图片、5=文档、10=个人云盘 | `src/upload.mjs:ATTACH` | 一致 | 无 |
| 11 | 附件三步上传与 name=`ai_<hash><ext>` | `src/upload.mjs:uploadBufferToCloud` | 一致 | 合并重复哈希 |
| 12 | 公网图片 URL 要下载后上传 | `src/upload.mjs:readAttachmentSource` | 不一致（旧版只认 data URI） | 新增，带浏览器 UA |
| 13 | 13.4.2 无原生工具协议 | `src/tools.mjs` | 一致（提示词模拟） | 文档写明「非原生」 |
| 14 | `tool_choice` none/required/函数对象 | `src/tools.mjs:selectToolsForChoice` | 不一致（旧版只处理 none） | 新增过滤与必调提示 |
| 15 | 非法 JSON 拒绝原因要可操作 | `src/tools.mjs:extractToolCalls` | 不一致（片段 120 字、无期望形状） | 补期望形状与 160 字片段 |
| 16 | 额度主源 `queryAvailableBenefitV2` / RHR135 | `src/usage.mjs` | 一致 | 补 `marker` |
| 17 | 接口无套餐等级字段 | `index.mjs:usage` | 不一致（旧版把 provider 名当 `plan`） | 删除 `plan`/`until`/`renew` |
| 18 | 目录 13 聊天 + 2 图片 | `src/account.mjs:accountModels` | 不一致（旧版多出 3 个视频 + 1 个发明 id） | 删除 `happyhorse-1.1-r2v` 与视频 |
| 19 | `limit.output` 必须有值 | `src/models.mjs:CHAT_OUTPUT_LIMIT` | 不一致（旧版 0） | 32768（实测下界，来源见 `docs/protocol.md` 八：2026-12-13 DeepSeek-V4.1-Flash 单轮 133346 字符、`finishReason:"stop"`，非上游字段） |
| 20 | 上游没有推理档位 | `src/models.mjs:modelEntry` | 不一致（旧版 fake low/medium/high） | 删除 `variants` |
| 21 | `01000001` 是通用参数错误 | `src/errors.mjs:errorResponse` | 不一致（旧版一律 404） | 文案点名模型才 404，否则 400 |
| 22 | 无浏览器时给可粘贴的登录路径 | `index.mjs:pasteBackFlow`、`粘贴令牌` 方法 | 不一致（旧版直接 failed） | 新增 code 回调与令牌校验 |
| 23 | 登录成功立即写账号库 | `index.mjs:persistAccount` | 不一致（旧版只靠宿主） | 新增 `client.auth.set` |
| 24 | 1000 条历史切分不再每轮 sort | `src/prompt.mjs:fitEntriesToBudget` | 不一致（旧版 O(n log n)×12） | 线性扫描，1.60→0.78 ms |
| 25 | 附件只哈希一次 | `src/upload.mjs:uploadBase64` | 不一致（文档名与内容各哈希一次） | 复用同一个 sha256 |
| 26 | 卡片没有正文时作为正常回答返回 | `src/chat.mjs:cardMessage`、`index.mjs` 流式补发 | 不一致（0.1.23 返回 400） | 200 + `【云盘卡片 021（功能搜索）】<copy>`，`finish_reason:"stop"` |
| 27 | 图片生成需返回持久内容 | `index.mjs` `/v1/images/generations` | 不一致（旧版只给 24 小时签名 URL） | 生成后立即下载，回 `b64_json`；失败回退 `url` |
| 28 | 1 bit PNG 被拒是误判 | `src/upload.mjs:inspectPng/preparePng` | 不一致（旧版按 1 bit 归因） | 8 种有效格式全部实测通过；改为校验 CRC 与块结构，CRC 坏则无损修复 |
| 29 | 聊天扣费不可实测 | `src/models.mjs` | 不一致（旧版沿用静态倍率表） | 删除全部静态 `rate`；只保留上游 `tokenRatio`（当前 null） |
| 30 | 套餐可从 App 会员接口取 | `src/usage.mjs:readMemberPlan` | 不一致（旧版结论「调不动」） | `queryUserBenefits` 实测 200；有 `memberLvName` 时写 `plan` |
| 31 | 视频创建/查询契约 | 未实现（只文档） | 新增实测 | 见 `docs/protocol.md` 八；成功态与下载字段未核实，不实现 |
| 32 | 视频模型 | `src/account.mjs:accountModels` | 一致（不列） | 账号额度不够，无模型实测成功 |

## 视频：字段 / 证据 / 缺口

| 字段 | 证据 | 缺口 |
|---|---|---|
| `config/get` → `modelInfoList[].tokenUnitPriceList[].token` | 实测 200（wan3.0 720P 421300/s、HappyHorse 720P 505600/s、Seedance 4K 7022500/s） | 无 |
| `create` 请求 8 字段 | 实测：generateMode 2 建任务成功；缺 `quality` 回「quality 不能为空」 | 无 |
| `create` 响应 `sufficient:false` | 实测：余额 473240 < 2106500 | 无 |
| `query` 失败态 `taskStatus:3` + `10000007` | 实测 | 成功态 0/1/2 含义 |
| 成功态 `file` | 无（账号没有成功任务，`myWorks` 只有失败任务） | 下载字段名与形状 |
| 图生视频图片字段 | 模式 1 回「请提供图片素材再生成视频」 | 字段名（Dex 有 `imageUrlList`，未验证归属） |
| 下载接口 | 无 | `/v1/videos/{id}/content` 的来源地址 |

## 排除清单（不列进 `provider.models`）

| 项 | 原因 |
|---|---|
| `happyhorse-1.1-r2v` | 上游目录不存在；旧版自行拼的 id（Dex 与 bundle 均无 `r2v`） |
| `moma_kimi_k3_1_pro` | 账号白名单外，实测 `01000001` |
| happyhorse-1.1 / Seedance-2.0 / wan3.0-video | 视频模型：创建/查询契约已实测，但成功态与下载字段未核实，且账号额度（473240）低于最低价（2106500），无模型实测成功；`/v1/videos` 未实现 |
| MClaw 智能体 | WebSocket + 订阅制，不在灵犀通道 |

## 文案审计（用户可见字符串）

| 文案 | 类别 |
|---|---|
| `【云盘卡片 <码>（<名称>）】<copy>` | 上游原文（码、名称、copy 都来自接口/反编译） |
| `【云盘卡片】上游只返回了卡片指令，没有卡片文案；这类卡片需要在中国移动云盘 App 里操作。` | 本地策略（明确标注卡片场景） |
| `上游返回文生图指令（002（文生图）），但没有给出可用的提示词` | 上游原文 + 本地归因 |
| `tool_choice=none：上游返回了工具调用标记，插件已按 none 移除，没有可显示的正文` | 本地策略（明确标注 none） |
| `工具调用被拒绝：<工具名>：<原因>：<片段>` | 上游输出 + 本地判定 |
| `附件上传失败：<上游原文>` | 上游原文 |
| `图片生成失败：<上游原文>；上游给出的提示词：<文本>` | 上游原文 + 上游正文 |
| `图片不是完整的 PNG：<原因>` | 本地校验（块结构/CRC） |
| `认不出这是哪种令牌：需要整条 Basic … 或 mobile:手机号:令牌` | 本地策略 |
| `本机没有可用的 Chromium 内核浏览器…` + 粘贴步骤 | 本地策略（环境事实） |
| 额度窗口 `Token`、`已用尽`、`无可用额度`、`未提供额度数据` | 渠道原文 + 宿主 8.2 判定表文案 |

## 未实测 / 未核实

| 项 | 状态 | 已查位置 |
|---|---|---|
| 聊天倍率（`rate`） | 已核实无扣费 | 两轮实测（999/4803 字、1499/18279 字）前后 `benefitUsed` 与 `totalTokens` 均为 26760；`tokenRatio` null、`paid:false`；模型不写 `rate` |
| 套餐等级 | 已核实接口可用 | `queryUserBenefits {account, isNeedBenefit:0}` 实测 200；本账号 `userSubMemberList: []`，卡片不写 `plan` |
| 视频成功态 | 未核实 | 最便宜任务 2,106,500 tokens > 余额 473,240；create 返回 `sufficient:false`，query 为 `taskStatus:3` + `10000007` |
| 视频下载字段 | 未核实 | 无成功任务；`myWorks` 只有失败任务 |
| 无浏览器登录的窗口路径 | 未复跑 | 本机有 Chrome；`MCLOUD_BROWSER_EXE` 指向不存在路径时已验证走粘贴路径 |
| MClaw | 未实测 | 本插件不实现 |


## 2026-12-16 真机复测

| 项 | 结果 |
|---|---|
| usage | 账号 178****4697，窗口 `Token` 26760/500000 |
| 模型目录 | 15 条（13 聊天 + `Seedream-5.0-flash-image` 别名 + `Wan2.7-Image`）；能力五键与工具字段齐全 |
| 生图 | `POST /v1/images/generations` model `Seedream-5.0-flash-image` → 200，28.4s，`data[0].b64_json` 5,976,996 字节，`revised_prompt` 存在，响应 `model=Seedream-5.0-flash`（别名映射回上游真实 id） |
| 工具第 1 轮 | `huoshan_deepseek_v4_1_flash`，tools `get_weather`：非流式 200 `finish_reason=tool_calls`，`function.name=get_weather`，`arguments={"city":"上海"}`；流式 200 累积 `tool_calls`，`finish_reason=tool_calls` |
| 工具第 2 轮 | 回传 assistant `tool_calls` + `role:"tool"` 结果：200 `finish_reason=stop`，回答含「上海当前温度为 23°C」 |
| 测试 | `node --test "tests/**/*.test.mjs"` 200 项通过；`node tools/check.mjs` 全部通过 |
| 未验证 | 视频 3 个模型仍因账号额度低于最低价未测（见上「视频」节）；真实工具结果图片上传仅由假 upstream 单测覆盖（未产生云盘附件） |

## 2026-12-24 同类排查复测（id 映射与旧探测结论）

| 项 | 结果 |
|---|---|
| 公开 id → 上游 id | 13 聊天 + 1 图片全部经 `api.id`/`apiId` 映射到上游 `modelCode`（`deepseek-v4.1-flash-1017` → `huoshan_deepseek_v4_1_flash`、`glm-5.3` → `huoshan_glm_5_3`）；无带版本后缀公开 id 映射回旧裸 id；旧 id/显示名只作请求别名 |
| 3426 实发 | `mcloud/deepseek-v4.1-flash-1017` 非流式 200、流式 200（`[DONE]`）、tools 200 `finish_reason=tool_calls`；`mcloud/glm-5.3` 非流式 200、流式 200、tools（`auto`/`required`、非流/流式）200 `finish_reason=tool_calls` 参数 `{"city":"上海"}`；旧别名 `mcloud/deepseek-v4.1-flash` 200 且回显归一为 `deepseek-v4.1-flash-1017` |
| 过时结论 | 2026-12-13 旧探测「`huoshan_glm_5_3` 只回文字」已过时：现返回 `tool_calls`，`src/models.mjs` `TOOLCALL_MODEL_IDS` 补 `glm-5.3`，能力位改 true；`jiutian` 未复测保持 false |
| 静态屏蔽 | 未发现基于旧结论把可用模型屏蔽的静态列表；`Wan2.7-Image` 不列、视频模型不列、账号禁用项过滤均按现行规则 |
| 错误定位 | 未知模型返回 404 `未知模型：<id>`（插件本地拦截）；上游错误经 `errorFromResponse` 保留上游 `message` 与状态，冷却/限流按账号记，无模型 id 混淆 |
