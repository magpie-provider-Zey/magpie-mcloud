<div align="center">
<img src="assets/icon.png" width="112" alt="移动云盘灵犀">

# 移动云盘灵犀 for magpie
### 一条 Basic 令牌接进灵犀：流式对话、视觉与文档、文生图、提示词工具调用。

[![version](https://img.shields.io/badge/version-0.1.25-111111)](CHANGELOG.md) [![provider](https://img.shields.io/badge/provider-mcloud-2f81f7)](#通道与请求) [![models](https://img.shields.io/badge/models-13%20chat%20%2B%202%20image-6ea8fe)](#模型目录) [![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

<sub>私人仓库 · 仅限受邀成员使用 · 基于 <code>baijiu666/magpie-mCloud</code> 0.1.25（提交 <code>407bbdd</code>）· 维护 <a href="https://github.com/Zey0829">Zey0829</a></sub>
</div>

---

> 非官方插件，与中国移动、移动云盘、灵犀没有隶属或合作关系。私人仓库，请勿外传或公开分发。

把 [magpie](https://usemagpie.ai) 接到中国移动云盘「灵犀」AI。运行期纯 HTTP、无外部依赖；支持浏览器登录或粘贴令牌、流式/非流式对话、视觉与 PDF/Word、文生图、提示词模拟的工具调用、卡片回答与额度卡片。上游 `baijiu666/magpie-mCloud` 0.1.25 在 2026-12-17 为 HTTP 404，本仓库是独立维护副本；来源、基线、多轮打磨与补丁重放说明见 [NOTICE.md](./NOTICE.md) 与 [CHANGELOG.md](./CHANGELOG.md)，重装或升级后先跑补丁集 `reapply.ps1`。

## 通道与请求

- 登录：浏览器登录打开受控 CDP 窗口（临时 profile 每次新建、结束删除）；无可用 Chromium 浏览器或 `MCLOUD_DISABLE_CDP=1` 时返回登录地址与粘贴步骤（`method:"code"`），不直接失败。粘贴令牌接受整条 Basic 令牌或 `mobile:手机号:令牌`；登录成功先调 `user/getUser` 校验再立即写入账号库。
- 通道：`https://ai.yun.139.com` 灵犀 SSE（`POST /api/outer/assistant/chat/v2/add`）；模型是账号级状态，切换走 `/api/adapter/assistant/agent/config/set`。只提供 `/chat/completions`（流式/非流式）、`/images/generations` 与 `/models`，其它路径 501。
- 附件与流式：data URI/公网图片、PDF、Word 先上传到用户云盘，PNG 校验块结构与 CRC（坏 CRC 无损重算），`complete` 失败明确报错且不写缓存；响应同时写 `reasoning_content` 与 `reasoning`；SSE 支持多行 `data:`，收到 `finishReason:stop` / `isTypeWriteEnd` / `[DONE]` 立即停读并取消 reader；默认首包 60 秒、空闲 120 秒超时，不再有 300 秒整请求上限；空流重试 1 次；卡片按 200 文本返回 `【云盘卡片 <code>（<name>）】<文案>`。
- 参数边界：`max_tokens`/`max_completion_tokens` 须为正整数，`temperature` 0–2，`top_p` 0–1，`stop` 为字符串或 1–4 个非空字符串；非法值 400 且不发上游，合法值被忽略并写入响应头 `x-magpie-ignored-params`（JSON 与 SSE）。`response_format` 聊天只接受默认文本，`json_object`/`json_schema` 明确 400（不伪造约束）；图片支持 `b64_json`（默认）与 `url`（不下载），其余值 400；模型 `capabilities.temperature` 为 false。
- 错误与冷却：所有 401 带 `X-Magpie-Sign-In: expired`；403 分 `risk_control`（风控，冷却 10 分钟）、`content_filtered`、`permission_denied` 并附中文提示；429 透传 `Retry-After` 与 `x-ratelimit-*` 并按账号冷却（默认 60 秒、受上限约束，不原地等待超长值），冷却期内返回 429 `account_cooldown` 且不发上游；402 冷却 30 分钟；冷却过期自动解除，短时重复命中按 2 倍递增并封顶；`AbortError` 映射 499 `request_aborted`；错误文案、body 摘要与 CDP 登录失败原因经 `src/redact.mjs` 脱敏。
- 并发与节流：`src/pacing.mjs` 按账号哈希串行占位最小请求间隔与抖动，接入聊天、图片生成与两段式生图，等待可取消并回滚槽位；同模型并发共享在途，切模型先排空在途轮次并排队（冷启动同模型只切一次）；single-flight 对已取消 signal 不再启动共享请求，全部等待者取消时中止在途。

## 模型目录

兜底表；实际目录以账号 `agent/list` 为准。13 个聊天模型 + 2 个图片模型；全表 `capabilities.temperature=false`。公开 id 用 slug（`api.id`/`apiId` 保留上游 code，旧 id 仅作请求别名，不列在模型表）。

| 模型 id（显示名） | 上下文 | thinking | toolcall |
|---|---|---:|---|
| `blian_qwen38_max` Qwen3.8-Max；`blian_qwen38_flash` Qwen3.8-Flash；`blian_qwen37_plus` Qwen3.7-Plus；`blian_qwen36_plus` Qwen3.6-Plus；`blian_qwen35_plus` Qwen3.5-Plus | 800000 | 是 | 是 |
| `deepseek-v4.1-flash-1017` DeepSeek V4.1 Flash 1017（上游 `huoshan_deepseek_v4_1_flash`） | 40000 | 否 | 是 |
| `blian_deepseek_v4_pro` DeepSeek-V4-Pro；`blian_deepseek_v4_flash` DeepSeek-V4-Flash；`vlm_huoshan_2_0_lite_thinking_vision` 豆包-2.0-Lite；`vlm_huoshan_2_0_mini_thinking_vision` 豆包-2.0-Mini；`moma_glm_5_2` GLM-5.2 | 40000 | 是 | 是 |
| `glm-5.3` GLM-5.3（上游 `huoshan_glm_5_3`） | 40000 | 否 | 否 |
| `jiutian` 九天大模型 | 9000 | 否 | 否 |
| `Seedream-5.0-flash-image` Seedream-5.0-flash；`Wan2.7-Image` Wan2.7-Image | 图片 | 否 | 否 |

## 选项与环境变量

插件选项 `exportCredentials`（默认 false）与 `MCLOUD_EXPORT_CREDENTIALS` 等效；环境变量非法值回落默认。

| 变量 / 选项 | 默认 | 说明 |
|---|---|---|
| `MCLOUD_FIRST_PACKET_TIMEOUT_MS` / `MCLOUD_STREAM_IDLE_TIMEOUT_MS` | `60000` / `120000` | 首包与 SSE 空闲超时（毫秒） |
| `MCLOUD_MAX_COOLDOWN_MS` / `MCLOUD_REQUEST_INTERVAL_MS` / `MCLOUD_REQUEST_JITTER_PCT` | `1800000` / `0` / `20` | 冷却上限（1000–86400000）、账号级最小请求间隔（0 关闭，上限 10000）与抖动百分比（0–100） |
| `MCLOUD_EXPORT_CREDENTIALS` | 空 | `1`/`true` 时导出完整凭据；默认只导出脱敏元数据 |
| `MCLOUD_DISABLE_CDP` / `MCLOUD_BROWSER_EXE` | 空 | `1` 时不启动登录窗口，改走粘贴令牌；或指定 Chromium 内核浏览器路径 |
| `MCLOUD_AI_BASE` / `MCLOUD_USER_BASE` / `MCLOUD_BENEFIT_BASE` / `MCLOUD_PERSONAL_BASE` | 官方基址 | 对话、userId、权益额度、个人云盘基址覆盖 |
| `MCLOUD_SOURCE_CHANNEL` / `MCLOUD_H5_VERSION` | `101` / `3.5.2` | 上游请求头字段覆盖 |

- 导出账号默认脱敏：只写元数据（手机号打码、`access`/`refresh`/`authorization` 等字段写 `[REDACTED]`、记录标 `credentialsRedacted:true`），文件名不含 `credentials`，动作确认文案提示已脱敏；完整凭据只在显式 `includeCredentials`、插件选项 `exportCredentials: true` 或 `MCLOUD_EXPORT_CREDENTIALS=1` 时导出，文件名含 `credentials`，写入 Downloads 并校验 0600（POSIX；拒绝可被他人写入的目标目录），Windows 下权限取决于目录 ACL，动作 label/confirm 随模式切换。
- 插件不内置凭据，不监听端口，不向任何上游服务自动上报数据，也不包含签到、奖励、邀请等自动化任务。

## 文件对照

- 入口与核心：`index.mjs` 插件入口（config、auth 登录/额度/冷却检查、loader `/models` `/images/generations` 聊天 SSE、provider.models）；`src/account.mjs` userId/模型目录缓存（哈希键、single-flight、last-good）与账号级模型读写闸门；`src/api.mjs` 上游 HTTP（首包超时、JSON/流式、`UpstreamError`）；`src/chat.mjs` 单轮对话（SSE、工具调用、超长/空流重试、思考内容）；`src/protocol.mjs` SSE frame 解析与 `readSse`；`src/errors.mjs` 错误映射；`src/models.mjs` 模型条目、公开 id 与旧别名、目录 id、已验证生图模型与 model 回显规则；`src/images.mjs` 文生图请求与流解析；`src/usage.mjs` 额度与套餐。
- 其余模块与文档：`src/redact.mjs` 脱敏；`src/cooldown.mjs` 账号冷却；`src/upload.mjs` 附件上传（三步，complete 失败明确报错且不写缓存）；`src/cdp-login.mjs` CDP 登录窗口与候选令牌去重/退避；`src/browser-runtime.mjs` 浏览器运行时；`src/config.mjs`/`src/pacing.mjs`/`src/params.mjs` 环境变量、账号级节流、OpenAI 参数校验；`src/export-accounts.mjs` 导出账号；`src/credential.mjs` 凭据解析；`src/tools.mjs` 工具；`src/prompt.mjs` 提示词与历史切分；`src/icon.mjs` 图标；`docs/protocol.md` 协议证据；`docs/parity.md` 11 维对齐；`docs/reverse/mcloud/` 逆向证据；`tests/` 离线测试；`tools/check.mjs` 交付检查；`NOTICE.md` 来源；`CHANGELOG.md` 变更日志。

## 已知限制

- 工具调用为提示词模拟；无视频/语音模型；上游返回卡片或非回答指令时按正文归因，不驱动 App 端卡片操作。
- 生图请求体无模型字段，固定走账号默认生图模型；当前仅实测可路由 `Seedream-5.0-flash`（目录 id `Seedream-5.0-flash-image`）；请求 `Wan2.7-Image` 等未验证图片模型返回 501；响应 `model` 只写上游实际 `flowResult.modelType`，上游没报就不写。
- `model` 回显（非流式与流式同规则）：`flowResult.modelType` 与请求等价（公开 id / 旧 id 别名 / 上游 code / 显示名）时回显目录公开 id（宿主传 raw api.id 或 `mcloud/` 前缀也归一为公开 id）；真实换模型或未知值原样透传；SSE 默认首包 60 秒、空闲 120 秒超时，收到 `finishReason:stop` 或 `[DONE]` 即停读取消，不再有 300 秒整请求上限。
- 账号级 429/风控/额度冷却会影响该账号后续请求；本地冷却最长受 `MCLOUD_MAX_COOLDOWN_MS`（默认 30 分钟）约束，不原地等待超长 `Retry-After`；模型缓存与目录以账号为键，并发切换按账号排队；更多协议细节、证据与未验证项见 `docs/protocol.md`、`docs/parity.md` 与 `CHANGELOG.md`。

## 安装与测试

```bash
magpie plugin add github:magpie-provider-Zey/magpie-mcloud
node --test && node tools/check.mjs && node --check index.mjs
```

CI 在 `.github/workflows/test.yml` 运行语法检查、`node tools/check.mjs` 与 `node --test`；离线测试 304 项、检查 16 项。

## 许可与来源

MIT，见 [LICENSE](./LICENSE)；来源、基线、多轮打磨与补丁说明见 [NOTICE.md](./NOTICE.md)，变更记录见 [CHANGELOG.md](./CHANGELOG.md)。
