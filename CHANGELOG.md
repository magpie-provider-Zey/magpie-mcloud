# CHANGELOG

## 0.1.25-local.20261224-r1 — 2026-12-24 同类问题排查：GLM-5.3 工具调用能力按实测改回 true

改了什么：
- 同类排查（模型 id 映射与过时探测结论）：复核仓库内全部公开 id → 上游 id 映射与静态排除项。公开 id 全部经 `api.id`/`apiId` 映射到上游 `modelCode`（`deepseek-v4.1-flash-1017` → `huoshan_deepseek_v4_1_flash`、`glm-5.3` → `huoshan_glm_5_3`、其余聊天与图片按身份表与目录 code），未见把带版本后缀的公开 id 映射回旧裸 id 的写法；仓库内无「404 必坏」之类旧探测注释或静默屏蔽列表（`Wan2.7-Image` 不列、视频模型不列均有当下实测依据）。
- 唯一命中：`src/models.mjs` 的 `TOOLCALL_MODEL_IDS` 缺 `glm-5.3`，对应 2026-12-13 旧探测「`huoshan_glm_5_3` 只回文字」；2026-12-24 经 3426 复测 `mcloud/glm-5.3` 非流式 `tool_choice=auto`/`required` 与流式均 200 `finish_reason=tool_calls`（参数 `{"city":"上海"}`），旧结论过时。补 `glm-5.3`，`capabilities.toolcall` 与 `tool_call` 改为 true；`jiutian` 保持 false（本轮未复测）。
- 测试与文档：`tests/plugin-r4.test.mjs`、`tests/plugin.test.mjs` 断言同步；README 模型表 `glm-5.3` toolcall 改「是」；`docs/protocol.md` 模型对账行与 `docs/reverse/mcloud/reconcile.md` 补 2026-12-24 复测记录；`package.json` 版本 `0.1.25-local.20261224-r1`。

怎么验证：
- `node --test`：346 项全部通过，0 失败，0 skipped，exit 0。
- `node tools/check.mjs`：全部通过，exit 0。
- 证据档位：单元/端到端 mock 实跑 + 经 3426 实发（非流式/流式/tools）。

未验证：
- `glm-5.3` 的 `thinking` 能力位未复测（目录 `enableSetThinking` 仍按上游字段）；`jiutian` 工具调用未复测；其余 11 个模型未逐个实发。

## 0.1.25-local.20261223-r1 — 2026-12-23 生图右下角水印按高度比例裁剪（默认关，可调）

改了什么：
- 可选水印裁剪（`src/images.mjs`、`index.mjs`）：新增 `watermarkCrop`/`watermarkCropRatio` 插件选项与 `MCLOUD_WATERMARK_CROP`/`MCLOUD_WATERMARK_CROP_RATIO` 环境变量，默认关闭、比例默认 0.07（可调范围 0.005–0.5，越界或非法值回落默认）；插件选项 `watermarkCrop` 只认布尔 `true`，其他非布尔值（含字符串 `"false"`/`"0"`）按关，未设置时回落到环境变量，与 `exportCredentials` 的严格 `=== true` 一致；开启后 `generateImages` 下载出图，用内置 PNG 解码按高度比例裁掉底部行（`cropImageBottom`，重算 IHDR/IDAT CRC 并保留其余块），经 `/hcy/file/create`、PUT、`/hcy/file/complete` 重传到云盘对话文件，再经 `/hcy/file/getDownloadUrl` 换链；`/v1/images/generations` 的 `b64_json` 直接使用裁剪字节，`url` 返回换链地址（约 15 分钟有效，原图是 24 小时签名链接；聊天回答里的图片链接同样用换链地址）；JPEG、隔行 PNG 或上传/换链失败时保留原图与原链接，不中断生图；`docs/protocol.md` 把真实出图的格式记录更正为「早期抓包文件名为 `.jpg`」，并注明插件裁剪只处理 PNG。
- 测试：新增 `tests/images.test.mjs`（默认关不裁剪、比例与环境变量校验、选项严格布尔、PNG 底部裁剪像素与块结构、开启后重传换链、非 PNG 回退、环境变量生效、插件选项经 `/v1/images/generations` 返回裁剪 `b64_json`）。
- 文档：README 选项说明、已知限制与 `docs/protocol.md` 能力边界同步水印裁剪说明；`package.json` 版本按本地补丁惯例写 `0.1.25-local.20261223-r1`。

怎么验证：
- `node --test`：346 项全部通过，0 失败，0 skipped，exit 0。
- `node tools/check.mjs`：全部通过，exit 0。
- 证据档位：单元/端到端 mock 实跑；未发真实上游请求，真实出图水印位置与格式未实测。

未验证：
- 未发真实生图请求，未验证真实上游出图是否 PNG 以及水印高度是否落在默认 0.07 内；非 PNG 出图不裁剪（回退原图，捕获文件名为 `.jpg`）。
- 未执行 magpie 重载，宿主加载新选项与环境变量未实测。

## 0.1.25-local.20261218-r7 — 2026-12-18 定点修复（全禁用不回退 last-good、无尾换行 SSE、enable:false、Seedream 限制）

改了什么：
- last-good 与显式禁用（`src/account.mjs`、`src/models.mjs`）：`accountModels` 收集本次明确禁用集合（聊天 + 图片，字段 `enabled`/`enable`/`disabled`/`available`/`unavailable`，布尔值 trim/lower、字段名大小写兼容）；上游 200 但全部模型禁用时标记 `allModelsDisabled` 并抛 403，不回退旧目录；仅上游故障回退 last-good（`stale`），回退保留本次明确禁用集合并从 stale 目录剔除禁用项，全部被禁用则抛错；`fromAccountConfig` 再读取目录携带的 `disabledModels`/`disabledImageModels` 过滤，`provider.models` 与 loader（聊天 404、图片 400）继续本地拦截禁用模型。
- SSE 无尾换行（`src/protocol.mjs`、`src/chat.mjs`）：`readSse` 的 done 分支处理 `lineBuffer` 后清空并 flush decoder，避免无尾换行纯文本/JSON/SSE 被处理两次导致文本与 usage 翻倍；缺 content-type 或 `text/plain` 响应按 SSE/JSON/纯文本分类，JSON 与纯文本单次处理，`data:`/`:` 开头普通文本不被误判为 SSE，纯文本不追加 `[DONE]`，usage 不变。
- 公开模型与文档：`isModelExplicitlyDisabled` 补 `enable:false`；复核 Seedream 公开 id/显示名与 raw id 子串重叠，无法在不破坏兼容下消除，保留并在测试与文档明确记为未验证限制（不猜宿主规则改动）；README、`docs/parity.md`、`docs/protocol.md`、NOTICE 同步（修复前实际测试 325 项，原文档写 318）。
- 测试：新增 `tests/plugin-r6.test.mjs` 缺 content-type 无尾换行与 fake-upstream last-good 全禁用/部分故障回归；`tests/account.test.mjs` 增全禁用与部分故障回退；`tests/protocol.test.mjs` 增无尾换行只回调一次与响应分类；`tests/plugin-r5.test.mjs` 增 Seedream 重叠限制记录。

怎么验证：
- `npm test`：333 项全部通过，0 失败，0 skipped，exit 0（修复前基线 325 项 + 新增 8 项）。
- `npm run check`：18 项全部通过，exit 0。
- 证据档位：单元/端到端 mock 实跑 + 静态审查；未重载插件，实机未验证。

未验证：
- 未执行 magpie 命令、未同步安装目录、未重启网关、未发真实上游请求。
- Seedream 显示名与公开 id 含上游 raw id 子串，在宿主 rawId/tell 规则下的实际展示未验证。

## 0.1.25-local.20261218-r6 — 2026-12-18 上下文 tag/1M 归一、账号可用性过滤与回显公开 id 统一

改了什么：
- 上下文与 tag（`src/models.mjs`）：新增 `CONTEXT_MILLION`、`MODEL_TAG_MAX_LENGTH`、`contextTagOf`；真实上下文 ≥1,000,000 时 `limit.context` 统一写 `1000000`（前端 ctxShort 显示 1M，不写 1,048,576 变 1.0M）且不加 K tag；0 < context < 1,000,000 保留真实 `limit.context` 并写模型 `tag = Math.round(context/1000)+"K"`（800K/40K/9K），已有 tag 合并为 `上下文 · 原tag`；已有 tag（含满 1M 与图片模型分支）统一裁剪到 ≤16 字且不拆代理对；不贴可用性/营销标签；图片模型不写 limit。`limit.output` 沿用基线实测下界 32768（来源见 `docs/protocol.md` 八：2026-12-13 DeepSeek-V4.1-Flash 单轮 133346 字符、`finishReason:"stop"`，约 33k token；非上游字段），上游 `maxOutput*` 有值才用上游值，否则仅在 context ≥ 32768 时回退写 32768（九天不写）。
- 公开 id 与显示名：`PUBLIC_MODEL_IDENTITIES` 扩展到全部 13 聊天 + 1 可路由图片模型；新增干净 slug `qwen3.8-max/flash`、`qwen3.7-plus`、`qwen3.6-plus`、`qwen3.5-plus`、`deepseek-v4-pro/flash`、`doubao-2.0-lite/mini`、`glm-5.2`，`jiutian` 稳定显示名 `Jiutian 九天大模型`，Seedream 目录 id `Seedream-5.0-flash-image` 显示名 `Seedream-5.0-flash Image`；显示名均包含公开 id 字母数字串（前端不触发 rawId）；旧 code 与旧 description 作请求别名；`modelRequestMatches`/`apiModelIdOf` 改为大小写与标点容错并覆盖全部模型。`paid:false` 映射 `free:true`，`tokenRatio` 正数才写 `rate`。
- 可用性（`src/account.mjs`、`index.mjs`、`src/models.mjs`）：`agent/list.modelList` 非空优先；缺失、为空或过滤后无有效条目时回退 `config/get.modelList`；两路用 `Promise.allSettled`，`config/get` 失败不拖垮 `agent/list` 聊天白名单；两路都没有可用模型且无错误才报 502；`fromAccountConfig` 与 `accountModels` 过滤未实测可路由图片模型（`Wan2.7-Image` 不列，请求仍返回 501；图片过滤为空不回退未验证条目）；`provider.models` 仅无凭据时返回兜底表，有凭据鉴权失败抛 `signIn: "expired"`，上游故障用 last-good 或抛错，不再用静态表掩盖账号限制。
- 回显（`src/models.mjs`、`index.mjs`）：`echoedModelOf` 始终改写为请求/解析/当前模型的公开 id，绝不透传上游 raw id 或未知值；流式首个 role 帧、delta/reasoning/tool 帧、收尾 usage 帧与非流式 JSON 全部一致；请求未带 model 时用账号当前模型公开 id；上游帧缺 `modelType` 时回退请求/当前模型公开 id，流式模型值不锁空串；按显示名/旧别名/raw `api.id`/`mcloud/` 前缀请求都归一；图片响应 `model` 统一为请求公开图片模型 id，未带请求且上游未报时省略。
- 测试与检查：新增 `tests/plugin-r5.test.mjs`（10 项：上下文/tag 与长 tag 裁剪、全量公开身份、免费/倍率、显示名与别名回显、流中换模型/工具帧、未带 model 与缺 modelType 回退、图片响应、provider.models 鉴权/失败/last-good）；`tests/account.test.mjs` 增 4 项目录来源/过滤/错误优先级测试；更新 `tests/plugin.test.mjs`、`plugin-r2/r3/r4.test.mjs` 旧断言；`tools/check.mjs` 增至 18 项（limit/output 约束、全量身份映射、上下文 tag/1M 规则与代理对安全、图片可路由校验）。
- 文档：README 模型表与环境/回显说明、`docs/protocol.md` 四/八/十二节、`docs/parity.md` 模型目录行同步；保留 README 顶部本地居中 logo。

怎么验证：
- `node --test`：325 项全部通过，0 失败，0 skipped，exit 0（原文档写 318，按实际校正）。
- `node tools/check.mjs`：18 项全部通过，exit 0。
- `node --check index.mjs`、`node --check src/*.mjs`：全部 exit 0。
- 证据档位：单元/端到端 mock 实跑 + 静态审查；未重载插件，实机未验证。

未验证：
- 未执行 `magpie plugin off/on`、未重启网关、未 reload、未发真实上游请求；运行中的 3425 是否加载新代码未验证。
- 未在真实账号复验：新公开 id/显示名在 magpie 前端标签与上下文徽章的渲染、`paid:false`→免费徽章的宿主显示、真实 401/500 下的 provider.models 行为。

## 0.1.25-local.20261217-r5 — 2026-12-17 公开模型 id 清理与 model 回显归一（同步自安装目录）

改了什么：
- 公开模型 id 与显示名对齐：`huoshan_deepseek_v4_1_flash` → `deepseek-v4.1-flash-1017`（显示名 `DeepSeek V4.1 Flash 1017`）、`huoshan_glm_5_3` → `glm-5.3`（显示名 `GLM-5.3`）；`api.id`/`apiId` 保留上游真实 id，`fallbackModels()`、`fromAccountConfig()`、`provider.models`、`/v1/models` 与 `config()` 一律输出公开 id 与显示名；旧 id 不列在模型表，仅作请求别名。
- 请求匹配：`src/models.mjs` 新增 `PUBLIC_MODEL_IDENTITIES`、`normalizeModelId`、`publicModelIdOf`、`publicModelNameOf`、`modelRequestMatches`；`src/account.mjs` `resolveModelType` 与 `index.mjs` 聊天/图片模型判定统一用 `modelRequestMatches`，同时接受公开 id、显示名、上游 code 与旧别名并映射回上游 code。
- model 回显归一：`echoedModelOf` 请求先归一为目录公开 id（`publicModelIdOf(normalizeModelId(requestedModel))`），宿主传 raw api.id 或带 `mcloud/` 前缀时响应 `model` 不再露出 raw id；等价集继续识别 raw code、公开 id、显示名与别名，真实换模型或未知值原样透传；非流式与流式同规则。
- 测试与检查：新增 `tests/plugin-r4.test.mjs`（8 项：公开 id、旧别名、显示名、回显矩阵与 `modelRequestMatches`）；`tests/plugin.test.mjs`、`tests/upload.test.mjs`、`tests/plugin-r3.test.mjs` 断言更新为公开 id；`tools/check.mjs` 新增第 16 项（公开 id 与显示名对齐、旧 id 只作别名）；`docs/protocol.md`、`docs/parity.md` 与 README 回显说明同步。

怎么验证：
- `node --test`：304 项全部通过，0 失败，0 skipped，exit 0（原 296 项 + 新增 8 项）。
- `node tools/check.mjs`：16 项全部通过，exit 0（含公开模型 id 与显示名规则）。
- 证据档位：单元/端到端 mock 实跑 + 静态审查；未重载插件，实机未验证。

未验证：
- 未执行 `magpie plugin off/on`、未重启网关、未 reload、未发真实上游请求；运行中的 3425 是否加载新代码未验证。
- 宿主 magpie 前端 rawId/tell 展示规则与真实账号流式/非流式回显未在重启后的真实窗口复验。

## 0.1.25-local.20261217-r4 — 2026-12-17 文档统一（bohr 风格）

改了什么：
- README 按 bohr 风格重写：居中图标头、徽章、模型分组表、选项与环境变量表、导出账号脱敏规则、文件对照与已知限制；保留全部既有事实与限制，不写本机路径。
- NOTICE 吸收原 `PROVENANCE.md` 的来源、基线、三轮打磨与测试/验收数字，补充第 4 轮文档记录与安全边界。
- 新增 `assets/icon.png`（由 `src/icon.mjs` 图标渲染，256×256）、`.gitattributes`（LF + PNG 二进制）与 `.github/workflows/test.yml`（语法检查、`node tools/check.mjs`、`node --test`）；`package.json` 仓库字段指向 `https://github.com/magpie-provider-Zey/magpie-mcloud`，补 `author`/`homepage`/`bugs`，`files` 移除 `PROVENANCE.md` 并加入 `CHANGELOG.md`、`assets`。
- 删除 `PROVENANCE.md`；不改插件代码、测试语义、已安装插件目录与补丁集；不执行 git commit/push。

怎么验证：
- `node --test`：296 项全部通过，0 失败，exit 0。
- `node tools/check.mjs`：15 项全部通过，exit 0。
- 文档改动检查：README 行数在上限内、相对链接可达、环境变量名覆盖、无真实凭据/手机号/本机路径。

## 0.1.25-local.20261217-r3 — 2026-12-17 第三轮更高标准增量打磨（本地补丁）

改了什么：
- 导出账号安全（默认脱敏）：`src/export-accounts.mjs` 默认只导出脱敏元数据（手机号打码、`access`/`refresh`/`authorization` 等字段写 `[REDACTED]`、记录标 `credentialsRedacted: true`）；完整凭据仅在显式 `includeCredentials`、插件选项 `exportCredentials` 或环境变量 `MCLOUD_EXPORT_CREDENTIALS=1` 下导出，文件名区分 `credentials`，写后校验 0600（POSIX）并拒绝可被他人写入的目标目录；动作确认文案随模式切换。
- OpenAI 参数边界：新增 `src/params.mjs`；`temperature`/`top_p`/`max_tokens`/`max_completion_tokens`/`stop` 校验类型与范围（非法 400，不打上游），合法但上游不支持的值忽略并写入响应头 `x-magpie-ignored-params`（JSON 与 SSE）；`response_format` 只接受默认文本，`json_object`/`json_schema` 明确 400；图片 `response_format` 新增支持 `url`（不下载）与 `b64_json`（默认），非法值 400；模型能力声明 `capabilities.temperature` 改为 `false`。
- 韧性与并发：新增 `src/config.mjs` 与 `src/pacing.mjs`（按账号哈希的最小请求间隔 + 抖动，支持取消并回滚槽位，默认 0 = 关闭）；接入聊天与图片生成；`src/cooldown.mjs` 增加冷却过期清理与短时间重复命中 2 倍递增（封顶受 `MCLOUD_MAX_COOLDOWN_MS` 约束）；single-flight 对已取消 signal 不再启动共享请求；CDP 登录校验失败原因经 `redactText` 脱敏。
- 可配置环境变量：`MCLOUD_FIRST_PACKET_TIMEOUT_MS`（60000）、`MCLOUD_STREAM_IDLE_TIMEOUT_MS`（120000）、`MCLOUD_MAX_COOLDOWN_MS`（1800000）、`MCLOUD_REQUEST_INTERVAL_MS`（0）、`MCLOUD_REQUEST_JITTER_PCT`（20）、`MCLOUD_EXPORT_CREDENTIALS`（关）；非法值回落默认。
- 测试与检查：新增 `tests/plugin-r3.test.mjs`、`tests/pacing.test.mjs`，扩充导出、冷却、single-flight 取消、并发切换、CDP 登录、上传边界测试（262 → 296）；`tools/check.mjs` 从 12 项扩到 15 项（导出默认脱敏、环境变量文档覆盖、能力声明一致）；来源与轮次记录并入 `NOTICE.md`；README/protocol/NOTICE 同步。

怎么验证：
- `node --test`：296 项全部通过，0 失败，0 skipped，exit 0。
- `node tools/check.mjs`：15 项全部通过，exit 0（含无注释、短名、错误码词表、文档行数上限 README 80 / parity 45 / protocol 260）。
- 改动与新增 `.mjs` 文件 `node --check` 全部 exit 0；补丁集在 `_upstream/mcloud-0.1.25` 临时副本上实测 `git apply --check`、apply 与 `reapply.ps1` 通过。
- 证据档位：单元/端到端 mock + 静态审查；改后未重载插件。

未验证：
- 未执行 `magpie plugin off/on`、未重启网关、未 reload、未发真实上游请求；运行中的 3425 是否加载新代码未验证。
- 未在真实账号复测：`response_format` 行为、`x-magpie-ignored-params` 宿主处理、图片 `response_format=url` 的签名地址可用性、真实节流/冷却递增/429 Retry-After、环境变量超时在长流上的表现、导出完整凭据时的 Windows ACL 实际效果。
- 上游仓库 404 与 `plugins.json` `autoUpdate` 状态未在本轮改动（需主会话决定）。

## 0.1.25-local.20261217-r2 — 2026-12-17 第二轮深度打磨（本地补丁）

改了什么：
- 图片模型归属（P0）：`/v1/images/generations` 不再回显请求模型。只允许已实测可路由的账号默认生图模型别名；`Wan2.7-Image` 等未验证图片模型返回 501 `not_implemented` 且不发上游；响应 `model` 只写上游 `flowResult.modelType`，上游没报就不写。
- 流式 model 回显（P0）：delta 帧、收尾 usage 帧与非流式统一走 `echoedModelOf`：仅当 `flowResult.modelType` 与请求等价（目录 id/code/显示名）时回显请求的 magpie model id；真实换模型或未知值透传上游实际值；按显示名请求时帧间一致。
- 401 登录失效（P0）：`jsonError` 支持自定义 headers；所有 401（`01000002` / `01000005` / 本地过期 / 未登录）统一带 `X-Magpie-Sign-In: expired`。
- 模型切换竞态（P0）：`src/account.mjs` 新增 `runWithAccountModel` 账号级读写闸门（决策互斥 + 在途轮次 + 排空等待 + 队列内二次检查）；冷启动同模型 N 路并发只切一次并并行执行，不同模型先排空在途轮次再切换，互不串味。
- 错误与冷却（P1）：`UpstreamError` 保留响应头；429 读取/透传 `Retry-After`（秒数与 HTTP 日期均支持，超大值不原地等待）与 `x-ratelimit-*`；新增 `src/cooldown.mjs` 按账号哈希冷却（429 按 Retry-After、402 30 分钟、风控 403 10 分钟，封顶 30 分钟），冷却期内返回 429 `account_cooldown`；403 拆 `risk_control` / `content_filtered` / `permission_denied` 并附中文提示；`AbortError` 映射 499 `request_aborted`。
- 脱敏（P1）：新增 `src/redact.mjs`（Basic/Bearer/JWT/Key/手机号/mobile 组合/字段名）；应用到错误文案、`UpstreamError.body`、上游响应摘要与登录失败原因。
- 流式与超时（P1）：SSE 由 300 秒整请求硬上限改为首包 60 秒 + 空闲 120 秒超时；`readSse` 支持多行 `data:` 拼接，收到 `finishReason:stop` / `isTypeWriteEnd` / `[DONE]` 后立即停止并取消 reader；JSON 与 SSE 同时写 `reasoning_content` 与 `reasoning`。
- 目录缓存（P1）：`ensureUserId` / `accountModels` 加 single-flight（按账号+令牌 SHA-256 哈希键，Map 不存明文令牌）与 last-good 快照（TTL 过期后上游失败先回旧目录并标 `stale`，失败不缓存）；缓存键哈希化。
- 上传与登录（P1）：`upload.mjs` complete 失败不再吞错、不写成功缓存；CDP 登录新增 `createLoginCandidateGate` 候选去重与 2/4/8/15 秒退避（`waitForLogin` 使用）。
- 文档：README 补模型表、文件对照、已知限制与验收命令；新增 `NOTICE.md`；更新 `docs/protocol.md` 与 `docs/parity.md`；`package.json.files` 加入 `NOTICE.md`。

怎么验证：
- `node --test`：262 项全部通过，0 失败，exit 0（新增覆盖：图片模型 501/如实 model、流式换模型/显示名/未知透传、reasoning 双写、401 头、429 Retry-After 与冷却、403 三分类、AbortError、脱敏、SSE 多行/停读/超时、single-flight/last-good/哈希键、模型闸门并发、complete 失败、CDP 候选退避）。
- `node tools/check.mjs`：12 项全部通过，exit 0（含无注释、短名、错误码词表、文档行数上限）。
- 改动与新增 `.mjs` 文件 `node --check` 全部 exit 0；补丁集在 `_upstream/mcloud-0.1.25` 临时副本上实测 `git apply --check`、apply 与 `reapply.ps1` 通过。
- 证据档位：单元/端到端 mock + 静态审查；改后未重载插件。

未验证：
- 未执行 `magpie plugin off/on`、未重启网关、未发真实上游请求；运行中的 3425 是否加载新代码未验证。
- 未在真实账号复测 `Wan2.7-Image` 501、真实 429/403 文案与冷却、`X-Magpie-Sign-In` 在宿主的实际效果、SSE 空闲超时与长流、`upload complete` 失败后的云盘清理行为。
- 导出账号仍为明文下载（保留现状，仅确认+0600+ACL 提示），未做加密改造。
- 上游 404 与 `plugins.json` 的 `autoUpdate` 状态未在本轮改动（需主会话决定）。

## 0.1.25 — 2026-12-16 工具结果图片迁移测试与真实复测

- 修复 `src/tools.mjs` 两处过短局部变量名（`id` → `expectedRequestId`），`node tools/check.mjs` 全部通过。
- 测试：新增端到端「工具结果图片迁移」用例（`role:"tool"` 里的 `image_url` 移入后续 user 消息、保留工具结果文字并挂 attachment），工具调用 request_id/转义/历史回传覆盖保持；`node --test "tests/**/*.test.mjs"` 200 项通过。
- 真实账号复测（mcloud / 178****4697）：`Seedream-5.0-flash-image` 经 `/v1/images/generations` 200，28.4s，`b64_json` 5,976,996 字节，响应 `model=Seedream-5.0-flash`；`huoshan_deepseek_v4_1_flash` 工具第 1 轮非流/流式 200 `finish_reason=tool_calls`（`get_weather` 参数 `{"city":"上海"}`），带 `role:"tool"` 第 2 轮 200 `finish_reason=stop` 返回「23°C」；额度窗口 26760/500000 Token。
- 文档：`docs/reverse/mcloud/reconcile.md` 补 2026-12-16 真机记录；`docs/protocol.md` 保持原行数上限。

## 0.1.24 — 2026-12-14

对照云盘 Android 13.4.2 清掉上一轮未决项。证据在 `docs/protocol.md`、`docs/reverse/mcloud/`。

- **卡片回答**：只有卡片没有正文时不再回 400，改为 200 文本 `【云盘卡片 021（功能搜索）】<上游文案>`，`finish_reason:"stop"`；没有文案时写「需要在中国移动云盘 App 里操作」。实测「把 D:\照片\a.jpg 传到网盘根目录」返回 200 与卡片原文。
- **图片持久化**：`/v1/images/generations` 生成后立即下载并返回 `b64_json`（实测 6,251,411 字节 PNG），下载失败才回退 `url`。宿主不再依赖 24 小时签名链接。
- **PNG**：上一轮「1 bit PNG 被拒」是误判。矩阵实测 RGB 8 bit（32/64/256）、RGBA、调色板 1/8 bit、灰度 1/8 bit 全部通过；失败文件是 IHDR/IDAT CRC 坏、块边界断裂。上传前校验块结构与 CRC，坏 CRC 无损重算（实测修复后回答「红色」），截断文件返回 400「图片不是完整的 PNG：<原因>」。
- **倍率**：删除全部静态 `rate` 表。实测两轮（999+4803 字、1499+18279 字）前后 `benefitUsed` 与 `totalTokens` 都是 26760（含 65 秒等待），`tokenRatio` 全为 null、`paid:false`：扣费为 0，不写倍率、不标免费。
- **套餐**：`queryUserBenefits {account, isNeedBenefit:0}` 用 Basic 令牌实测 200，推翻「调不动」结论；有 `memberLvName` 时写 `plan`，本账号 `userSubMemberList` 为空，卡片不写。
- **视频**：从 Dex 与 bundle 定位 config/get、estimate、create、query、batchGet、myWorks、retry、delete、transferFile。实测 create（generateMode 2 文生视频）返回 `{taskId, estimatedTokens, userBalance, sufficient:false}`，query 返回 `taskStatus:3` + `10000007`。成功态 `file`、状态 0/1/2、下载字段未核实；最便宜任务 2,106,500 tokens 高于余额 473,240，无模型实测成功，所以模型不列、`/v1/videos` 不实现。契约与缺口表见 `docs/protocol.md` 八。
- **测试**：新增 `tests/png.test.mjs`（6 项）与卡片、b64、plan 用例；`node --test` 187 项全绿，`node tools/check.mjs` 全过。
- **清理**：删除云盘 `AI空间/AI助手/对话文件` 下本轮测试生成的 15 个 `ai_*` 文件（8 个 PNG 格式矩阵、红/蓝 256 PNG、坏 CRC PNG、PDF/DOCX、Python logo、1 个 64×64 PNG）；删后复查目录只剩 6 个 2026-11-29 至 12-06 的旧上传，不属于本轮，未删除。目录列举与删除接口实测：`/hcy/file/search`（`pageInfo.pageCursor`）与 `/hcy/file/batchDelete`（`fileIds`），记入 `endpoints.json`。

## 0.1.23 — 2026-12-13

- 工具解析支持未闭合 `<tool_call>`：qwen3.8-flash 实测只输出开标签和 JSON，旧解析当正文；现在解析成 `tool_calls`，残留 `</arg_value>`/`<parameter>` 标签清掉。
- 附件 URL 安全：拒绝本机/内网（10/172.16-31/192.168/169.254 等），单文件 32 MiB 上限，最多 3 次重定向，30 秒超时。
- 工具调用按模型实测收口：11 个聊天模型返回 `tool_calls`；`huoshan_glm_5_3` 只回文字、`jiutian` 带工具提示返回空正文，两个模型 `toolcall` 改为 false。
对照云盘 Android 13.4.2（APK `mCloud_13.4.2_30134229_000.apk`，SHA256 `b0a5e894…8b59d8`）重做逆向并修复。

- **视觉**：公网 `image_url` 之前被丢弃（只留 `[图片]` 文本）。现在先下载（带浏览器 UA）再走三步上传，挂 `attachmentTypeList:[3]`。实测 Python 官方 logo 回答「Python」，256×256 纯红 PNG 回答「红色」（`docs/protocol.md` 五）。
- **文生图两段式**：上游对「画一张…」先回 `outputCommand.command:"002"` 与润色提示词，旧版把润色文案当正文。现在扣住正文，自动再发 `dialogueInput.command:{command:"002"}`，返回 `![图片](url)`。流式与非流式都实测通过。
- **正文归因**：卡片不再固定报「没有回答正文」。按 `INTENTION_COMMANDS`/`SUB_INTENTION_COMMANDS` 译出指令名并带 `leadCopy.promptCopy`，返回 400 `upstream_intention`。`tool_choice=none` 抹掉标记后单独归因。
- **工具调用**：新增 `tool_choice` 的 `required` 与指定函数（只发该函数清单 + 必调提示）；非法 JSON 拒绝原因补期望形状与 160 字片段。上游 13.4.2 无原生工具协议（全量 bundle 0 命中），仍是提示词模拟。
- **登录**：无浏览器或 `MCLOUD_DISABLE_CDP=1` 时不再直接失败，返回 `method:"code"` + 登录地址 + 粘贴步骤；新增「粘贴令牌」方法。登录成功立即 `client.auth.set` 并先校验。
- **模型**：删除发明的 `happyhorse-1.1-r2v`、白名单外的 Kimi 与 3 个视频模型，目录 15 个（13 聊天 + 2 图片）；`limit.output` 由 0 改为 32768（实测下界：单轮 133346 字符、`stop`）；删除假的 `variants` 档位。
- **额度**：`used > 0` 输出 `marker`；删除把 provider 名当 `plan`、把令牌有效期当 `until`、写死 `renew:"off"` 的三个字段。
- **错误映射**：`01000001` 只有文案点名模型才 404，否则 400 原样返回（1 bit PNG 的「参数错误」不再被误标成模型不存在）。
- **性能**：历史切分去掉每轮 sort（1000 条 1.60→0.78 ms）；附件只算一次 sha256；4MB 图片重复轮 0 次上传请求（p50 18.1 ms）。基线见 `docs/protocol.md` 十。
- **文档**：新增 `docs/parity.md`、`docs/reverse/mcloud/{endpoints.json,reconcile.md,captures/}`。
- 验证：`node --test` 173 项全绿（新增 19 项，含 5 条 400–600 例随机不变量）；`node tools/check.mjs` 全部通过；真实账号经 `auth.loader` 复测文本、流式、非流式、工具三态、视觉两态、PDF/DOCX、图片生成、对话画图、卡片归因、额度、15 个模型。
- 未复核：倍率（旧表）、套餐等级（网页会员接口调不动）、视频创建字段（只在 Dex 里）。

## 0.1.22 — 2026-12-12

额度判定补上「已用尽 / 无可用额度」两态（`src/usage.mjs` 的 `tokenWindowFromBenefit`）。

- 授予为 0、有已用 → 文字窗口「已用尽」；授予为 0、无已用 → 「无可用额度」。原实现先走余额分支，`granted === 0` 时输出 `balance: 0`，这两行永远不可达。
- 余额窗口只在没有总量、给了余额时出现；授予为 0 不再进余额分支。
- `tools/gen-package.mjs` 改为只重写 `package.json` 的 `magpie.icon`，版本号与 `magpie.providers` 等字段取现有清单（原脚本内嵌 0.1.19 的旧清单，跑一次会抹掉 providers 与版本）。
- 验证：`node --test` 154 项全绿（`tests/usage.test.mjs` 覆盖授予为 0 的两态与 500 组随机不变量）；`node tools/check.mjs` 全部通过。

## 0.1.21 — 2026-12-12

额度卡片按宿主窗口契约重写（`src/usage.mjs` 与 `index.mjs` 的 `usage` 钩子）。

- Token 画条窗口不再给 `display`（宿主不读画条窗口的 `display`），删除 `formatTokens` 文案函数。
- `readTokenBenefit` 保留缺失字段为 `null`，不再把缺失的 `benefitValue` / `benefitUsed` 写成 0。
- `used` 只 clamp 下限；超支时百分比可大于 100，不再截断。
- 有总量时一律画条，`amount` 缺失由 `granted - balance` 反推；总量与已用都缺时给文字窗口「未提供额度数据」。
- 没有总量、只有剩余时给余额窗口 `{ name, unit, balance, balanceText }`；授予为负给「未设上限」。
- 新增 `tests/usage.test.mjs`（8 项）。

## 0.1.20 — 2026-12-06

- 修复登录窗口误报「登录窗口没起来：浏览器进程已退出」：Chrome 启动器进程在 3–5 秒后退出不再判定为失败，以调试端口 `DevToolsActivePort` 可用为准。
- 登录窗关闭判定改为探测调试端口，连续两次不可用才返回「登录窗口被关闭了」。
- 已实测：Chrome 158 启动 348 ms 后调试端口就绪，启动器 4.6 秒后退出；修复后能正常启动并连上 CDP。

## 0.1.19 — 2026-12-05

- **历史从 `dialogue` 挪到 `prompt`**：`dialogue` 的字符上限按模型校验，数值等于该模型的 `maxInputLength`（DeepSeek-V4.1-Flash 39500 通过、40000 返回 `10030301`；九天大模型 8555 通过、12034 返回 `10030301`；Qwen3.8-Max 45000 通过）。`prompt` 不参与这个校验：13 个模型在 `prompt` 放 45000 字符时全部正常回答，包括只声明 9000 的九天大模型。`prompt` 也更快：同样 16000 字符，放 `dialogue` 要 13.6 秒，放 `prompt` 要 4.2 秒。
  - 300 轮历史（21463 字）：改动前 15.8 秒、关键事实丢失；改动后 4.1 秒、工具调用带走关键事实。
  - 11000 轮历史（814406 字 prompt）：11.0 秒、工具调用参数正确。
  - 20 轮以内耗时差别在 1 秒内。两边都是 2 到 3 秒。
- 新增 `buildTurnPayload()`、`buildHistoryText()`、`buildCurrentTurnText()`、`buildPromptText()`。
- 新增 `historyBudget` 参数，默认 840000。超出预算时保留最近的尾部、丢弃头部，所以最早的对话会丢（13000 轮时第 3 轮的事实被丢弃）。超长重试时一并减半：实测预算 50000 的单轮第一次被拒，减半到 25000 后成功，两轮共 5.7 秒。
- 当前轮的工具链路仍留在 `dialogue`。最后一条用户消息及其后的工具调用与工具结果不拆开。
- 服务端意图路由仍读 `dialogue`。当前轮仍在 `dialogue`，所以当前轮的功能推荐卡片照旧触发；历史不再参与路由判断。
- `prompt` 的顺序固定为：system 文本、历史、提醒文本。
- 测试 137 项。

## 0.1.18 — 2026-12-03

- **撤销插件层的工具参数 schema 校验**：只要求参数是 JSON 对象；必填、类型、嵌套条件全部交给工具属主（客户端）校验。修复 `memory` 这类「传 `entries` 时忽略顶层 `target`」的批量写法被插件误判为缺少必填参数、整轮失败的问题。
- 非法 JSON 的拒绝原因改为「工具名：工具调用内容不是合法 JSON：片段」，不再只有正文前 120 字符。
- 未知工具与非法 JSON 仍回灌一次；最终失败返回明确错误。
- 测试 130 项。

## 0.1.17 — 2026-12-03

- **未知模型返回 404**：`gpt-not-exist` 这类不在账号目录里的模型不再回落到默认模型；模型目录读取失败返回 502，不再静默换模型。
- **空 messages 返回 400**：不再发上游请求。
- **tool_choice=none**：模型仍输出工具标记时，从流式正文和最终正文里删除，不再流出 68 字符标记。
- **属性式 tool_call**：`<tool_call name="bash">` 不再把标签当正文流给客户端。
- **多调用部分非法**：一个合法调用加一个被拒调用时，回灌一次拒绝原因；仍失败就报错，不返回部分 `tool_calls`。
- **只有思考没有正文**：直接报错，不再触发空流重试。
- **卡片/非回答指令**：不进入空流重试，一次请求就返回明确错误。
- **围栏工具调用**：解析后不残留空围栏或开围栏。

## 0.1.16 — 2026-12-03

- **撤销模型切换校验**：用户选择的模型与上游实际 `flowResult.modelType` 不一致时，不再返回 502，继续返回上游回答；响应 `model` 用上游实际模型。
- 0.1.15 的其余修复保留：卡片/非回答指令报错、上下文预算、工具拒绝回灌、重试上限、兼容性处理。

## 0.1.15 — 2026-12-03

- **模型切换校验**：对话返回的 `flowResult.modelType` 与请求模型不一致时返回 502「模型切换未生效」，不再用请求 id 掩盖实际模型。
- **卡片/非回答指令**：流式与非流式都不再返回空正文 + `stop`；卡片或 `outputCommand !== "000"` 且无正文时返回明确错误。
- **上下文预算**：按账号 `maxInputLength` 的 70% 计算预算（40000 → 28000，800000 → 56000，9000 → 6300），保留首条任务、最后一条用户消息与最新工具结果；超长内容按消息中间截断并加标记。
- **工具调用失败**：参数被拒时把原因回灌一次；最终仍失败返回错误，不再空 `stop`。空流只重试一次。
- **兼容性**：读取 `tool_choice:"none"`；校验嵌套对象/数组的必填与类型；解析 `<invoke>` / `<parameter>` 与带 `name` 属性的 `<tool_call>`；`usage.prompt_tokens` 计入对话正文；`images/generations` 遵循 `n`。
- 测试增至 120 个，全部通过。

## 0.1.14 — 2026-12-02

- **模型目录改读 `agent/list`**：登录后从 `/api/adapter/assistant/agent/list` 取本号模型清单，`config/get` 补充图片/视频模型；不再只依赖 `config/get`。
- **倍率自动发现**：`agent/list` 的 `tokenRatio` 映射到 magpie `rate`，优先于静态值。当前个人账号所有模型 `tokenRatio` 都是 `null`，因此使用旧逆向表里的静态倍率；有值时自动覆盖。
- **静态倍率**：补回旧逆向数据 `_research/A-upstream.md` 与 `_tmp/mcloud-ai-proxy` 的 `ratio`：Qwen3.8-Max 1.5、Qwen3.8-Flash 0.18、Qwen3.7-Plus 1.5、Qwen3.6-Plus 1、Qwen3.5-Plus 0.6、DeepSeek-V4.1-Flash 1、DeepSeek-V4-Pro 2.5、DeepSeek-V4-Flash 1、GLM-5.3 3.5、GLM-5.2 1、豆包 1、九天 1。
- **上下文自动发现**：`maxInputLength` 映射到 `limit.context`。实测 Qwen3.8 系列 800000，DeepSeek/GLM/Kimi/豆包 40000，九天 9000。

## 0.1.13 — 2026-12-01

- **去掉旧接口兜底**：模型列表与切换只走新版 `/api/adapter/assistant/agent/*`，不再回退 `/api/outer/assistant/chat/config*`。
- **默认并发改为 20**：实测 20 并发全部 200，`maxConcurrency` 默认与上限都改为 20。
- **图片/视频模型可见**：模型列表加入 2 个图片模型与 4 个视频模型（含旧配置才有的 `happyhorse-1.1-r2v`）；图片模型输出 `image`，视频模型输出 `video`。
- **新增 `/v1/images/generations`**：用 command `002` 生成图片并返回图片 URL；聊天接口收到图片/视频模型时明确提示不要走 `/chat/completions`。

## 0.1.12 — 2026-12-01

- **改用新版 Agent 配置接口**：模型列表从旧接口的 13 个增加到 14 个，补上 `moma_kimi_k3_1_pro`（Kimi-K3.1-Pro）；模型切换改走 `/api/adapter/assistant/agent/config/set`，Kimi 实测可对话。
- **识别视频/图片模型**：新版配置同时返回 3 个视频模型（HappyHorse1.1、Seedance2.0、wan3.0-video）与 2 个图片模型（Seedream-5.0-flash、Wan2.7-Image）。它们不在聊天模型列表中，插件不把视频/图片模型当聊天模型暴露。

## 0.1.11 — 2026-12-01

- **错误原样透传**：去掉 401、超长、404、图片、429 等兜底文案里的原因推测和建议；上游有 `message` 就原样保留，缺 `message` 只写 `上游返回 <status>`。
- **无权限码映射**：上游 `200 + success:false + 05050006` 映射为 `403 permission_denied`，保留原话「暂无权限！」。
- **不再丢弃上游错误文本**：`errorMessage` 只忽略明确表示成功的值，`quota exceeded`、`forbidden` 等不再被过滤。
- **流式错误保留状态**：`turnErrorResponse` 不再固定 502；上游有 `status` 时按原状态映射。
- **工具结果后自动继续**：最后一条是 `tool`/`function` 时补一句「请根据上面的工具结果回答我」，模型不再返回空正文。

## 0.1.10 — 2026-12-01

- **浏览器目录扩到常见 Chromium 内核**：Windows 先查注册表 `App Paths`，再查 Chrome、Chrome Canary、Chromium、Edge、Brave、Vivaldi、Opera、360、QQ、搜狗、2345、猎豹、Maxthon、UC、夸克、Yandex、Whale、Arc；macOS 增加 Brave、Vivaldi、Opera、Yandex、Whale、Arc；Linux 增加 Brave、Vivaldi、Opera、Yandex 的系统路径与 Flatpak。

## 0.1.9 — 2026-12-01

- **补齐跨平台浏览器查找**：macOS 增加 Chrome、Chrome Canary、Edge、Chromium 的 `/Applications` 与 `~/Applications` 路径；Linux 增加 Flatpak 的系统与用户路径；macOS/Linux 的 `PATH` 查找增加 `google-chrome-stable`、`microsoft-edge-stable`、`chrome`、`msedge`。Windows、macOS、Linux 均可用 `MCLOUD_BROWSER_EXE` 覆盖。

## 0.1.8 — 2026-12-01

- **登录态改为从所有页面读取**：不再固定第一个 139 页面。每次轮询扫描全部 page target，并读取 `localStorage`、`sessionStorage`、Vuex auth 与浏览器 cookie。任意登录方式只要成功，就能取到状态。

## 0.1.7 — 2026-12-01

- **修复浏览器登录没有「继续」按钮**：`authorize` 返回的 `url` 从空串改为云盘登录页。宿主在拿到非空 `url` 时才渲染继续按钮；窗口仍由插件自己打开，不会重复弹浏览器。

## 0.1.6 — 2026-12-01

- **清理重复与死代码**：`AI_BASE` 只保留 `src/api.mjs` 一处，`models.mjs` 与 `index.mjs` 都从那里导入；删掉 `auth.options` 空数组与只能由测试调用的 `resetAccountCaches`、`clearUploadCache` 导出，以及 `UPSTREAM`、`THINK_VARIANTS`、`NO_VARIANTS`、`leadCopyText` 的多余导出。行为不变。

## 0.1.5 — 2026-12-01

- **额度窗口按百分比上报**：`used` 改为 0-100 的百分比；绝对已用量放在 `amount`，并补上 `unit: "Token"`。此前 `used` 直接给绝对 token 数，进度条会画错。
