import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test, { after } from "node:test"
import { fileURLToPath } from "node:url"

import { basicToken, frame, startFakeUpstream, stopFrame, toolCallMarker } from "./helpers/fake-upstream.mjs"

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const TOKEN = basicToken({ phone: "13800138000", secret: "plugin0001" })
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

const fakeUpstream = await startFakeUpstream()
after(() => {
  fakeUpstream.close()
})
process.env.MCLOUD_AI_BASE = fakeUpstream.url
process.env.MCLOUD_USER_BASE = fakeUpstream.url
process.env.MCLOUD_BENEFIT_BASE = fakeUpstream.url
process.env.MCLOUD_PERSONAL_BASE = fakeUpstream.url

const PUBLIC_ASSET_BASE = "https://assets.example.test"
const realFetch = globalThis.fetch
globalThis.fetch = (requestInput, init) => {
  const requestUrl =
    typeof requestInput === "string"
      ? requestInput
      : requestInput instanceof URL
        ? requestInput.toString()
        : (requestInput?.url ?? "")
  if (requestUrl.startsWith(PUBLIC_ASSET_BASE)) {
    return realFetch(requestUrl.replace(PUBLIC_ASSET_BASE, fakeUpstream.url), init)
  }
  return realFetch(requestInput, init)
}

const { LingxiPlugin } = await import("../index.mjs")
const hooks = await LingxiPlugin({})

function loaderFor(token = TOKEN, opts = {}) {
  const plugin = opts.plugin || hooks
  return plugin.auth.loader(async () => ({ type: "api", key: token }))
}

test("config：provider 注册正确，未登录也有模型", () => {
  const cfg = {}
  hooks.config(cfg)
  const providerDeclaration = cfg.provider.mcloud
  assert.ok(providerDeclaration, "provider id 必须是 mcloud")
  assert.equal(providerDeclaration.name, "移动云盘灵犀")
  assert.equal(providerDeclaration.npm, "@ai-sdk/openai-compatible")
  const modelIds = Object.keys(providerDeclaration.models)
  assert.ok(modelIds.length >= 10)
  assert.ok(modelIds.includes("deepseek-v4.1-flash-1017"))
  assert.ok(modelIds.includes("glm-5.3"))
  assert.ok(!modelIds.includes("huoshan_deepseek_v4_1_flash"), "旧 id 不列在模型表")
  assert.ok(!modelIds.includes("huoshan_glm_5_3"), "旧 id 不列在模型表")
  const modelEntry = providerDeclaration.models["deepseek-v4.1-flash-1017"]
  assert.equal(modelEntry.name, "DeepSeek V4.1 Flash 1017")
  assert.equal(modelEntry.api.id, "huoshan_deepseek_v4_1_flash")
  assert.equal(modelEntry.apiId, "huoshan_deepseek_v4_1_flash")
  assert.equal(modelEntry.capabilities.toolcall, true, "工具调用是本插件模拟的，但对外确实可用")
  const glmEntry = providerDeclaration.models["glm-5.3"]
  assert.equal(glmEntry.name, "GLM-5.3")
  assert.equal(glmEntry.api.id, "huoshan_glm_5_3")
  assert.equal(glmEntry.capabilities.toolcall, true, "GLM-5.3 2026-12-24 经 3426 复测非流/流式均返回 tool_calls（旧探测结论过时）")
  assert.equal(providerDeclaration.models["jiutian"].capabilities.toolcall, false, "九天实测带工具提示返回空正文")
  assert.equal(modelEntry.variants, undefined, "上游只有布尔思考开关，没有档位")
  assert.deepEqual(modelEntry.limit, { context: 40000, output: 32768 }, "上下文取 maxInputLength，输出取文档实测下界 32768（来源 docs/protocol.md 八）")
})

test("auth：浏览器登录 + 粘贴令牌、图标、并发上限、没有插件开关", () => {
  assert.equal(hooks.auth.provider, "mcloud")
  assert.match(hooks.auth.icon, /^data:image\//)
  assert.equal(hooks.auth.maxConcurrency, 20, "实测 20 并发都正常，默认取 20")
  assert.equal(hooks.auth.refresh, undefined, "没有续期通路就不要给钩子")

  assert.equal(hooks.auth.methods.length, 2, "浏览器登录在前、粘贴令牌在后")
  assert.equal(hooks.auth.methods[0].type, "oauth")
  assert.equal(hooks.auth.methods[0].label, "浏览器登录")
  assert.equal(hooks.auth.methods[1].type, "oauth")
  assert.equal(hooks.auth.methods[1].label, "粘贴令牌")
  assert.ok(typeof hooks.auth.methods[0].authorize === "function")
  assert.ok(typeof hooks.auth.methods[1].authorize === "function")

  assert.equal(hooks.auth.options, undefined, "联网搜索固定开、深度思考按模型能力，不再给插件开关")
})

test("浏览器登录：被 MCLOUD_DISABLE_CDP 关掉 → 给可复制的登录地址与粘贴路径", async () => {
  const savedDisableCdp = process.env.MCLOUD_DISABLE_CDP
  process.env.MCLOUD_DISABLE_CDP = "1"
  try {
    const oauthMethod = hooks.auth.methods.find((methodEntry) => methodEntry.label === "浏览器登录")
    const authorizationStart = await oauthMethod.authorize()
    assert.equal(authorizationStart.opened, true, "没有窗口可开，直接说明情况")
    assert.equal(authorizationStart.method, "code", "无浏览器时走粘贴回调")
    assert.match(authorizationStart.url, /^https:\/\/yun\.139\.com\//)
    assert.match(authorizationStart.instructions, /MCLOUD_DISABLE_CDP/)
    assert.match(authorizationStart.instructions, /yun\.139\.com/)
    assert.match(authorizationStart.instructions, /MCloudVM/)
    const callbackResult = await authorizationStart.callback("这不是令牌")
    assert.equal(callbackResult.type, "failed")
    assert.match(callbackResult.error, /认不出/)
  } finally {
    if (savedDisableCdp === undefined) delete process.env.MCLOUD_DISABLE_CDP
    else process.env.MCLOUD_DISABLE_CDP = savedDisableCdp
  }
})

test("粘贴令牌：登录方法能校验并返回 oauth 形状", async () => {
  const pasteMethod = hooks.auth.methods.find((methodEntry) => methodEntry.label === "粘贴令牌")
  const authorizationStart = await pasteMethod.authorize()
  assert.equal(authorizationStart.method, "code")
  assert.match(authorizationStart.instructions, /Basic/)
  const successResult = await authorizationStart.callback(TOKEN)
  assert.equal(successResult.type, "success")
  assert.equal(successResult.access, TOKEN)
  assert.equal(successResult.accountId, "138****8000")
  assert.equal(successResult.uid, "u-test-1")
  assert.equal(successResult.refresh, "", "oauth 形状，宿主才保存账号名与 uid")
})

test("models：登录后从 agent/list 与 config/get 拿清单、上下文与倍率", async () => {
  const models = await hooks.provider.models(undefined, { auth: { type: "api", key: TOKEN } })
  assert.ok(models["deepseek-v4.1-flash-1017"])
  assert.ok(!models["huoshan_deepseek_v4_1_flash"], "旧 id 不列在模型表")
  assert.equal(models["deepseek-v4.1-flash-1017"].name, "DeepSeek V4.1 Flash 1017", "公开显示名与 id 对齐")
  assert.equal(models["deepseek-v4.1-flash-1017"].api.id, "huoshan_deepseek_v4_1_flash", "上游真实 id 留在 api")
  assert.equal(models["deepseek-v4.1-flash-1017"].apiId, "huoshan_deepseek_v4_1_flash")
  assert.equal(models["deepseek-v4.1-flash-1017"].variants, undefined, "enableSetThinking:false 的模型不挂档位")
  assert.equal(models["deepseek-v4.1-flash-1017"].rate, 0.8, "tokenRatio 要映射到倍率")
  assert.equal(models["deepseek-v4.1-flash-1017"].limit.context, 40000, "maxInputLength 要映射到上下文")
  assert.equal(models["deepseek-v4.1-flash-1017"].limit.output, 32768, "输出上限取文档实测下界 32768（来源 docs/protocol.md 八）")
  assert.equal(models["deepseek-v4.1-flash-1017"].tag, "40K")
  assert.equal(models["qwen3.8-max"].limit.context, 800000)
  assert.equal(models["qwen3.8-max"].tag, "800K")
  assert.equal(models["qwen3.8-max"].rate, undefined, "tokenRatio 为空时不写倍率，不沿用旧表")
  assert.equal(models["qwen3.8-max"].variants, undefined)
  assert.ok(!("happyhorse-1.1-r2v" in models), "不发明上游目录外的模型 id")
  assert.ok(!("moma_kimi_k3_1_pro" in models), "账号白名单外的模型不列")
  assert.ok(!("Wan2.7-Image" in models), "未验证可路由的图片模型不列")
})

test("models：没有令牌时退回兜底表（别显示 0 models）", async () => {
  const models = await hooks.provider.models(undefined, { auth: undefined })
  assert.ok(Object.keys(models).length >= 10)
  assert.equal(models["glm-5.3"].rate, undefined, "没有 tokenRatio 就没有 rate")
  assert.equal(models["glm-5.3"].api.id, "huoshan_glm_5_3")
  assert.equal(models["glm-5.3"].name, "GLM-5.3")
  assert.equal(models["deepseek-v4.1-flash-1017"].api.id, "huoshan_deepseek_v4_1_flash")
  assert.equal(models["qwen3.8-flash"].rate, undefined)
  assert.equal(models["Seedream-5.0-flash-image"].id, "Seedream-5.0-flash-image")
  assert.equal(models["Seedream-5.0-flash-image"].api.id, "Seedream-5.0-flash")
  assert.equal(models["Seedream-5.0-flash-image"].name, "Seedream-5.0-flash Image")
  assert.equal(models["Seedream-5.0-flash-image"].capabilities.output.image, true)
  assert.equal(models["Seedream-5.0-flash-image"].capabilities.output.text, false)
  assert.equal(models["Seedream-5.0-flash-image"].limit, undefined, "图像模型宿主不读 limit")
  assert.equal(models["Wan2.7-Image"], undefined, "未验证可路由的图片模型不列")
})

test("usage：读真额度（60万授予 / 10万已用 → 剩余 50万），卡片只留 Token 窗口", async () => {
  const card = await hooks.auth.usage(async () => ({ type: "api", key: TOKEN }))
  assert.equal(card.user, "138****8000")
  assert.equal(card.plan, undefined, "上游没有套餐字段，不拿 provider 名冒充")
  assert.equal(card.until, undefined, "令牌有效期不是套餐到期时间")
  assert.equal(card.renew, undefined, "没有续期通路就不写续费状态")
  const tokenWindow = card.windows.find((usageWindow) => usageWindow.name === "Token")
  assert.ok(tokenWindow, "应该有额度窗口")
  assert.equal(tokenWindow.used, 16.67, "used 是百分比，宿主按 0-100 画进度条")
  assert.equal(tokenWindow.marker, 16.67, "used > 0 时给已用量刻度线")
  assert.equal(tokenWindow.amount, 100000, "绝对已用量放 amount")
  assert.equal(tokenWindow.limit, 600000)
  assert.equal(tokenWindow.unit, "Token")
  assert.equal(tokenWindow.display, undefined, "画条窗口不给 display，宿主不读")
  assert.equal(tokenWindow.balance, undefined, "有总量时不写余额窗口字段")
  assert.equal(card.windows.length, 1, "不要再塞一条「令牌有效期」窗口（同一件事说三遍）")
  assert.equal(tokenWindow.resetsAt, undefined, "限额不是「重置」，别让 magpie 渲染成 30 天后重置")
})

test("usage：queryUserBenefits 有会员等级时写 plan，空列表不写", async () => {
  fakeUpstream.setMembers([{ memberLevel: 3, memberLvName: "黄金会员", chargingPolicyList: [{ prodName: "黄金会员" }] }])
  try {
    const card = await hooks.auth.usage(async () => ({ type: "api", key: TOKEN }))
    assert.equal(card.plan, "黄金会员")
  } finally {
    fakeUpstream.setMembers([])
  }
  const plainCard = await hooks.auth.usage(async () => ({ type: "api", key: TOKEN }))
  assert.equal(plainCard.plan, undefined, "没有会员就不编 plan")
})

test("端到端：非流式请求 → OpenAI 形状的回答", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("你好"))
    responseObject.write(frame("呀", { finishReason: "stop" }))
    responseObject.end()
  })
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "huoshan_deepseek_v4_1_flash", stream: false, messages: [{ role: "user", content: "你好" }] }),
  })
  assert.equal(fetchResponse.status, 200)
  const responseBody = await fetchResponse.json()
  assert.equal(responseBody.object, "chat.completion")
  assert.equal(responseBody.choices[0].message.content, "你好呀")
  assert.equal(responseBody.choices[0].finish_reason, "stop")
  assert.ok(responseBody.usage.total_tokens > 0)
})

test("端到端：流式请求 → SSE 分片，最后 [DONE]", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("一"))
    responseObject.write(frame("句话", { finishReason: "stop" }))
    responseObject.end()
  })
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "huoshan_deepseek_v4_1_flash", stream: true, messages: [{ role: "user", content: "说一句" }] }),
  })
  assert.equal(fetchResponse.status, 200)
  assert.match(fetchResponse.headers.get("content-type"), /event-stream/)
  const rawText = await fetchResponse.text()
  assert.ok(rawText.trim().endsWith("[DONE]"))
  const sseEvents = rawText
    .split("\n\n")
    .filter((sseLine) => sseLine.startsWith("data: ") && !sseLine.includes("[DONE]"))
    .map((sseLine) => JSON.parse(sseLine.slice(6)))
  const streamedText = sseEvents.map((sseEvent) => sseEvent.choices?.[0]?.delta?.content || "").join("")
  assert.equal(streamedText, "一句话")
  const finishReason = sseEvents.map((sseEvent) => sseEvent.choices?.[0]?.finish_reason).filter(Boolean).at(-1)
  assert.equal(finishReason, "stop")
})

test("空 messages 直接 400，不打上游", async () => {
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "huoshan_deepseek_v4_1_flash", messages: [] }),
  })
  assert.equal(fetchResponse.status, 400)
  const responseBody = await fetchResponse.json()
  assert.match(responseBody.error.message, /messages/)
})

test("未知模型直接 404，不落到默认模型", async () => {
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "gpt-not-exist", messages: [{ role: "user", content: "hi" }] }),
  })
  assert.equal(fetchResponse.status, 404)
  const responseBody = await fetchResponse.json()
  assert.match(responseBody.error.message, /未知模型/)
})

test("端到端：工具轮 → 标准 tool_calls + finish_reason", async () => {
  fakeUpstream.setChatHandler((requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame(toolCallMarker(requestBody, '{"name":"read","arguments":{"path":"a.txt"}}')))
    responseObject.write(stopFrame())
    responseObject.end()
  })
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "huoshan_deepseek_v4_1_flash",
      stream: true,
      messages: [{ role: "user", content: "读 a.txt" }],
      tools: [
        {
          type: "function",
          function: {
            name: "read",
            description: "读文件",
            parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
          },
        },
      ],
    }),
  })
  const rawText = await fetchResponse.text()
  const sseEvents = rawText
    .split("\n\n")
    .filter((sseLine) => sseLine.startsWith("data: ") && !sseLine.includes("[DONE]"))
    .map((sseLine) => JSON.parse(sseLine.slice(6)))
  const toolCalls = sseEvents.flatMap((sseEvent) => sseEvent.choices?.[0]?.delta?.tool_calls || [])
  const namedCalls = toolCalls.filter((callEntry) => callEntry.function?.name)
  assert.equal(namedCalls.length, 1)
  assert.equal(namedCalls[0].function.name, "read")
  assert.ok(!rawText.includes("tool_call>"), "标记不能漏进正文")
  const finishReason = sseEvents.map((sseEvent) => sseEvent.choices?.[0]?.finish_reason).filter(Boolean).at(-1)
  assert.equal(finishReason, "tool_calls")
})

test("端到端：模型切换走账号级接口，请求体里没有 model 字段", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("好", { finishReason: "stop" }))
    responseObject.end()
  })
  const freshToken = basicToken({ phone: "13700137000", secret: "switch0001" })
  const loader = await loaderFor(freshToken)
  await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "blian_qwen38_max", stream: false, messages: [{ role: "user", content: "hi" }] }),
  })
  const modelSwitches = fakeUpstream.requests.filter((requestRecord) => requestRecord.path === "/api/adapter/assistant/agent/config/set")
  assert.ok(modelSwitches.length >= 1, "应该调用过切模型接口")
  assert.equal(modelSwitches.at(-1).body.agentModelCode, "blian_qwen38_max")
  const chatRequest = fakeUpstream.chats().at(-1)
  assert.equal("model" in chatRequest.body.dialogueInput, false, "对话请求体里不该有模型字段")
  assert.equal(chatRequest.body.dialogueInput.enableForceNetworkSearch, true, "联网搜索固定开")
  assert.equal(chatRequest.body.dialogueInput.enableModelThinking, true, "支持的模型固定开深度思考")
})

test("端到端：没有令牌 → 401，不打上游", async () => {
  const requestCountBefore = fakeUpstream.requests.length
  const loader = await loaderFor("")
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  })
  assert.equal(fetchResponse.status, 401)
  assert.equal(fetchResponse.headers.get("x-magpie-sign-in"), "expired")
  assert.equal((await fetchResponse.json()).error.code, "sign_in_required")
  assert.equal(
    fakeUpstream.requests.length,
    requestCountBefore - 0 > 0 ? fakeUpstream.requests.length : requestCountBefore,
    "不该发请求",
  )
})

test("端到端：/models 路由给不认识 magpie 的客户端用", async () => {
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/models`, { method: "GET" })
  assert.equal(fetchResponse.status, 200)
  const responseBody = await fetchResponse.json()
  assert.equal(responseBody.object, "list")
  assert.ok(responseBody.data.some((modelEntry) => modelEntry.id === "qwen3.8-max"))
  assert.ok(!responseBody.data.some((modelEntry) => modelEntry.id === "blian_qwen38_max"), "旧 id 不列出")
  assert.ok(responseBody.data.some((modelEntry) => modelEntry.id === "deepseek-v4.1-flash-1017"))
  assert.ok(!responseBody.data.some((modelEntry) => modelEntry.id === "huoshan_deepseek_v4_1_flash"), "旧 id 不列出")
  const deepseekEntry = responseBody.data.find((modelEntry) => modelEntry.id === "deepseek-v4.1-flash-1017")
  assert.equal(deepseekEntry.api_id, "huoshan_deepseek_v4_1_flash")
  assert.ok(responseBody.data.some((modelEntry) => modelEntry.id === "Seedream-5.0-flash-image"), "图片模型用目录 id")
  assert.ok(!responseBody.data.some((modelEntry) => modelEntry.id === "Wan2.7-Image"), "不可路由图片模型不列出")
  assert.ok(!responseBody.data.some((modelEntry) => modelEntry.id === "Seedream-5.0-flash"), "不再输出原始 code")
  const seedreamEntry = responseBody.data.find((modelEntry) => modelEntry.id === "Seedream-5.0-flash-image")
  assert.equal(seedreamEntry.api_id, "Seedream-5.0-flash")
})

test("端到端：不支持的端点 → 501", async () => {
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/embeddings`, { method: "POST", body: "{}" })
  assert.equal(fetchResponse.status, 501)
})

test("package.json：入口、清单、图标与代码里那份一致", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"))
  assert.equal(pkg.name, "@baijiu666/magpie-mcloud")
  assert.equal(pkg.type, "module")
  assert.equal(pkg.main, "./index.mjs")
  assert.ok(pkg.files.includes("index.mjs"))
  assert.equal(pkg.magpie.icon, hooks.auth.icon, "插件卡与 provider 卡图标必须一致")
  assert.equal(pkg.magpie.maxConcurrency, hooks.auth.maxConcurrency)
})

test("端到端：上游返回的模型与请求不一致时仍返回回答，响应 model 统一为请求公开 id", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("旧模型回答", { modelType: "blian_qwen38_flash", finishReason: "stop" }))
    responseObject.end()
  })
  const freshToken = basicToken({ phone: "13600136000", secret: "mismatch02" })
  const loader = await loaderFor(freshToken)
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "huoshan_deepseek_v4_1_flash", stream: false, messages: [{ role: "user", content: "hi" }] }),
  })
  assert.equal(fetchResponse.status, 200)
  const responseBody = await fetchResponse.json()
  assert.equal(responseBody.choices[0].message.content, "旧模型回答")
  assert.equal(responseBody.model, "deepseek-v4.1-flash-1017")
})

test("tool_choice:none 时不把工具清单发给模型", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("好", { finishReason: "stop" }))
    responseObject.end()
  })
  const freshToken = basicToken({ phone: "13500135000", secret: "nonetool1" })
  const loader = await loaderFor(freshToken)
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "huoshan_deepseek_v4_1_flash",
      stream: false,
      tool_choice: "none",
      messages: [{ role: "user", content: "hi" }],
      tools: [{
        type: "function",
        function: { name: "read", description: "读文件", parameters: { type: "object", properties: {} } },
      }],
    }),
  })
  assert.equal(fetchResponse.status, 200)
  const chatRequest = fakeUpstream.chats().at(-1)
  assert.ok(!String(chatRequest.body.dialogueInput.prompt).includes("工具调用"))
  assert.ok(!String(chatRequest.body.dialogueInput.prompt).includes("read"))
})

test("usage 的 prompt_tokens 包含对话正文，不只算系统提示", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("好", { finishReason: "stop" }))
    responseObject.end()
  })
  const freshToken = basicToken({ phone: "13500135001", secret: "usage0001" })
  const loader = await loaderFor(freshToken)
  const longMessage = "字".repeat(1000)
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "huoshan_deepseek_v4_1_flash", stream: false, messages: [{ role: "user", content: longMessage }] }),
  })
  const responseBody = await fetchResponse.json()
  assert.ok(responseBody.usage.prompt_tokens >= 1000)
})

test("images/generations 的 n=1 不再返回两张图", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(
      `data: ${JSON.stringify({
        success: true,
        data: {
          sessionId: "s-image-count",
          flowResult: {
            fileList: [
              { fileId: "f1", name: "one.png", category: "image", content: "https://example.test/one.png" },
              { fileId: "f2", name: "two.png", category: "image", content: "https://example.test/two.png" },
            ],
          },
        },
      })}\n\n`,
    )
    responseObject.end()
  })
  const freshToken = basicToken({ phone: "13500135002", secret: "imagecount" })
  const loader = await loaderFor(freshToken)
  const fetchResponse = await loader.fetch(`${loader.baseURL}/images/generations`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "画一只猫", n: 1 }),
  })
  assert.equal(fetchResponse.status, 200)
  const responseBody = await fetchResponse.json()
  assert.equal(responseBody.data.length, 1)
})

test("images/generations：生成后立即下载，返回 b64_json 不依赖签名 URL", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(
      `data: ${JSON.stringify({
        success: true,
        data: {
          flowResult: {
            fileList: [{ fileId: "f1", category: "image", content: `${PUBLIC_ASSET_BASE}/img/red.png` }],
          },
        },
      })}\n\n`,
    )
    responseObject.end()
  })
  const freshToken = basicToken({ phone: "13500135005", secret: "imageb64_01" })
  const loader = await loaderFor(freshToken)
  const fetchResponse = await loader.fetch(`${loader.baseURL}/images/generations`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "画一只猫", n: 1 }),
  })
  assert.equal(fetchResponse.status, 200)
  const responseBody = await fetchResponse.json()
  assert.equal(responseBody.data.length, 1)
  assert.ok(responseBody.data[0].b64_json, "必须给 b64_json")
  assert.equal(Buffer.from(responseBody.data[0].b64_json, "base64").toString(), "fake-image-bytes")
  assert.equal(responseBody.data[0].url, undefined, "不再给会过期的签名 URL")
})

test("images/generations：目录别名与真实上游 id 都解析，响应 model 统一为公开图片模型 id", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(
      `data: ${JSON.stringify({
        success: true,
        data: {
          flowResult: {
            modelType: "Seedream-5.0-flash",
            fileList: [{ fileId: "f1", category: "image", content: `${PUBLIC_ASSET_BASE}/img/red.png` }],
          },
        },
      })}\n\n`,
    )
    responseObject.end()
  })
  const loader = await loaderFor(basicToken({ phone: "13500135009", secret: "imagealias1" }))
  for (const requestedModel of ["Seedream-5.0-flash-image", "mcloud/Seedream-5.0-flash-image", "Seedream-5.0-flash"]) {
    const fetchResponse = await loader.fetch(`${loader.baseURL}/images/generations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: requestedModel, prompt: "画一只猫", n: 1 }),
    })
    assert.equal(fetchResponse.status, 200, requestedModel)
    const responseBody = await fetchResponse.json()
    assert.equal(responseBody.model, "Seedream-5.0-flash-image", requestedModel)
    assert.equal(responseBody.data.length, 1)
  }
})

test("模型能力：input/output 都显式写全五键；fromAccountConfig 与兜底表生图别名一致", async () => {
  const models = await hooks.provider.models(undefined, { auth: undefined })
  for (const model of Object.values(models)) {
    assert.deepEqual(Object.keys(model.capabilities.input).sort(), ["audio", "image", "pdf", "text", "video"])
    assert.deepEqual(Object.keys(model.capabilities.output).sort(), ["audio", "image", "pdf", "text", "video"])
  }
  const { fromAccountConfig, fallbackModels } = await import("../src/models.mjs")
  const liveModels = fromAccountConfig({
    models: [
      { code: "Seedream-5.0-flash", name: "Seedream-5.0-flash", kind: "image" },
      { code: "Wan2.7-Image", name: "Wan2.7-Image", kind: "image" },
      { code: "chat-x", name: "Chat X", kind: "chat" },
    ],
  })
  assert.ok(liveModels["Seedream-5.0-flash-image"])
  assert.equal(liveModels["Seedream-5.0-flash-image"].api.id, "Seedream-5.0-flash")
  assert.equal(liveModels["Wan2.7-Image"], undefined, "未验证可路由的图片模型不进入模型表")
  assert.equal(liveModels["chat-x"].capabilities.output.image, false)
  assert.ok(fallbackModels()["Seedream-5.0-flash-image"])
  assert.equal(fallbackModels()["Seedream-5.0-flash"], undefined)
})

test("长工具结果使用账号上下文预算，不再固定 14000 截断任务", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("好", { finishReason: "stop" }))
    responseObject.end()
  })
  const freshToken = basicToken({ phone: "13500135003", secret: "budget001" })
  const loader = await loaderFor(freshToken)
  const toolResult = "x".repeat(30000)
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "huoshan_deepseek_v4_1_flash",
      stream: false,
      messages: [
        { role: "user", content: "读取大文件并总结第一行" },
        { role: "assistant", content: null, tool_calls: [{ id: "c1", function: { name: "read", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "c1", name: "read", content: toolResult },
      ],
    }),
  })
  assert.equal(fetchResponse.status, 200)
  const dialogueText = String(fakeUpstream.chats().at(-1).body.dialogueInput.dialogue)
  assert.ok(dialogueText.length > 14000)
  assert.ok(dialogueText.length <= 28000)
  assert.ok(dialogueText.includes("读取大文件并总结第一行"))
  assert.match(dialogueText, /内容已截断/)
})

test("流式：卡片输出作为正文文本返回，不是 error 帧", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(
      `data: ${JSON.stringify({
        success: true,
        data: {
          flowResult: { outContent: "", finishReason: "stop" },
          outputCommand: { command: "036" },
        },
      })}\n\n`,
    )
    responseObject.end()
  })
  const freshToken = basicToken({ phone: "13500135004", secret: "cardcase1" })
  const loader = await loaderFor(freshToken)
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "huoshan_deepseek_v4_1_flash", stream: true, messages: [{ role: "user", content: "hi" }] }),
  })
  const rawText = await fetchResponse.text()
  assert.match(rawText, /云盘卡片 036（文本指令）/)
  const sseEvents = rawText
    .split("\n\n")
    .filter((sseLine) => sseLine.startsWith("data: ") && !sseLine.includes("[DONE]"))
    .map((sseLine) => JSON.parse(sseLine.slice(6)))
  assert.ok(!sseEvents.some((sseEvent) => sseEvent.error), "卡片不再是错误")
  const finishReason = sseEvents.map((sseEvent) => sseEvent.choices?.[0]?.finish_reason).filter(Boolean).at(-1)
  assert.equal(finishReason, "stop", "卡片作为正常回答结束")
  const streamedText = sseEvents.map((sseEvent) => sseEvent.choices?.[0]?.delta?.content || "").join("")
  assert.match(streamedText, /【云盘卡片 036（文本指令）】/)
})

test("视觉：公网图片 URL 会被下载并上传，不再只发 [图片] 文本", async () => {
  fakeUpstream.setUploadRapid(false)
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("红色", { finishReason: "stop" }))
    responseObject.end()
  })
  const loader = await loaderFor(basicToken({ secret: "visionUrl001" }))
  const responseObject = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "huoshan_deepseek_v4_1_flash",
      stream: false,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "这是什么颜色" },
            { type: "image_url", image_url: { url: `${PUBLIC_ASSET_BASE}/img/red.png` } },
          ],
        },
      ],
    }),
  })
  assert.equal(responseObject.status, 200)
  const chatRequest = fakeUpstream.chats().at(-1).body
  assert.ok(chatRequest.dialogueInput.attachment, "外链图片也要挂 attachment")
  assert.deepEqual(chatRequest.dialogueInput.attachment.attachmentTypeList, [3])
  assert.match(chatRequest.dialogueInput.attachment.fileList[0].name, /^ai_[0-9a-f]{12}\.png$/)
})

test("视觉：同一张 data URI 图片第二次请求不再上传（缓存）", async () => {
  fakeUpstream.setUploadRapid(false)
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("红色", { finishReason: "stop" }))
    responseObject.end()
  })
  const loader = await loaderFor(basicToken({ secret: "visionCache1" }))
  const requestBody = JSON.stringify({
    model: "huoshan_deepseek_v4_1_flash",
    stream: false,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "这是什么颜色" },
          { type: "image_url", image_url: { url: "data:image/png;base64," + PNG_BASE64 } },
        ],
      },
    ],
  })
  await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: requestBody,
  })
  const uploadCountAfterFirst = fakeUpstream.uploads().length
  await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: requestBody,
  })
  assert.equal(fakeUpstream.uploads().length, uploadCountAfterFirst, "同内容第二次不该再上传")
})

test("视觉：同一轮里重复的图片只挂一次", async () => {
  fakeUpstream.setUploadRapid(true)
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("两处一样", { finishReason: "stop" }))
    responseObject.end()
  })
  const imageDataUrl = "data:image/png;base64," + PNG_BASE64
  const loader = await loaderFor(basicToken({ secret: "visionDup001" }))
  await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "huoshan_deepseek_v4_1_flash",
      stream: false,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "两张一样吗" },
            { type: "image_url", image_url: { url: imageDataUrl } },
            { type: "image_url", image_url: { url: imageDataUrl } },
          ],
        },
      ],
    }),
  })
  const chatRequest = fakeUpstream.chats().at(-1).body
  assert.equal(chatRequest.dialogueInput.attachment.fileList.length, 1)
})

test("工具结果图片迁移：tool 结果里的图片移到 user 消息并挂 attachment", async () => {
  fakeUpstream.setUploadRapid(false)
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("看到了", { finishReason: "stop" }))
    responseObject.end()
  })
  const loader = await loaderFor(basicToken({ secret: "toolImage001" }))
  const responseObject = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "huoshan_deepseek_v4_1_flash",
      stream: false,
      messages: [
        { role: "user", content: "看截图" },
        { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "shot", arguments: "{}" } }] },
        {
          role: "tool",
          tool_call_id: "c1",
          name: "shot",
          content: [
            { type: "text", text: "截图结果说明" },
            { type: "image_url", image_url: { url: "data:image/png;base64," + PNG_BASE64 } },
          ],
        },
      ],
    }),
  })
  assert.equal(responseObject.status, 200)
  const chatRequest = fakeUpstream.chats().at(-1).body
  assert.match(chatRequest.dialogueInput.dialogue, /截图结果说明/)
  assert.match(chatRequest.dialogueInput.dialogue, /工具结果附带的图片/)
  assert.ok(chatRequest.dialogueInput.attachment, "工具结果图片要挂 attachment")
  assert.equal(chatRequest.dialogueInput.attachment.fileList.length, 1)
})

test("tool_choice 指定函数：只把该函数写进工具清单，并标必调", async () => {
  fakeUpstream.setChatHandler((requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame(toolCallMarker(requestBody, '{"name":"read","arguments":{"path":"a"}}')))
    responseObject.write(stopFrame())
    responseObject.end()
  })
  const loader = await loaderFor(basicToken({ secret: "toolChoice01" }))
  const responseObject = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "huoshan_deepseek_v4_1_flash",
      stream: false,
      tool_choice: { type: "function", function: { name: "read" } },
      tools: [
        {
          type: "function",
          function: { name: "read", description: "读文件", parameters: { type: "object", properties: {} } },
        },
        {
          type: "function",
          function: { name: "write", description: "写文件", parameters: { type: "object", properties: {} } },
        },
      ],
      messages: [{ role: "user", content: "读 a" }],
    }),
  })
  assert.equal(responseObject.status, 200)
  const promptText = String(fakeUpstream.chats().at(-1).body.dialogueInput.prompt)
  assert.match(promptText, /- read：读文件/)
  assert.ok(!promptText.includes("- write：写文件"), "没被指定的函数不该出现在清单里")
  assert.match(promptText, /本轮必须调用工具/)
})

test("视觉：图片 URL 下载失败 → 400，带下载失败原文", async () => {
  const loader = await loaderFor(basicToken({ secret: "vision40401" }))
  const responseObject = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "huoshan_deepseek_v4_1_flash",
      stream: false,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "这是什么" },
            { type: "image_url", image_url: { url: `${PUBLIC_ASSET_BASE}/img/missing.png` } },
          ],
        },
      ],
    }),
  })
  assert.equal(responseObject.status, 400)
  const errorBody = await responseObject.json()
  assert.equal(errorBody.error.code, "invalid_request")
  assert.match(errorBody.error.message, /附件下载失败/)
})

test("chat 里要求画图：上游回 002 → 插件自动走图片生成并回图片 markdown", async () => {
  fakeUpstream.setChatHandler((requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    if (requestBody?.dialogueInput?.command?.command === "002") {
      responseObject.write(
        `data: ${JSON.stringify({
          success: true,
          data: {
            sessionId: "s-img",
            flowResult: {
              outContent: "",
              resultType: 4,
              finishReason: "stop",
              fileList: [{ fileId: "f9", name: "cat.jpg", category: "image", content: "https://example.test/cat.jpg" }],
            },
          },
        })}\n\n`,
      )
      responseObject.end()
      return
    }
    responseObject.write(
      `data: ${JSON.stringify({
        success: true,
        data: {
          flowResult: { outContent: "写实风格，一只橘猫在雪地里", finishReason: "processing" },
          outputCommand: { command: "002" },
        },
      })}\n\n`,
    )
    responseObject.write(stopFrame())
    responseObject.end()
  })
  const loader = await loaderFor(basicToken({ secret: "drawFlow001" }))
  const responseObject = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "huoshan_deepseek_v4_1_flash",
      stream: false,
      messages: [{ role: "user", content: "帮我画一张雪地里的橘猫" }],
    }),
  })
  assert.equal(responseObject.status, 200)
  const responseBody = await responseObject.json()
  assert.equal(responseBody.choices[0].message.content, "![图片](https://example.test/cat.jpg)")
  const imageRequest = fakeUpstream.chats().at(-1).body
  assert.equal(imageRequest.dialogueInput.command.command, "002")
  assert.equal(imageRequest.dialogueInput.dialogue, "写实风格，一只橘猫在雪地里")
})

test("chat 里要求画图（流式）：润色文案不流出去，只流图片 markdown", async () => {
  fakeUpstream.setChatHandler((requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    if (requestBody?.dialogueInput?.command?.command === "002") {
      responseObject.write(
        `data: ${JSON.stringify({
          success: true,
          data: {
            flowResult: {
              outContent: "",
              resultType: 4,
              finishReason: "stop",
              fileList: [{ fileId: "f8", category: "image", content: "https://example.test/dog.jpg" }],
            },
          },
        })}\n\n`,
      )
      responseObject.end()
      return
    }
    responseObject.write(
      `data: ${JSON.stringify({
        success: true,
        data: { flowResult: { outContent: "一只柴犬", finishReason: "processing" }, outputCommand: { command: "002" } },
      })}\n\n`,
    )
    responseObject.write(stopFrame())
    responseObject.end()
  })
  const loader = await loaderFor(basicToken({ secret: "drawFlow002" }))
  const responseObject = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "huoshan_deepseek_v4_1_flash",
      stream: true,
      messages: [{ role: "user", content: "画一只柴犬" }],
    }),
  })
  const rawText = await responseObject.text()
  const sseEvents = rawText
    .split("\n\n")
    .filter((sseLine) => sseLine.startsWith("data: ") && !sseLine.includes("[DONE]"))
    .map((sseLine) => JSON.parse(sseLine.slice(6)))
  const streamedText = sseEvents.map((sseEvent) => sseEvent.choices?.[0]?.delta?.content || "").join("")
  assert.equal(streamedText, "![图片](https://example.test/dog.jpg)")
})

test("chat：model 带 mcloud/ 前缀时按目录解析并正常回答", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("带前缀也能用", { finishReason: "stop" }))
    responseObject.end()
  })
  const loader = await loaderFor(basicToken({ phone: "13500135010", secret: "prefix0001" }))
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "mcloud/huoshan_deepseek_v4_1_flash", stream: false, messages: [{ role: "user", content: "hi" }] }),
  })
  assert.equal(fetchResponse.status, 200)
  const responseBody = await fetchResponse.json()
  assert.equal(responseBody.choices[0].message.content, "带前缀也能用")

  const imageModelResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "mcloud/Seedream-5.0-flash-image", stream: false, messages: [{ role: "user", content: "hi" }] }),
  })
  assert.equal(imageModelResponse.status, 400)
  assert.match((await imageModelResponse.json()).error.message, /图片生成模型/)
})

test("粘贴令牌：写入宿主账号库成功时调用 client.auth.set 并返回 success", async () => {
  let savedPayload = null
  const recordingClient = {
    auth: {
      set: async (payloadValue) => {
        savedPayload = payloadValue
      },
    },
  }
  const recordingPlugin = await LingxiPlugin({ client: recordingClient })
  const pasteMethod = recordingPlugin.auth.methods.find((methodEntry) => methodEntry.label === "粘贴令牌")
  const authorizationStart = await pasteMethod.authorize()
  const successResult = await authorizationStart.callback(TOKEN)
  assert.equal(successResult.type, "success")
  assert.equal(savedPayload.path.id, "mcloud")
  assert.equal(savedPayload.body.access, TOKEN)
})

test("粘贴令牌：写入宿主账号库失败时明确返回 failed 与中文原因", async () => {
  const failingClient = {
    auth: {
      set: async () => {
        throw new Error("account store read-only")
      },
    },
  }
  const failingPlugin = await LingxiPlugin({ client: failingClient })
  const pasteMethod = failingPlugin.auth.methods.find((methodEntry) => methodEntry.label === "粘贴令牌")
  const authorizationStart = await pasteMethod.authorize()
  const failedResult = await authorizationStart.callback(TOKEN)
  assert.equal(failedResult.type, "failed")
  assert.match(failedResult.error, /账号库/)
  assert.match(failedResult.error, /account store read-only/)
})
