import assert from "node:assert/strict"
import test, { after } from "node:test"

import { basicToken, frame, startFakeUpstream, stopFrame, toolCallMarker } from "./helpers/fake-upstream.mjs"

const fakeUpstream = await startFakeUpstream()
after(() => {
  fakeUpstream.close()
})
process.env.MCLOUD_AI_BASE = fakeUpstream.url
process.env.MCLOUD_USER_BASE = fakeUpstream.url
process.env.MCLOUD_BENEFIT_BASE = fakeUpstream.url
process.env.MCLOUD_PERSONAL_BASE = fakeUpstream.url

const { LingxiPlugin } = await import("../index.mjs")
const { accountCacheMaps } = await import("../src/account.mjs")
const {
  MODEL_TAG_MAX_LENGTH,
  PUBLIC_MODEL_IDENTITIES,
  contextTagOf,
  echoedModelOf,
  fallbackModels,
  fromAccountConfig,
  modelEntry,
} = await import("../src/models.mjs")
const pluginHooks = await LingxiPlugin({})

function loaderFor(token) {
  return pluginHooks.auth.loader(async () => ({ type: "api", key: token }))
}

function chatInit(bodyObject) {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(bodyObject),
  }
}

function parseSseEvents(rawText) {
  return rawText
    .split("\n\n")
    .filter((sseLine) => sseLine.startsWith("data: ") && !sseLine.includes("[DONE]"))
    .map((sseLine) => JSON.parse(sseLine.slice(6)))
}

test("上下文与 tag：不满 1M 保留真实 context 并写 K 值，满 1M 统一写 1_000_000 且不加 K tag", () => {
  const catalog = fallbackModels()
  assert.equal(catalog["qwen3.8-max"].limit.context, 800000)
  assert.equal(catalog["qwen3.8-max"].tag, "800K")
  assert.equal(catalog["deepseek-v4.1-flash-1017"].limit.context, 40000)
  assert.equal(catalog["deepseek-v4.1-flash-1017"].tag, "40K")
  assert.equal(catalog["jiutian"].limit.context, 9000)
  assert.equal(catalog["jiutian"].tag, "9K")
  assert.ok(!catalog["jiutian"].limit.output || catalog["jiutian"].limit.output <= catalog["jiutian"].limit.context)
  for (const [modelId, modelRecord] of Object.entries(catalog)) {
    if (modelRecord.capabilities.output.text) {
      assert.ok(modelRecord.limit.context > 0, modelId)
      assert.ok(modelRecord.tag && modelRecord.tag.length <= MODEL_TAG_MAX_LENGTH, `${modelId} 需要上下文 tag`)
      assert.ok(!/可用|免费|权限|限时/.test(modelRecord.tag), `${modelId} 不能贴可用性标签`)
    } else {
      assert.equal(modelRecord.limit, undefined, `${modelId} 图片模型无 limit`)
    }
  }

  const liveCatalog = fromAccountConfig({
    models: [
      { code: "huoshan_deepseek_v4_1_flash", name: "raw", kind: "chat", context: 40000 },
      { code: "blian_qwen38_max", name: "raw", kind: "chat", context: 800000, tag: "视觉" },
      { code: "chat-million", name: "Million", kind: "chat", context: 1_048_576 },
      { code: "chat-two-million", name: "Two Million", kind: "chat", context: 2_000_000 },
      { code: "chat-long-tag", name: "Long Tag", kind: "chat", context: 259000, tag: "超长原始标签超长原始标签" },
      { code: "Seedream-5.0-flash", name: "raw image", kind: "image", tag: "超长原始标签超长原始标签超长标签😀" },
    ],
  })
  assert.equal(liveCatalog["deepseek-v4.1-flash-1017"].tag, "40K")
  assert.equal(liveCatalog["qwen3.8-max"].limit.context, 800000)
  assert.equal(liveCatalog["qwen3.8-max"].tag, "800K · 视觉")
  assert.equal(liveCatalog["chat-million"].limit.context, 1_000_000)
  assert.equal(liveCatalog["chat-million"].tag, undefined)
  assert.equal(liveCatalog["chat-two-million"].limit.context, 1_000_000)
  assert.equal(liveCatalog["chat-two-million"].tag, undefined)
  assert.equal(liveCatalog["chat-long-tag"].limit.context, 259000)
  assert.equal(liveCatalog["chat-long-tag"].tag.length, MODEL_TAG_MAX_LENGTH)
  assert.ok(liveCatalog["chat-long-tag"].tag.startsWith("259K"))
  assert.equal(liveCatalog["Seedream-5.0-flash-image"].limit, undefined)
  assert.equal(liveCatalog["Seedream-5.0-flash-image"].tag.length, MODEL_TAG_MAX_LENGTH)
  assert.ok(liveCatalog["Seedream-5.0-flash-image"].tag.isWellFormed())
  assert.equal(contextTagOf(1_000_000, "视觉"), "视觉")
  assert.equal(contextTagOf(2_000_000, ""), undefined)
  assert.equal(contextTagOf(259000, ""), "259K")
  assert.equal(contextTagOf(1_000_000, "超长原始标签超长原始标签超长标签😀").length, MODEL_TAG_MAX_LENGTH)
  assert.ok(contextTagOf(1_000_000, "超长原始标签超长原始标签超长标签😀").isWellFormed())
  assert.equal(contextTagOf(1_000_000, "123456789012345😀").isWellFormed(), true)
  assert.ok(contextTagOf(1_000_000, "123456789012345😀").length <= MODEL_TAG_MAX_LENGTH)
  assert.equal(contextTagOf(259000, "123456789012345😀").isWellFormed(), true)
  assert.ok(contextTagOf(259000, "123456789012345😀").length <= MODEL_TAG_MAX_LENGTH)
  assert.equal(modelEntry({ id: "synthetic", name: "Synthetic", context: 1048576 }).limit.context, 1_000_000)
  assert.equal(modelEntry({ id: "synthetic", name: "Synthetic", context: 1048576 }).tag, undefined)
  const longMillionEntry = modelEntry({
    id: "synthetic-million-tag",
    name: "Synthetic Million Tag",
    context: 1048576,
    tag: "超长原始标签超长原始标签超长标签😀",
  })
  assert.equal(longMillionEntry.limit.context, 1_000_000)
  assert.equal(longMillionEntry.tag.length, MODEL_TAG_MAX_LENGTH)
  assert.ok(longMillionEntry.tag.isWellFormed())
  const longImageEntry = modelEntry({
    id: "Seedream-5.0-flash-image",
    name: "Seedream-5.0-flash Image",
    kind: "image",
    tag: "超长原始标签超长原始标签超长标签😀",
  })
  assert.equal(longImageEntry.limit, undefined)
  assert.equal(longImageEntry.tag.length, MODEL_TAG_MAX_LENGTH)
  assert.ok(longImageEntry.tag.isWellFormed())
  assert.equal(fallbackModels()["qwen3.8-max"].limit.output, 32768)
  assert.equal(fallbackModels()["jiutian"].limit.output, undefined)
})

test("公开模型：全部身份映射稳定显示名，显示名含 id 字母数字串", () => {
  const catalog = fallbackModels()
  const identities = Object.entries(PUBLIC_MODEL_IDENTITIES)
  assert.equal(Object.keys(catalog).length, identities.length)
  for (const [upstreamCode, identity] of identities) {
    const modelRecord = catalog[identity.id]
    assert.ok(modelRecord, identity.id)
    assert.equal(modelRecord.name, identity.name)
    assert.equal(modelRecord.api.id, upstreamCode)
    const idAlnum = identity.id.replace(/[^A-Za-z0-9]/g, "").toLowerCase()
    const nameAlnum = identity.name.replace(/[^A-Za-z0-9]/g, "").toLowerCase()
    assert.ok(idAlnum && nameAlnum.includes(idAlnum), `${identity.name} 不含 ${identity.id}`)
  }
  const liveCatalog = fromAccountConfig({
    models: [
      { code: "blian_qwen38_max", name: "qwen3.8-Max", kind: "chat", context: 800000 },
      { code: "vlm_huoshan_2_0_lite_thinking_vision", name: "豆包-2.0-Lite", kind: "chat", context: 40000 },
      { code: "jiutian", name: "九天大模型", kind: "chat", context: 9000 },
    ],
  })
  assert.equal(liveCatalog["qwen3.8-max"].name, "Qwen3.8-Max")
  assert.equal(liveCatalog["doubao-2.0-lite"].name, "豆包 Doubao-2.0-Lite")
  assert.equal(liveCatalog["jiutian"].name, "Jiutian 九天大模型")
})

test("免费与倍率：paid:false 标 free，tokenRatio 正数写 rate，缺失不猜", () => {
  const liveCatalog = fromAccountConfig({
    models: [
      { code: "blian_qwen38_max", name: "Qwen", kind: "chat", context: 800000, paid: false },
      { code: "huoshan_deepseek_v4_1_flash", name: "DeepSeek", kind: "chat", context: 40000, paid: false, rate: "0.8x" },
      { code: "huoshan_glm_5_3", name: "GLM", kind: "chat", context: 40000, paid: true },
    ],
  })
  assert.equal(liveCatalog["qwen3.8-max"].free, true)
  assert.equal(liveCatalog["qwen3.8-max"].rate, undefined)
  assert.equal(liveCatalog["deepseek-v4.1-flash-1017"].rate, 0.8)
  assert.equal(liveCatalog["glm-5.3"].free, undefined)
  assert.equal(fallbackModels()["qwen3.8-max"].free, undefined)
})

test("回显：按显示名、旧别名、raw api.id 与 mcloud 前缀请求，流式全部帧与非流式统一公开 id", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("答", { reasoningContent: "思", modelType: "blian_qwen38_max", finishReason: "stop" }))
    responseObject.end()
  })
  const loader = await loaderFor(basicToken({ phone: "13600136001", secret: "echoforms001" }))
  const echoCases = [
    ["Qwen3.8-Max", "qwen3.8-max"],
    ["qwen3.8-Max", "qwen3.8-max"],
    ["qwen3.8-max", "qwen3.8-max"],
    ["blian_qwen38_max", "qwen3.8-max"],
    ["mcloud/blian_qwen38_max", "qwen3.8-max"],
    ["mcloud/Qwen3.8-Max", "qwen3.8-max"],
  ]
  for (const [requestedModel, expectedModelId] of echoCases) {
    const jsonResponse = await loader.fetch(
      `${loader.baseURL}/chat/completions`,
      chatInit({ model: requestedModel, stream: false, messages: [{ role: "user", content: "hi" }] }),
    )
    assert.equal(jsonResponse.status, 200, requestedModel)
    assert.equal((await jsonResponse.json()).model, expectedModelId, requestedModel)

    const streamResponse = await loader.fetch(
      `${loader.baseURL}/chat/completions`,
      chatInit({ model: requestedModel, stream: true, messages: [{ role: "user", content: "hi" }] }),
    )
    const rawText = await streamResponse.text()
    const sseEvents = parseSseEvents(rawText)
    assert.ok(sseEvents.some((eventItem) => eventItem.choices?.[0]?.delta?.role === "assistant"))
    assert.ok(sseEvents.some((eventItem) => eventItem.choices?.[0]?.delta?.reasoning_content === "思"))
    assert.ok(sseEvents.some((eventItem) => eventItem.choices?.[0]?.delta?.content === "答"))
    for (const sseEvent of sseEvents) assert.equal(sseEvent.model, expectedModelId, requestedModel)
    assert.ok(!rawText.includes("blian_qwen38_max"), "响应不能出现上游 raw id")
  }

  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("缺模型名", { finishReason: "stop" }))
    responseObject.end()
  })
  const noModelTypeJson = await loader.fetch(
    `${loader.baseURL}/chat/completions`,
    chatInit({ model: "Qwen3.8-Max", stream: false, messages: [{ role: "user", content: "hi" }] }),
  )
  assert.equal(noModelTypeJson.status, 200)
  assert.equal((await noModelTypeJson.json()).model, "qwen3.8-max")
  const noModelTypeStream = await loader.fetch(
    `${loader.baseURL}/chat/completions`,
    chatInit({ model: "Qwen3.8-Max", stream: true, messages: [{ role: "user", content: "hi" }] }),
  )
  const noModelTypeEvents = parseSseEvents(await noModelTypeStream.text())
  assert.ok(noModelTypeEvents.length >= 1)
  for (const sseEvent of noModelTypeEvents) assert.equal(sseEvent.model, "qwen3.8-max")
})

test("回显：流中换模型、未知上游与工具调用帧都不泄漏 raw id，末帧一致", async () => {
  fakeUpstream.setChatHandler((requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("前", { modelType: "huoshan_deepseek_v4_1_flash" }))
    responseObject.write(
      frame(toolCallMarker(requestBody, '{"name":"read","arguments":{"path":"a"}}'), {
        modelType: "blian_qwen38_flash",
      }),
    )
    responseObject.write(stopFrame())
    responseObject.end()
  })
  const loader = await loaderFor(basicToken({ phone: "13600136002", secret: "echoswap0001" }))
  const streamResponse = await loader.fetch(
    `${loader.baseURL}/chat/completions`,
    chatInit({
      model: "glm-5.2",
      stream: true,
      messages: [{ role: "user", content: "读 a" }],
      tools: [
        {
          type: "function",
          function: { name: "read", description: "读文件", parameters: { type: "object", properties: {} } },
        },
      ],
    }),
  )
  const rawText = await streamResponse.text()
  const sseEvents = parseSseEvents(rawText)
  const toolEvents = sseEvents.filter((sseEvent) => sseEvent.choices?.[0]?.delta?.tool_calls)
  assert.ok(toolEvents.length >= 1)
  for (const sseEvent of sseEvents) assert.equal(sseEvent.model, "glm-5.2")
  assert.ok(!rawText.includes("huoshan_deepseek_v4_1_flash"))
  assert.ok(!rawText.includes("blian_qwen38_flash"))

  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("新模型", { modelType: "brand_new_upstream_model", finishReason: "stop" }))
    responseObject.end()
  })
  const jsonResponse = await loader.fetch(
    `${loader.baseURL}/chat/completions`,
    chatInit({ model: "glm-5.2", stream: false, messages: [{ role: "user", content: "hi" }] }),
  )
  const responseBody = await jsonResponse.json()
  assert.equal(responseBody.model, "glm-5.2")
  assert.ok(!JSON.stringify(responseBody).includes("brand_new_upstream_model"))
})

test("回显：请求未带 model 时使用解析到的当前模型公开 id，流式与非流式一致", async () => {
  assert.equal(echoedModelOf({ requestedModel: "glm-5.2", upstreamModel: "" }), "glm-5.2")
  assert.equal(echoedModelOf({ modelCode: "huoshan_glm_5_3", upstreamModel: "" }), "glm-5.3")
  assert.equal(echoedModelOf({ currentModel: "huoshan_deepseek_v4_1_flash", upstreamModel: "" }), "deepseek-v4.1-flash-1017")
  assert.equal(
    echoedModelOf({ modelCode: "unknown_raw_code", currentModel: "blian_qwen38_max", upstreamModel: "" }),
    "qwen3.8-max",
  )
  assert.equal(echoedModelOf({ requestedModel: "chat-x", currentModel: "blian_qwen38_max", upstreamModel: "" }), "chat-x")
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("默认模型", { finishReason: "stop" }))
    responseObject.end()
  })
  const loader = await loaderFor(basicToken({ phone: "13600136010", secret: "nomodel0001" }))
  const jsonResponse = await loader.fetch(
    `${loader.baseURL}/chat/completions`,
    chatInit({ stream: false, messages: [{ role: "user", content: "hi" }] }),
  )
  assert.equal(jsonResponse.status, 200)
  assert.equal((await jsonResponse.json()).model, "deepseek-v4.1-flash-1017")

  const streamResponse = await loader.fetch(
    `${loader.baseURL}/chat/completions`,
    chatInit({ stream: true, messages: [{ role: "user", content: "hi" }] }),
  )
  const sseEvents = parseSseEvents(await streamResponse.text())
  assert.ok(sseEvents.length >= 1)
  for (const sseEvent of sseEvents) assert.equal(sseEvent.model, "deepseek-v4.1-flash-1017")
})

test("图片响应：不泄漏上游 raw modelType；带请求回显公开 id；未带请求上游未报时省略", async () => {
  const loader = await loaderFor(basicToken({ phone: "13600136011", secret: "imageecho001" }))
  const reportedHandler = (_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(
      `data: ${JSON.stringify({
        success: true,
        data: {
          flowResult: {
            modelType: "Seedream-5.0-flash",
            finishReason: "stop",
            fileList: [{ fileId: "f1", category: "image", content: "https://example.test/red.png" }],
          },
        },
      })}\n\n`,
    )
    responseObject.end()
  }
  fakeUpstream.setChatHandler(reportedHandler)
  for (const requestedModel of ["Seedream-5.0-flash-image", "Seedream-5.0-flash", "mcloud/Seedream-5.0-flash"]) {
    const fetchResponse = await loader.fetch(
      `${loader.baseURL}/images/generations`,
      chatInit({ model: requestedModel, prompt: "画一只猫", n: 1, response_format: "url" }),
    )
    assert.equal(fetchResponse.status, 200, requestedModel)
    assert.equal((await fetchResponse.json()).model, "Seedream-5.0-flash-image", requestedModel)
  }
  const noModelReported = await loader.fetch(
    `${loader.baseURL}/images/generations`,
    chatInit({ prompt: "画一只猫", n: 1, response_format: "url" }),
  )
  assert.equal((await noModelReported.json()).model, "Seedream-5.0-flash-image")

  const silentHandler = (_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(
      `data: ${JSON.stringify({
        success: true,
        data: {
          flowResult: {
            finishReason: "stop",
            fileList: [{ fileId: "f2", category: "image", content: "https://example.test/red.png" }],
          },
        },
      })}\n\n`,
    )
    responseObject.end()
  }
  fakeUpstream.setChatHandler(silentHandler)
  const requestedSilent = await loader.fetch(
    `${loader.baseURL}/images/generations`,
    chatInit({ model: "mcloud/Seedream-5.0-flash-image", prompt: "画一只猫", n: 1, response_format: "url" }),
  )
  assert.equal((await requestedSilent.json()).model, "Seedream-5.0-flash-image")
  const noRequestSilent = await loader.fetch(
    `${loader.baseURL}/images/generations`,
    chatInit({ prompt: "画一只猫", n: 1, response_format: "url" }),
  )
  assert.equal((await noRequestSilent.json()).model, undefined)
})

test("可用性：provider.models 只有无凭据才回落兜底表，有凭据鉴权失败或过期报 signIn expired", async () => {
  const fallbackCatalog = await pluginHooks.provider.models(undefined, { auth: undefined })
  assert.ok(fallbackCatalog["qwen3.8-max"])
  assert.ok(!fallbackCatalog["Wan2.7-Image"])
  assert.equal(Object.keys(fallbackCatalog).length, 14)

  const expiredToken = basicToken({ phone: "13600136024", secret: "expiredprov01", expiresAt: Date.now() - 60_000 })
  await assert.rejects(
    () => pluginHooks.provider.models(undefined, { auth: { type: "api", key: expiredToken } }),
    (caughtError) => caughtError?.signIn === "expired" && /过期|不可用/.test(String(caughtError?.message)),
  )

  const authToken = basicToken({ phone: "13600136020", secret: "provauthfail1" })
  fakeUpstream.setAuthDown(true)
  try {
    await assert.rejects(
      () => pluginHooks.provider.models(undefined, { auth: { type: "api", key: authToken } }),
      (caughtError) => caughtError?.signIn === "expired" && /鉴权失败|重新登录|失效/.test(String(caughtError?.message)),
    )
  } finally {
    fakeUpstream.setAuthDown(false)
  }
})

test("可用性：config/get 挂了仍返回 agent/list 聊天白名单，上游完全不可用不回退静态兜底", async () => {
  const configDownToken = basicToken({ phone: "13600136021", secret: "provcfgdown1" })
  fakeUpstream.setModelsDown(true)
  try {
    const models = await pluginHooks.provider.models(undefined, { auth: { type: "api", key: configDownToken } })
    assert.ok(models["qwen3.8-max"])
    assert.ok(models["deepseek-v4.1-flash-1017"])
    assert.ok(!models["Seedream-5.0-flash-image"], "config/get 挂了拿不到图片目录")
    assert.ok(!models["Wan2.7-Image"])
    const loader = await loaderFor(configDownToken)
    const listResponse = await loader.fetch(`${loader.baseURL}/models`, { method: "GET" })
    assert.equal(listResponse.status, 200)
    const listBody = await listResponse.json()
    assert.ok(listBody.data.some((modelItem) => modelItem.id === "qwen3.8-max"))
    assert.ok(!listBody.data.some((modelItem) => modelItem.id === "Wan2.7-Image"))
  } finally {
    fakeUpstream.setModelsDown(false)
  }

  const downToken = basicToken({ phone: "13600136022", secret: "provdown0001" })
  fakeUpstream.setAgentListDown(true)
  fakeUpstream.setModelsDown(true)
  try {
    await assert.rejects(
      () => pluginHooks.provider.models(undefined, { auth: { type: "api", key: downToken } }),
      (caughtError) => Number(caughtError?.status) === 500 || /agent list/.test(String(caughtError?.message)),
    )
  } finally {
    fakeUpstream.setAgentListDown(false)
    fakeUpstream.setModelsDown(false)
  }
})

test("可用性：上游后续故障时 provider.models 使用 last-good 目录而不是静态兜底", async () => {
  const lastGoodToken = basicToken({ phone: "13600136023", secret: "provlastgood1" })
  const firstModels = await pluginHooks.provider.models(undefined, { auth: { type: "api", key: lastGoodToken } })
  assert.ok(firstModels["qwen3.8-max"])
  assert.ok(firstModels["Seedream-5.0-flash-image"])
  for (const cacheKey of [...accountCacheMaps.configCache.keys()]) accountCacheMaps.configCache.delete(cacheKey)
  fakeUpstream.setAgentListDown(true)
  fakeUpstream.setModelsDown(true)
  try {
    const staleModels = await pluginHooks.provider.models(undefined, { auth: { type: "api", key: lastGoodToken } })
    assert.ok(staleModels["qwen3.8-max"], "last-good 目录仍应可用")
    assert.ok(staleModels["Seedream-5.0-flash-image"])
    assert.ok(!staleModels["Wan2.7-Image"])
  } finally {
    fakeUpstream.setAgentListDown(false)
    fakeUpstream.setModelsDown(false)
  }
})

test("已知限制：Seedream 公开 id/显示名与上游 raw id 重叠，兼容保留待宿主规则验证", () => {
  const seedreamIdentity = PUBLIC_MODEL_IDENTITIES["Seedream-5.0-flash"]
  const alnumOf = (value) => String(value ?? "").replace(/[^A-Za-z0-9]/g, "").toLowerCase()
  const rawAlnum = alnumOf("Seedream-5.0-flash")
  assert.equal(seedreamIdentity.id, "Seedream-5.0-flash-image")
  assert.equal(seedreamIdentity.name, "Seedream-5.0-flash Image")
  assert.ok(alnumOf(seedreamIdentity.id).includes(rawAlnum), "公开 id 含 raw id 字母数字串，无法只改显示名规避")
  assert.ok(alnumOf(seedreamIdentity.name).includes(alnumOf(seedreamIdentity.id)))
  assert.ok(alnumOf(seedreamIdentity.name).includes(rawAlnum), "显示名同时含公开 id 与 raw id 子串")
  const catalog = fallbackModels()
  assert.equal(catalog["Seedream-5.0-flash-image"].api.id, "Seedream-5.0-flash")
  assert.equal(catalog["Seedream-5.0-flash-image"].apiId, "Seedream-5.0-flash")
})
