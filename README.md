<div align="center">

<img src="assets/icon.svg" width="112" alt="移动云盘灵犀">

# 移动云盘 · 灵犀 for magpie

### 中国移动云盘「灵犀」接进 magpie：一条 Basic 令牌，流式对话、看图读文档、文生图和工具调用都走 HTTP。

[![version](https://img.shields.io/badge/version-0.1.25-111111)](CHANGELOG.md)
[![models](https://img.shields.io/badge/models-15-6ea8fe)](#模型目录)
[![channel](https://img.shields.io/badge/channel-HTTP-2f81f7)](#通道)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

<sub>私人仓库 · 仅限受邀成员使用 · 基于 <code>@baijiu666/magpie-mcloud</code> 0.1.25（上游 2026-12-17 起 404） · 维护 <a href="https://github.com/Zey0829">Zey0829</a></sub>

</div>

---

> 非官方插件，与 中国移动 / 移动云盘 / 灵犀 没有任何官方关联。
> 私人仓库，请勿外传或公开分发。

把 [magpie](https://usemagpie.ai) 接到中国移动云盘「灵犀」AI。provider id 为 `mcloud`，运行期纯 HTTP，无外部依赖。

## 通道

- 入口与网站：`https://yun.139.com`；接口来自公开客户端与抓包证据，见 `docs/protocol.md` 与 `docs/reverse/mcloud/`。
- 认证：一条 Basic 令牌即可用；令牌由使用者在 magpie 中登录提供。浏览器登录用 CDP 窗口，候选令牌去重与退避；凭据解析在 `src/credential.mjs`。
- 钩子：`config`、`auth`（登录 / 额度 / 冷却检查）、`loader`（`/models`、`/images/generations`、聊天 SSE）、`provider.models`。
- 聊天：流式 / 非流式单轮对话，支持视觉、PDF / Word、图片生成与提示词工具调用；附件上传分三步，complete 失败会明确报错且不写缓存。
- 模型目录：实际目录以账号 `agent/list` 为准，随包兜底表 15 条。账号级模型状态：同模型并发共享在途，切换模型先排空在途轮次；冷启动同模型只切一次。
- SSE：首包 60 秒、空闲 120 秒超时；收到 `finishReason:stop` 或 `[DONE]` 即停读取消；没有整条流的 300 秒硬墙钟。
- 错误映射：401 一律带 `X-Magpie-Sign-In: expired`；403 分三类；429 透传 `Retry-After` 并记账号冷却（本地冷却最长 30 分钟，不原地等待超长 `Retry-After`）；`AbortError` 与网络错误映射为中文提示；错误文案与 body 摘要经 `src/redact.mjs` 脱敏（Bearer / Basic / JWT / Key / 手机号）。
- 响应 `model` 回显：流式 `model` 只在 `flowResult.modelType` 与请求等价（目录 id / code / 显示名）时回显请求 id；真实换模型或未知值原样透传。响应同时写 `reasoning_content` 与 `reasoning`。
- 账号级 429 / 风控 / 额度冷却会影响该账号后续请求（按账号哈希建表，封顶 30 分钟）。

## 模型目录

兜底表（实际目录以账号 `agent/list` 返回为准；目录按 userId 哈希缓存、single-flight、带 last-good）：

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

- 生图请求体没有模型字段，固定走账号默认生图模型；当前仅实测可路由 `Seedream-5.0-flash`（目录 id `Seedream-5.0-flash-image`）。请求 `Wan2.7-Image` 等未验证图片模型返回 501；响应 `model` 只写上游实际 `flowResult.modelType`，上游没报就不写。

## 登录与续期

- 浏览器登录（`src/cdp-login.mjs`）或粘贴令牌。浏览器登录用 CDP 窗口，候选令牌去重与退避；登录态只保存在 magpie 自己的配置目录。
- 插件不写文件、不监听端口、不内置凭据；不向任何上游服务自动上报数据。
- 不做签到、奖励、邀请等自动化任务。

## 额度

- `src/usage.mjs` 读取额度；`auth` 钩子同时做额度与冷却检查。
- 账号级冷却表在 `src/cooldown.mjs`，按账号哈希记录限流 / 风控 / 额度冷却（封顶 30 分钟）。

## 安装与测试

```bash
magpie plugin add github:magpie-provider-Zey/magpie-mcloud
```

仓库是私有的，本机 git 需要具备对应 GitHub 授权，例如先执行 `gh auth login`。

```bash
node --test
node tools/check.mjs
node --check index.mjs
```

## 目录结构

```text
index.mjs               插件入口：config、auth（登录/额度/冷却）、loader（/models、/images/generations、聊天 SSE）、provider.models
src/account.mjs         userId/模型目录缓存（哈希键、single-flight、last-good）、账号级模型读写闸门
src/api.mjs             上游 HTTP：首包超时、JSON/流式请求、UpstreamError（带响应头与脱敏）
src/chat.mjs            单轮对话：SSE 解析、工具调用、超长/空流重试、思考内容
src/protocol.mjs        SSE frame 解析与 readSse（多行 data、done/[DONE] 停读、空闲/首包超时）
src/errors.mjs          错误映射：401 登录头、403 三分类、429 Retry-After、AbortError、中文提示
src/models.mjs          模型条目、目录 id、已验证可路由生图模型、model 回显规则
src/images.mjs          文生图请求与流解析，带回上游 modelType
src/redact.mjs          Bearer/Basic/JWT/Key/手机号脱敏
src/cooldown.mjs        按账号哈希的限流/风控/额度冷却表（封顶 30 分钟）
src/upload.mjs          附件上传（三步）
src/cdp-login.mjs       CDP 登录窗口与候选令牌去重/退避
src/credential.mjs / usage.mjs / tools.mjs / prompt.mjs  凭据解析、额度、工具与提示词
src/export-accounts.mjs 导出账号
tools/check.mjs         工程检查
docs/protocol.md        协议证据
docs/parity.md          11 维对齐
docs/reverse/mcloud/    脱敏抓包与端点记录
tests/                  离线测试
```

## 已知限制

- 工具调用为提示词模拟；无视频 / 语音模型。
- 生图请求体无模型字段，固定走账号默认生图模型；当前仅实测可路由 `Seedream-5.0-flash`，请求 `Wan2.7-Image` 等未验证图片模型返回 501。
- 流式 `model` 只在 `flowResult.modelType` 与请求等价时回显请求 id；真实换模型或未知值原样透传。
- 忽略 `max_tokens`、`temperature`、`top_p`、`stop`、`response_format`。
- 账号级模型状态：同模型并发共享在途，切换模型先排空在途轮次；冷启动同模型只切一次。
- 账号级 429 / 风控 / 额度冷却会影响该账号后续请求；本地冷却最长 30 分钟。
- 上游仓库已 404，本仓库是本机维护副本。

## 许可与来源

MIT，见 [LICENSE](LICENSE)。来源、性质与修改声明见 [NOTICE.md](NOTICE.md) 与 [PROVENANCE.md](PROVENANCE.md)，细节见 `docs/protocol.md`、`docs/parity.md` 与 [CHANGELOG.md](CHANGELOG.md)。
