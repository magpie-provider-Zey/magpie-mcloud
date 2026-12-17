# magpie-mCloud

把中国移动云盘「灵犀」AI 接进 magpie（本地维护版，基于 0.1.25）。

## 来源与安装

- 上游仓库 `github:baijiu666/magpie-mCloud` 在 2026-12-17 为 HTTP 404；本目录是本地维护副本，补丁集与重放脚本在 `E:\Claude\.code\magpie-runtime\plugin-patches\magpie-mcloud`。
- 已装目录：`C:\Users\85703\.config\magpie\plugins\node_modules\@baijiu666\magpie-mcloud`；重装或升级后先跑补丁集 `reapply.ps1`。

## 使用

- 浏览器登录或粘贴令牌；运行期纯 HTTP，无外部依赖。
- 聊天流式/非流式，支持视觉、PDF/Word、图片生成与提示词工具调用；额度卡片。
- 401 一律带 `X-Magpie-Sign-In: expired`；429 透传 `Retry-After` 并记账号冷却；错误文案与 body 摘要会脱敏。

## 模型（兜底表；实际目录以账号 `agent/list` 为准）

| 模型 id | 显示名 | 上下文 | thinking | toolcall |
|---|---|---:|---|---|
| `blian_qwen38_max` | Qwen3.8-Max | 800000 | 是 | 是 |
| `huoshan_deepseek_v4_1_flash` | DeepSeek-V4.1-Flash | 40000 | 否 | 是 |
| `huoshan_glm_5_3` | GLM-5.3 | 40000 | 否 | 否 |
| `blian_qwen38_flash` | Qwen3.8-Flash | 800000 | 是 | 是 |
| `blian_deepseek_v4_pro` | DeepSeek-V4-Pro | 40000 | 是 | 是 |
| `blian_deepseek_v4_flash` | DeepSeek-V4-Flash | 40000 | 是 | 是 |
| `blian_qwen37_plus` | Qwen3.7-Plus | 800000 | 是 | 是 |
| `blian_qwen36_plus` | Qwen3.6-Plus | 800000 | 是 | 是 |
| `blian_qwen35_plus` | Qwen3.5-Plus | 800000 | 是 | 是 |
| `vlm_huoshan_2_0_lite_thinking_vision` | 豆包-2.0-Lite | 40000 | 是 | 是 |
| `vlm_huoshan_2_0_mini_thinking_vision` | 豆包-2.0-Mini | 40000 | 是 | 是 |
| `moma_glm_5_2` | GLM-5.2 | 40000 | 是 | 是 |
| `jiutian` | 九天大模型 | 9000 | 否 | 否 |
| `Seedream-5.0-flash-image` | Seedream-5.0-flash | 图片 | 否 | 否 |
| `Wan2.7-Image` | Wan2.7-Image | 图片 | 否 | 否 |

## 文件对照

| 文件 | 作用 |
|---|---|
| `index.mjs` | 插件入口：config、auth（登录/额度/冷却检查）、loader（/models、/images/generations、聊天 SSE）、provider.models |
| `src/account.mjs` | userId/模型目录缓存（哈希键、single-flight、last-good）、账号级模型读写闸门 |
| `src/api.mjs` | 上游 HTTP：首包超时、JSON/流式请求、`UpstreamError`（带响应头与脱敏） |
| `src/chat.mjs` | 单轮对话：SSE 解析、工具调用、超长/空流重试、思考内容 |
| `src/protocol.mjs` | SSE frame 解析与 `readSse`（多行 data、done/[DONE] 停读、空闲/首包超时） |
| `src/errors.mjs` | 错误映射：401 登录头、403 三分类、429 Retry-After、AbortError、中文提示 |
| `src/models.mjs` | 模型条目、目录 id、已验证可路由生图模型、model 回显规则 |
| `src/images.mjs` | 文生图请求与流解析，带回上游 `modelType` |
| `src/redact.mjs` | Bearer/Basic/JWT/Key/手机号脱敏 |
| `src/cooldown.mjs` | 按账号哈希的限流/风控/额度冷却表（封顶 30 分钟） |
| `src/upload.mjs` | 附件上传（三步），complete 失败明确报错且不写缓存 |
| `src/cdp-login.mjs` | CDP 登录窗口与候选令牌去重/退避 |
| `src/credential.mjs` `src/usage.mjs` `src/tools.mjs` `src/prompt.mjs` | 凭据解析、额度、工具与提示词 |
| `docs/protocol.md` `docs/parity.md` `NOTICE.md` `CHANGELOG.md` | 协议证据、11 维对齐、来源声明、变更日志 |

## 已知限制

- 工具调用为提示词模拟；无视频/语音模型。
- 生图请求体无模型字段，固定走账号默认生图模型；当前仅实测可路由 `Seedream-5.0-flash`（目录 id `Seedream-5.0-flash-image`）。请求 `Wan2.7-Image` 等未验证图片模型返回 501；响应 `model` 只写上游实际 `flowResult.modelType`，上游没报就不写。
- 流式 `model` 只在 `flowResult.modelType` 与请求等价（目录 id/code/显示名）时回显请求 id；真实换模型或未知值原样透传。
- 响应同时写 `reasoning_content` 与 `reasoning`；SSE 默认首包 60 秒、空闲 120 秒超时，收到 `finishReason:stop` 或 `[DONE]` 即停读取消；不再有 300 秒整请求上限。
- 忽略 `max_tokens`、`temperature`、`top_p`、`stop`、`response_format`。
- 账号级模型状态：同模型并发共享在途，切换模型先排空在途轮次；冷启动同模型只切一次。
- 账号级 429/风控/额度冷却会影响该账号后续请求；本地冷却最长 30 分钟，不原地等待超长 `Retry-After`。
- 细节见 `docs/protocol.md` 与 `docs/parity.md`。

## 验收命令

```powershell
node --test
node tools/check.mjs
node --check index.mjs
```

## 许可

MIT，见 `LICENSE` 与 `NOTICE.md`。
