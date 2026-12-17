import assert from "node:assert/strict"
import test, { after } from "node:test"

import { basicToken, frame, startFakeUpstream } from "./helpers/fake-upstream.mjs"

const fakeUpstream = await startFakeUpstream({
  models: () => [
    {
      modelType: "huoshan_deepseek_v4_1_flash",
      description: "DeepSeek-V4.1-Flash",
      defaultMode: 0,
      maxInputLength: 40000,
      enableSetThinking: false,
      enableNetworkSearch: true,
      tokenRatio: "0.8x",
    },
    {
      modelType: "huoshan_glm_5_3",
      description: "GLM-5.3",
      defaultMode: 0,
      maxInputLength: 40000,
      enableSetThinking: false,
      enableNetworkSearch: true,
    },
    {
      modelType: "blian_qwen38_max",
      description: "qwen3.8-Max",
      defaultMode: 0,
      maxInputLength: 800000,
      enableSetThinking: true,
      enableNetworkSearch: true,
    },
  ],
})
after(() => {
  fakeUpstream.close()
})
process.env.MCLOUD_AI_BASE = fakeUpstream.url
process.env.MCLOUD_USER_BASE = fakeUpstream.url
process.env.MCLOUD_BENEFIT_BASE = fakeUpstream.url
process.env.MCLOUD_PERSONAL_BASE = fakeUpstream.url

const { LingxiPlugin } = await import("../index.mjs")
const { apiModelIdOf, echoedModelOf, fallbackModels, fromAccountConfig, modelRequestMatches, PUBLIC_MODEL_IDENTITIES } =
  await import("../src/models.mjs")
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

function alnumOf(textValue) {
  return String(textValue ?? "")
    .replace(/[^A-Za-z0-9]/g, "")
    .toLowerCase()
}

test("公开模型 id：兜底表与 config 覆盖全部模型，显示名含 id 字母数字串，旧 id 不列出", () => {
  const fallbackCatalog = fallbackModels()
  const expectedToolcallById = new Map([
    ["qwen3.8-max", true],
    ["deepseek-v4.1-flash-1017", true],
    ["glm-5.3", false],
    ["qwen3.8-flash", true],
    ["deepseek-v4-pro", true],
    ["deepseek-v4-flash", true],
    ["qwen3.7-plus", true],
    ["qwen3.6-plus", true],
    ["qwen3.5-plus", true],
    ["doubao-2.0-lite", true],
    ["doubao-2.0-mini", true],
    ["glm-5.2", true],
    ["jiutian", false],
    ["Seedream-5.0-flash-image", false],
  ])
  assert.equal(Object.keys(fallbackCatalog).length, Object.keys(PUBLIC_MODEL_IDENTITIES).length)
  for (const [oldId, identity] of Object.entries(PUBLIC_MODEL_IDENTITIES)) {
    const modelRecord = fallbackCatalog[identity.id]
    assert.ok(modelRecord, `缺少公开模型 ${identity.id}`)
    assert.equal(modelRecord.name, identity.name)
    assert.equal(modelRecord.api.id, oldId, "api.id 保留上游真实 id")
    assert.equal(modelRecord.apiId, oldId, "apiId 保留上游真实 id")
    if (oldId !== identity.id) assert.equal(fallbackCatalog[oldId], undefined, "旧 id 不列在模型表")
    assert.equal(modelRecord.capabilities.toolcall, expectedToolcallById.get(identity.id))
    assert.equal(modelRecord.capabilities.temperature, false)
    assert.ok(alnumOf(identity.name).includes(alnumOf(identity.id)), `${identity.name} 应包含 ${identity.id} 的字母数字串`)
  }
  const displayNames = Object.values(fallbackCatalog).map((modelRecord) => modelRecord.name)
  assert.equal(new Set(displayNames).size, displayNames.length, "同供应商显示名不能重名")

  const cfg = {}
  pluginHooks.config(cfg)
  const configuredModels = cfg.provider.mcloud.models
  assert.ok(configuredModels["deepseek-v4.1-flash-1017"])
  assert.ok(configuredModels["glm-5.3"])
  assert.ok(configuredModels["qwen3.8-max"])
  assert.equal(configuredModels["deepseek-v4.1-flash-1017"].name, "DeepSeek V4.1 Flash 1017")
  assert.equal(configuredModels["glm-5.3"].name, "GLM-5.3")
  assert.ok(!configuredModels["huoshan_deepseek_v4_1_flash"])
  assert.ok(!configuredModels["huoshan_glm_5_3"])
})

test("fromAccountConfig：上游 code 与 description 映射为公开 id/显示名，其余模型不变", () => {
  const liveCatalog = fromAccountConfig({
    models: [
      {
        code: "huoshan_deepseek_v4_1_flash",
        name: "DeepSeek-V4.1-Flash",
        kind: "chat",
        thinking: false,
        rate: "0.8x",
        context: 40000,
      },
      { code: "huoshan_glm_5_3", name: "GLM-5.3", kind: "chat", thinking: false, context: 40000 },
      { code: "blian_qwen38_max", name: "Qwen3.8-Max", kind: "chat", thinking: true, context: 800000 },
    ],
  })
  const deepseekEntry = liveCatalog["deepseek-v4.1-flash-1017"]
  assert.ok(deepseekEntry)
  assert.equal(deepseekEntry.name, "DeepSeek V4.1 Flash 1017")
  assert.equal(deepseekEntry.api.id, "huoshan_deepseek_v4_1_flash")
  assert.equal(deepseekEntry.apiId, "huoshan_deepseek_v4_1_flash")
  assert.equal(deepseekEntry.rate, 0.8)
  assert.equal(deepseekEntry.limit.context, 40000)
  assert.equal(deepseekEntry.capabilities.toolcall, true)
  assert.equal(liveCatalog["huoshan_deepseek_v4_1_flash"], undefined)

  const glmEntry = liveCatalog["glm-5.3"]
  assert.ok(glmEntry)
  assert.equal(glmEntry.name, "GLM-5.3")
  assert.equal(glmEntry.api.id, "huoshan_glm_5_3")
  assert.equal(glmEntry.capabilities.toolcall, false)
  assert.equal(glmEntry.limit.context, 40000)
  assert.equal(liveCatalog["huoshan_glm_5_3"], undefined)

  assert.equal(liveCatalog["blian_qwen38_max"], undefined, "旧 id 不列在模型表")
  assert.equal(liveCatalog["qwen3.8-max"].name, "Qwen3.8-Max")
  assert.equal(liveCatalog["qwen3.8-max"].api.id, "blian_qwen38_max")
  assert.equal(liveCatalog["qwen3.8-max"].limit.context, 800000)
  assert.equal(liveCatalog["qwen3.8-max"].tag, "800K")
})

test("provider.models 与 /v1/models：只列公开 id 并附上游 api_id", async () => {
  const accountToken = basicToken({ phone: "13500135061", secret: "publicmodels01" })
  const models = await pluginHooks.provider.models(undefined, { auth: { type: "api", key: accountToken } })
  assert.ok(models["deepseek-v4.1-flash-1017"])
  assert.ok(models["glm-5.3"])
  assert.ok(!models["huoshan_deepseek_v4_1_flash"])
  assert.ok(!models["huoshan_glm_5_3"])
  assert.equal(models["deepseek-v4.1-flash-1017"].name, "DeepSeek V4.1 Flash 1017")
  assert.equal(models["deepseek-v4.1-flash-1017"].api.id, "huoshan_deepseek_v4_1_flash")
  assert.equal(models["deepseek-v4.1-flash-1017"].rate, 0.8)
  assert.equal(models["glm-5.3"].name, "GLM-5.3")
  assert.equal(models["glm-5.3"].api.id, "huoshan_glm_5_3")
  assert.equal(models["glm-5.3"].limit.context, 40000)

  const loader = await loaderFor(accountToken)
  const listResponse = await loader.fetch(`${loader.baseURL}/models`, { method: "GET" })
  assert.equal(listResponse.status, 200)
  const listBody = await listResponse.json()
  const listedIds = listBody.data.map((modelItem) => modelItem.id)
  assert.ok(listedIds.includes("deepseek-v4.1-flash-1017"))
  assert.ok(listedIds.includes("glm-5.3"))
  assert.ok(!listedIds.includes("huoshan_deepseek_v4_1_flash"))
  assert.ok(!listedIds.includes("huoshan_glm_5_3"))
  const deepseekListed = listBody.data.find((modelItem) => modelItem.id === "deepseek-v4.1-flash-1017")
  assert.equal(deepseekListed.api_id, "huoshan_deepseek_v4_1_flash")
  const glmListed = listBody.data.find((modelItem) => modelItem.id === "glm-5.3")
  assert.equal(glmListed.api_id, "huoshan_glm_5_3")
})

test("chat：新公开 id 与 mcloud/ 前缀映射上游 code，非流与流式回显请求 id", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("新 id 回答", { modelType: "huoshan_deepseek_v4_1_flash", finishReason: "stop" }))
    responseObject.end()
  })
  const publicIdToken = basicToken({ phone: "13500135062", secret: "publicchat0101" })
  const loader = await loaderFor(publicIdToken)
  const jsonResponse = await loader.fetch(
    `${loader.baseURL}/chat/completions`,
    chatInit({ model: "deepseek-v4.1-flash-1017", stream: false, messages: [{ role: "user", content: "hi" }] }),
  )
  assert.equal(jsonResponse.status, 200)
  const jsonBody = await jsonResponse.json()
  assert.equal(jsonBody.model, "deepseek-v4.1-flash-1017")
  assert.equal(jsonBody.choices[0].message.content, "新 id 回答")
  const switchRequests = fakeUpstream.requests.filter(
    (requestRecord) =>
      requestRecord.path === "/api/adapter/assistant/agent/config/set" &&
      requestRecord.headers.authorization === publicIdToken,
  )
  assert.ok(switchRequests.length >= 1)
  assert.equal(switchRequests.at(-1).body.agentModelCode, "huoshan_deepseek_v4_1_flash")

  const streamResponse = await loader.fetch(
    `${loader.baseURL}/chat/completions`,
    chatInit({ model: "mcloud/deepseek-v4.1-flash-1017", stream: true, messages: [{ role: "user", content: "hi" }] }),
  )
  assert.equal(streamResponse.status, 200)
  const sseEvents = parseSseEvents(await streamResponse.text())
  const contentEvents = sseEvents.filter((eventItem) => eventItem.choices?.[0]?.delta?.content)
  assert.ok(contentEvents.length >= 1)
  for (const contentEvent of contentEvents) assert.equal(contentEvent.model, "deepseek-v4.1-flash-1017")
  const finalUsageEvent = sseEvents.find(
    (eventItem) => Array.isArray(eventItem.choices) && eventItem.choices.length === 0 && eventItem.usage,
  )
  assert.equal(finalUsageEvent.model, "deepseek-v4.1-flash-1017")
})

test("chat：旧 id 别名仍可用并映射上游 code，回显公开 id", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("旧别名回答", { modelType: "huoshan_deepseek_v4_1_flash", finishReason: "stop" }))
    responseObject.end()
  })
  const legacyToken = basicToken({ phone: "13500135063", secret: "legacychat0001" })
  const loader = await loaderFor(legacyToken)
  const jsonResponse = await loader.fetch(
    `${loader.baseURL}/chat/completions`,
    chatInit({ model: "huoshan_deepseek_v4_1_flash", stream: false, messages: [{ role: "user", content: "hi" }] }),
  )
  assert.equal(jsonResponse.status, 200)
  const jsonBody = await jsonResponse.json()
  assert.equal(jsonBody.model, "deepseek-v4.1-flash-1017")
  assert.equal(jsonBody.choices[0].message.content, "旧别名回答")
  const switchRequests = fakeUpstream.requests.filter(
    (requestRecord) =>
      requestRecord.path === "/api/adapter/assistant/agent/config/set" &&
      requestRecord.headers.authorization === legacyToken,
  )
  assert.ok(switchRequests.length >= 1)
  assert.equal(switchRequests.at(-1).body.agentModelCode, "huoshan_deepseek_v4_1_flash")
})

test("chat：GLM-5.3 新 id、显示名与旧别名都映射 huoshan_glm_5_3", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("GLM 回答", { modelType: "huoshan_glm_5_3", finishReason: "stop" }))
    responseObject.end()
  })
  const glmRequestedModels = [
    ["glm-5.3", "glm-5.3", "13500135064", "glmpublic0001"],
    ["GLM-5.3", "glm-5.3", "13500135065", "glmdisplay001"],
    ["huoshan_glm_5_3", "glm-5.3", "13500135066", "glmlegacy0001"],
  ]
  for (const [requestedModel, expectedEcho, phoneNumber, secretText] of glmRequestedModels) {
    const requestToken = basicToken({ phone: phoneNumber, secret: secretText })
    const loader = await loaderFor(requestToken)
    const fetchResponse = await loader.fetch(
      `${loader.baseURL}/chat/completions`,
      chatInit({ model: requestedModel, stream: false, messages: [{ role: "user", content: "hi" }] }),
    )
    assert.equal(fetchResponse.status, 200, requestedModel)
    const responseBody = await fetchResponse.json()
    assert.equal(responseBody.model, expectedEcho, requestedModel)
    const switchRequests = fakeUpstream.requests.filter(
      (requestRecord) =>
        requestRecord.path === "/api/adapter/assistant/agent/config/set" &&
        requestRecord.headers.authorization === requestToken,
    )
    assert.ok(switchRequests.length >= 1, requestedModel)
    assert.equal(switchRequests.at(-1).body.agentModelCode, "huoshan_glm_5_3", requestedModel)
  }

  const streamToken = basicToken({ phone: "13500135067", secret: "glmstream0001" })
  const streamLoader = await loaderFor(streamToken)
  const streamResponse = await streamLoader.fetch(
    `${streamLoader.baseURL}/chat/completions`,
    chatInit({ model: "glm-5.3", stream: true, messages: [{ role: "user", content: "hi" }] }),
  )
  assert.equal(streamResponse.status, 200)
  const sseEvents = parseSseEvents(await streamResponse.text())
  const contentEvents = sseEvents.filter((eventItem) => eventItem.choices?.[0]?.delta?.content)
  assert.ok(contentEvents.length >= 1)
  for (const contentEvent of contentEvents) assert.equal(contentEvent.model, "glm-5.3")
  const finalUsageEvent = sseEvents.find(
    (eventItem) => Array.isArray(eventItem.choices) && eventItem.choices.length === 0 && eventItem.usage,
  )
  assert.equal(finalUsageEvent.model, "glm-5.3")
})

test("回显规则与 apiModelIdOf：公开 id、旧别名、显示名与 raw api.id 都归一为公开 id，绝不回传 raw id", () => {
  for (const [upstreamCode, identity] of Object.entries(PUBLIC_MODEL_IDENTITIES)) {
    const requestForms = [identity.id, upstreamCode, identity.name, `mcloud/${identity.id}`, `mcloud/${upstreamCode}`]
    for (const requestedModel of requestForms) {
      for (const upstreamModel of [upstreamCode, identity.id, identity.name, "brand_new_upstream_model", ""]) {
        assert.equal(
          echoedModelOf({
            requestedModel,
            modelCode: upstreamCode,
            displayName: identity.name,
            upstreamModel,
          }),
          identity.id,
          `${requestedModel} <- ${upstreamModel}`,
        )
      }
    }
    assert.equal(
      echoedModelOf({ requestedModel: "", modelCode: upstreamCode, upstreamModel: "brand_new_upstream_model" }),
      identity.id,
      `${upstreamCode}: 未带请求模型时仍按已解析模型回显公开 id`,
    )
    assert.equal(
      echoedModelOf({ requestedModel: "", modelCode: "", currentModel: upstreamCode, upstreamModel: "unknown_raw" }),
      identity.id,
    )
    assert.equal(echoedModelOf({ requestedModel: "", modelCode: "", upstreamModel: upstreamCode }), identity.id)
  }
  assert.equal(echoedModelOf({ requestedModel: "", modelCode: "", upstreamModel: "unknown_upstream_label" }), "")
  assert.equal(echoedModelOf({ requestedModel: "chat-x", modelCode: "chat-x", upstreamModel: "unknown_raw" }), "chat-x")

  const catalog = fallbackModels()
  assert.equal(apiModelIdOf("deepseek-v4.1-flash-1017", catalog), "huoshan_deepseek_v4_1_flash")
  assert.equal(apiModelIdOf("huoshan_deepseek_v4_1_flash", catalog), "huoshan_deepseek_v4_1_flash")
  assert.equal(apiModelIdOf("DeepSeek V4.1 Flash 1017", catalog), "huoshan_deepseek_v4_1_flash")
  assert.equal(apiModelIdOf("glm-5.3", catalog), "huoshan_glm_5_3")
  assert.equal(apiModelIdOf("huoshan_glm_5_3", catalog), "huoshan_glm_5_3")
  assert.equal(apiModelIdOf("qwen3.8-max", catalog), "blian_qwen38_max")
  assert.equal(apiModelIdOf("Seedream-5.0-flash", catalog), "Seedream-5.0-flash")
  assert.equal(apiModelIdOf("deepseek-v4.1-flash-1017", {}), "huoshan_deepseek_v4_1_flash")
})

test("modelRequestMatches：别名、显示名与未知值边界", () => {
  const rawDeepseek = { code: "huoshan_deepseek_v4_1_flash", name: "DeepSeek-V4.1-Flash", kind: "chat" }
  for (const requestedModel of [
    "deepseek-v4.1-flash-1017",
    "mcloud/deepseek-v4.1-flash-1017",
    "huoshan_deepseek_v4_1_flash",
    "DeepSeek V4.1 Flash 1017",
    "DeepSeek-V4.1-Flash",
  ]) {
    assert.equal(modelRequestMatches(rawDeepseek, requestedModel), true, requestedModel)
  }
  const rawGlm = { code: "huoshan_glm_5_3", name: "GLM-5.3", kind: "chat" }
  for (const requestedModel of ["glm-5.3", "mcloud/glm-5.3", "huoshan_glm_5_3", "GLM-5.3"]) {
    assert.equal(modelRequestMatches(rawGlm, requestedModel), true, requestedModel)
  }
  const rawQwen = { code: "blian_qwen38_max", name: "qwen3.8-Max", kind: "chat" }
  for (const requestedModel of ["qwen3.8-max", "Qwen3.8-Max", "qwen3.8-Max", "blian_qwen38_max", "mcloud/qwen3.8-max"]) {
    assert.equal(modelRequestMatches(rawQwen, requestedModel), true, requestedModel)
  }
  const rawDoubao = { code: "vlm_huoshan_2_0_lite_thinking_vision", name: "豆包-2.0-Lite", kind: "chat" }
  for (const requestedModel of ["doubao-2.0-lite", "Doubao-2.0-Lite", "豆包 Doubao-2.0-Lite", "豆包-2.0-Lite"]) {
    assert.equal(modelRequestMatches(rawDoubao, requestedModel), true, requestedModel)
  }
  assert.equal(modelRequestMatches(rawDeepseek, "glm-5.3"), false)
  assert.equal(modelRequestMatches(rawGlm, "deepseek-v4.1-flash-1017"), false)
  assert.equal(modelRequestMatches(rawDeepseek, ""), false)
})
