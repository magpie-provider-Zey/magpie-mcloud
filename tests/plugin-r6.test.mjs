import assert from "node:assert/strict"
import test, { after } from "node:test"

import { basicToken, frame, startFakeUpstream, stopFrame } from "./helpers/fake-upstream.mjs"

const fakeUpstream = await startFakeUpstream()
after(() => {
  fakeUpstream.close()
})
process.env.MCLOUD_AI_BASE = fakeUpstream.url
process.env.MCLOUD_USER_BASE = fakeUpstream.url
process.env.MCLOUD_BENEFIT_BASE = fakeUpstream.url
process.env.MCLOUD_PERSONAL_BASE = fakeUpstream.url

const { LingxiPlugin } = await import("../index.mjs")
const { accountCacheMaps, accountModels, resetAccountCaches } = await import("../src/account.mjs")
const { estimateTokens } = await import("../src/chat.mjs")
const { MODEL_TAG_MAX_LENGTH, fromAccountConfig } = await import("../src/models.mjs")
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

test("fromAccountConfig：过滤 enabled:false 与 disabled:true，布尔 trim/lower 与字段大小写兼容", () => {
  const catalog = fromAccountConfig({
    models: [
      { code: "Seedream-5.0-flash", name: "Seedream", kind: "image", enabled: false },
      { code: "Seedream-5.0-flash", name: "Seedream", kind: "image", Enabled: " FALSE " },
      { code: "Seedream-5.0-flash", name: "Seedream", kind: "image", Disabled: " TRUE " },
      { code: "Seedream-5.0-flash", name: "Seedream", kind: "image", enable: false },
      { code: "Seedream-5.0-flash", name: "Seedream", kind: "image", enabled: " TRUE ", paid: " FALSE ", tag: "视觉" },
      { code: "Wan2.7-Image", name: "Wan", kind: "image", enabled: true },
      { code: "blian_qwen38_max", name: "Qwen", kind: "chat", context: 800000, enabled: false },
      { code: "blian_qwen38_flash", name: "Qwen Flash", kind: "chat", context: 800000, Disabled: "TRUE" },
      { code: "blian_qwen37_plus", name: "Qwen Plus", kind: "chat", context: 800000, " Enable ": " FALSE " },
      { code: "moma_glm_5_2", name: "GLM-5.2", kind: "chat", context: 40000, enabled: " TRUE ", PAID: " False " },
      { code: "huoshan_glm_5_3", name: "GLM-5.3", kind: "chat", context: 40000, paid: "TRUE" },
    ],
  })
  assert.ok(catalog["Seedream-5.0-flash-image"])
  assert.equal(catalog["Seedream-5.0-flash-image"].tag, "视觉")
  assert.equal(catalog["Seedream-5.0-flash-image"].free, true)
  assert.equal(catalog["Wan2.7-Image"], undefined)
  assert.equal(catalog["qwen3.8-max"], undefined)
  assert.equal(catalog["qwen3.8-flash"], undefined)
  assert.equal(catalog["qwen3.7-plus"], undefined)
  assert.ok(catalog["glm-5.2"])
  assert.equal(catalog["glm-5.2"].free, true)
  assert.ok(catalog["glm-5.3"])
  assert.equal(catalog["glm-5.3"].free, undefined)
})

test("端到端：accountModels 图片 tag 保留并在 fromAccountConfig 与 provider.models 裁剪到 16 字", async () => {
  resetAccountCaches()
  const rawImageTag = "超长原始标签超长原始标签超长标签😀"
  fakeUpstream.setImageModels([
    { modelCode: "Seedream-5.0-flash", modelName: "Seedream", Enabled: " TRUE ", tag: ` ${rawImageTag} ` },
    { modelCode: "Wan2.7-Image", modelName: "Wan", enabled: true },
  ])
  try {
    const token = basicToken({ phone: "13600136031", secret: "imagetag0001" })
    const models = await accountModels({ authorization: token })
    const imageModel = models.find((modelItem) => modelItem.kind === "image")
    assert.ok(imageModel)
    assert.equal(imageModel.tag, rawImageTag)
    const catalog = fromAccountConfig({ models })
    const imageEntry = catalog["Seedream-5.0-flash-image"]
    assert.ok(imageEntry)
    assert.equal(imageEntry.limit, undefined)
    assert.ok(imageEntry.tag.length <= MODEL_TAG_MAX_LENGTH)
    assert.ok(imageEntry.tag.isWellFormed())
    assert.ok(imageEntry.tag.startsWith("超长"))

    const providerCatalog = await pluginHooks.provider.models(undefined, { auth: { type: "api", key: token } })
    const providerImage = providerCatalog["Seedream-5.0-flash-image"]
    assert.ok(providerImage)
    assert.equal(providerImage.limit, undefined)
    assert.ok(providerImage.tag.length <= MODEL_TAG_MAX_LENGTH)
    assert.ok(providerImage.tag.isWellFormed())
    assert.equal(providerCatalog["Wan2.7-Image"], undefined)
  } finally {
    fakeUpstream.setImageModels(null)
    resetAccountCaches()
  }
})

test("端到端：禁用/付费布尔兼容、禁用模型不列且请求本地拦截", async () => {
  resetAccountCaches()
  fakeUpstream.setModels([
    {
      modelType: "blian_qwen38_max",
      description: "qwen3.8-Max",
      defaultMode: 1,
      maxInputLength: 800000,
      enableSetThinking: true,
      enableNetworkSearch: true,
      Paid: " FALSE ",
    },
    {
      modelType: "huoshan_deepseek_v4_1_flash",
      description: "DeepSeek-V4.1-Flash",
      defaultMode: 0,
      maxInputLength: 40000,
      enableSetThinking: false,
      enableNetworkSearch: true,
      Enabled: " FALSE ",
    },
    {
      modelType: "huoshan_glm_5_3",
      description: "GLM-5.3",
      defaultMode: 0,
      maxInputLength: 40000,
      enableSetThinking: false,
      enableNetworkSearch: true,
      Disabled: " TRUE ",
      paid: "TRUE",
    },
    {
      modelType: "moma_glm_5_2",
      description: "GLM-5.2",
      defaultMode: 0,
      maxInputLength: 40000,
      enableSetThinking: true,
      enableNetworkSearch: false,
      enabled: " TRUE ",
      paid: "TRUE",
    },
    {
      modelType: "jiutian",
      description: "Jiutian",
      defaultMode: 0,
      maxInputLength: 9000,
      enable: " FALSE ",
    },
  ])
  fakeUpstream.setImageModels([
    { modelCode: "Seedream-5.0-flash", modelName: "Seedream bool off", enabled: " FALSE " },
    { modelCode: "Seedream-5.0-flash", modelName: "Seedream flag off", Disabled: "TRUE" },
    { modelCode: "Seedream-5.0-flash", modelName: "Seedream enable off", " Enable ": " false " },
    { modelCode: "Wan2.7-Image", modelName: "Wan", enabled: "true" },
  ])
  try {
    const token = basicToken({ phone: "13600136032", secret: "booleanflags1" })
    const accountModelList = await accountModels({ authorization: token })
    assert.deepEqual(
      accountModelList.map((modelItem) => modelItem.code),
      ["blian_qwen38_max", "moma_glm_5_2"],
    )
    assert.deepEqual(accountModelList.disabledImageModels, ["Seedream-5.0-flash"])

    const providerCatalog = await pluginHooks.provider.models(undefined, { auth: { type: "api", key: token } })
    assert.ok(providerCatalog["qwen3.8-max"])
    assert.equal(providerCatalog["qwen3.8-max"].free, true)
    assert.ok(providerCatalog["glm-5.2"])
    assert.equal(providerCatalog["glm-5.2"].free, undefined)
    assert.equal(providerCatalog["deepseek-v4.1-flash-1017"], undefined)
    assert.equal(providerCatalog["glm-5.3"], undefined)
    assert.equal(providerCatalog["jiutian"], undefined)
    assert.equal(providerCatalog["Seedream-5.0-flash-image"], undefined)
    assert.equal(providerCatalog["Wan2.7-Image"], undefined)

    const loader = await loaderFor(token)
    const chatCountBefore = fakeUpstream.chats().length
    const disabledChatResponse = await loader.fetch(
      `${loader.baseURL}/chat/completions`,
      chatInit({ model: "glm-5.3", stream: false, messages: [{ role: "user", content: "hi" }] }),
    )
    assert.equal(disabledChatResponse.status, 404)
    assert.equal(fakeUpstream.chats().length, chatCountBefore)

    for (const requestedImageModel of [
      "Seedream-5.0-flash-image",
      "Seedream-5.0-flash",
      "mcloud/Seedream-5.0-flash-image",
    ]) {
      const disabledImageResponse = await loader.fetch(
        `${loader.baseURL}/images/generations`,
        chatInit({ model: requestedImageModel, prompt: "画一只猫", n: 1 }),
      )
      assert.equal(disabledImageResponse.status, 400, requestedImageModel)
      assert.equal(fakeUpstream.chats().length, chatCountBefore, requestedImageModel)
    }
  } finally {
    fakeUpstream.setModels(null)
    fakeUpstream.setImageModels(null)
    resetAccountCaches()
  }
})

test("账号权限：过滤为空不发上游、不回退禁用图片，请求入口本地拦截", async () => {
  resetAccountCaches()
  fakeUpstream.setModels([])
  fakeUpstream.setImageModels([
    { modelCode: "Seedream-5.0-flash", modelName: "Seedream off", enabled: "FALSE" },
  ])
  try {
    const token = basicToken({ phone: "13600136033", secret: "emptyfilter01" })
    await assert.rejects(() => accountModels({ authorization: token }), /账号没有可用模型/)
    const loader = await loaderFor(token)
    const chatCountBefore = fakeUpstream.chats().length
    const response = await loader.fetch(
      `${loader.baseURL}/images/generations`,
      chatInit({ model: "Seedream-5.0-flash-image", prompt: "画一只猫", n: 1 }),
    )
    assert.equal(response.status, 400)
    assert.equal(fakeUpstream.chats().length, chatCountBefore)
  } finally {
    fakeUpstream.setModels(null)
    fakeUpstream.setImageModels(null)
    resetAccountCaches()
  }
})

test("缺 content-type 无尾换行：JSON/SSE/纯文本只返回一次，model 归一、usage 不翻倍", async () => {
  const token = basicToken({ phone: "13600136041", secret: "nocontenttype1" })
  const loader = await loaderFor(token)
  const rawJsonFrame = JSON.stringify({
    success: true,
    data: { flowResult: { outContent: "单次回答", modelType: "blian_qwen38_max" } },
  })
  const payloadCases = [
    { label: "json", rawPayload: rawJsonFrame, expectedText: "单次回答" },
    { label: "sse", rawPayload: `data: ${rawJsonFrame}`, expectedText: "单次回答" },
    { label: "plain", rawPayload: "纯文本回答", expectedText: "纯文本回答" },
    { label: "data-prefix-plain", rawPayload: "data: 普通文本开头", expectedText: "data: 普通文本开头" },
    { label: "colon-prefix-plain", rawPayload: ": 冒号开头普通文本", expectedText: ": 冒号开头普通文本" },
  ]
  try {
    for (const payloadCase of payloadCases) {
      fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
        responseObject.writeHead(200, {})
        responseObject.end(payloadCase.rawPayload)
      })
      const jsonResponse = await loader.fetch(
        `${loader.baseURL}/chat/completions`,
        chatInit({ model: "Qwen3.8-Max", stream: false, messages: [{ role: "user", content: "hi" }] }),
      )
      assert.equal(jsonResponse.status, 200, payloadCase.label)
      const jsonRawText = await jsonResponse.text()
      const jsonBody = JSON.parse(jsonRawText)
      assert.equal(jsonBody.model, "qwen3.8-max", payloadCase.label)
      assert.equal(jsonBody.choices[0].message.content, payloadCase.expectedText, payloadCase.label)
      assert.equal(jsonBody.usage.completion_tokens, estimateTokens(payloadCase.expectedText), payloadCase.label)
      assert.equal(
        jsonBody.usage.total_tokens,
        jsonBody.usage.prompt_tokens + jsonBody.usage.completion_tokens,
        payloadCase.label,
      )
      assert.ok(!jsonRawText.includes("blian_qwen38_max"), payloadCase.label)
      assert.ok(!jsonRawText.includes("[DONE]"), payloadCase.label)

      const streamResponse = await loader.fetch(
        `${loader.baseURL}/chat/completions`,
        chatInit({ model: "Qwen3.8-Max", stream: true, messages: [{ role: "user", content: "hi" }] }),
      )
      assert.equal(streamResponse.status, 200, payloadCase.label)
      const streamRawText = await streamResponse.text()
      const sseEvents = parseSseEvents(streamRawText)
      const contentText = sseEvents
        .map((eventItem) => eventItem.choices?.[0]?.delta?.content || "")
        .join("")
      assert.equal(contentText, payloadCase.expectedText, payloadCase.label)
      for (const sseEvent of sseEvents) assert.equal(sseEvent.model, "qwen3.8-max", payloadCase.label)
      const usageEvent = sseEvents.find(
        (eventItem) => Array.isArray(eventItem.choices) && eventItem.choices.length === 0 && eventItem.usage,
      )
      assert.ok(usageEvent, payloadCase.label)
      assert.equal(usageEvent.usage.completion_tokens, estimateTokens(payloadCase.expectedText), payloadCase.label)
      assert.equal(
        usageEvent.usage.total_tokens,
        usageEvent.usage.prompt_tokens + usageEvent.usage.completion_tokens,
        payloadCase.label,
      )
      assert.ok(!streamRawText.includes("blian_qwen38_max"), payloadCase.label)
    }
  } finally {
    fakeUpstream.setChatHandler(null)
  }
})

test("账号权限：上游 200 全部禁用时不回退 last-good，provider.models 与 loader 本地拦截", async () => {
  resetAccountCaches()
  const token = basicToken({ phone: "13600136042", secret: "lastgoodoff001" })
  try {
    fakeUpstream.setModels(null)
    fakeUpstream.setImageModels(null)
    const healthyCatalog = await pluginHooks.provider.models(undefined, { auth: { type: "api", key: token } })
    assert.ok(healthyCatalog["qwen3.8-max"])
    assert.ok(healthyCatalog["Seedream-5.0-flash-image"])

    for (const cacheKey of [...accountCacheMaps.configCache.keys()]) accountCacheMaps.configCache.delete(cacheKey)
    fakeUpstream.setModels([
      { modelType: "blian_qwen38_max", description: "qwen3.8-Max", enabled: " FALSE " },
      { modelType: "huoshan_deepseek_v4_1_flash", description: "DeepSeek", Disabled: "TRUE" },
      { modelType: "moma_glm_5_2", description: "GLM", enable: false },
    ])
    fakeUpstream.setImageModels([
      { modelCode: "Seedream-5.0-flash", modelName: "Seedream off", enabled: " FALSE " },
    ])
    let allDisabledFailure = null
    await assert.rejects(
      () => accountModels({ authorization: token }),
      (caughtError) => {
        allDisabledFailure = caughtError
        return /账号没有可用模型/.test(String(caughtError?.message)) && caughtError?.allModelsDisabled === true
      },
    )
    assert.deepEqual(allDisabledFailure.disabledImageModels, ["Seedream-5.0-flash"])
    assert.ok(allDisabledFailure.disabledModels.includes("blian_qwen38_max"))

    await assert.rejects(
      () => pluginHooks.provider.models(undefined, { auth: { type: "api", key: token } }),
      /账号没有可用模型/,
    )

    const loader = await loaderFor(token)
    const chatCountBefore = fakeUpstream.chats().length
    const chatResponse = await loader.fetch(
      `${loader.baseURL}/chat/completions`,
      chatInit({ model: "qwen3.8-max", stream: false, messages: [{ role: "user", content: "hi" }] }),
    )
    assert.equal(chatResponse.status, 403)
    assert.equal(fakeUpstream.chats().length, chatCountBefore)

    const imageResponse = await loader.fetch(
      `${loader.baseURL}/images/generations`,
      chatInit({ model: "Seedream-5.0-flash-image", prompt: "画一只猫", n: 1 }),
    )
    assert.equal(imageResponse.status, 400)
    assert.equal(fakeUpstream.chats().length, chatCountBefore)
  } finally {
    fakeUpstream.setModels(null)
    fakeUpstream.setImageModels(null)
    resetAccountCaches()
  }
})

test("账号权限：部分故障回退 last-good 保留本次明确禁用集合，禁用模型仍本地拦截", async () => {
  resetAccountCaches()
  const token = basicToken({ phone: "13600136043", secret: "lastgoodpart001" })
  try {
    fakeUpstream.setModels(null)
    fakeUpstream.setImageModels(null)
    const healthyCatalog = await pluginHooks.provider.models(undefined, { auth: { type: "api", key: token } })
    assert.ok(healthyCatalog["qwen3.8-max"])
    assert.ok(healthyCatalog["deepseek-v4.1-flash-1017"])
    assert.ok(healthyCatalog["glm-5.2"])
    assert.ok(healthyCatalog["Seedream-5.0-flash-image"])

    for (const cacheKey of [...accountCacheMaps.configCache.keys()]) accountCacheMaps.configCache.delete(cacheKey)
    fakeUpstream.setAgentListDown(true)
    fakeUpstream.setModels([
      { modelType: "blian_qwen38_max", description: "qwen3.8-Max off", enabled: "FALSE" },
      { modelType: "moma_glm_5_2", description: "GLM off", enable: false },
    ])
    fakeUpstream.setImageModels([
      { modelCode: "Seedream-5.0-flash", modelName: "Seedream off", Disabled: "TRUE" },
    ])
    const staleModels = await accountModels({ authorization: token })
    assert.equal(staleModels.stale, true)
    assert.deepEqual(staleModels.map((modelItem) => modelItem.code), ["huoshan_deepseek_v4_1_flash"])
    assert.deepEqual(staleModels.disabledImageModels, ["Seedream-5.0-flash"])
    assert.ok(staleModels.disabledModels.includes("blian_qwen38_max"))
    assert.ok(staleModels.disabledModels.includes("moma_glm_5_2"))

    const staleCatalog = await pluginHooks.provider.models(undefined, { auth: { type: "api", key: token } })
    assert.deepEqual(Object.keys(staleCatalog), ["deepseek-v4.1-flash-1017"])

    const loader = await loaderFor(token)
    const chatCountBefore = fakeUpstream.chats().length
    for (const disabledChatModel of ["qwen3.8-max", "glm-5.2"]) {
      const disabledChatResponse = await loader.fetch(
        `${loader.baseURL}/chat/completions`,
        chatInit({ model: disabledChatModel, stream: false, messages: [{ role: "user", content: "hi" }] }),
      )
      assert.equal(disabledChatResponse.status, 404, disabledChatModel)
    }
    const disabledImageResponse = await loader.fetch(
      `${loader.baseURL}/images/generations`,
      chatInit({ model: "Seedream-5.0-flash-image", prompt: "画一只猫", n: 1 }),
    )
    assert.equal(disabledImageResponse.status, 400)
    assert.equal(fakeUpstream.chats().length, chatCountBefore)

    const allowedChatResponse = await loader.fetch(
      `${loader.baseURL}/chat/completions`,
      chatInit({ model: "deepseek-v4.1-flash-1017", stream: false, messages: [{ role: "user", content: "hi" }] }),
    )
    assert.equal(allowedChatResponse.status, 200)
    assert.equal(fakeUpstream.chats().length, chatCountBefore + 1)
  } finally {
    fakeUpstream.setAgentListDown(false)
    fakeUpstream.setModels(null)
    fakeUpstream.setImageModels(null)
    resetAccountCaches()
  }
})

test("账号权限：agent/list 过滤为空回退 config/get 时保留 disabledChatCodes 并过滤 fallback 模型", async () => {
  resetAccountCaches()
  const token = basicToken({ phone: "13600136044", secret: "fallbackdis001" })
  fakeUpstream.setAgentModels([
    { modelCode: "chat-x", description: "Chat X", enabled: " FALSE " },
  ])
  fakeUpstream.setConfigModels([
    { modelCode: "chat-x", description: "Chat X", enabled: " TRUE " },
    { modelCode: "chat-y", description: "Chat Y", maxInputLength: 40000 },
  ])
  fakeUpstream.setImageModels([])
  try {
    const accountModelList = await accountModels({ authorization: token })
    assert.deepEqual(accountModelList.map((modelItem) => modelItem.code), ["chat-y"])
    assert.ok(accountModelList.disabledModels.includes("chat-x"))
    assert.ok(!accountModelList.some((modelItem) => modelItem.code === "chat-x"))

    const providerCatalog = await pluginHooks.provider.models(undefined, { auth: { type: "api", key: token } })
    assert.equal(providerCatalog["chat-x"], undefined)
    assert.ok(providerCatalog["chat-y"])

    const loader = await loaderFor(token)
    const chatCountBefore = fakeUpstream.chats().length
    const disabledResponse = await loader.fetch(
      `${loader.baseURL}/chat/completions`,
      chatInit({ model: "chat-x", stream: false, messages: [{ role: "user", content: "hi" }] }),
    )
    assert.equal(disabledResponse.status, 404)
    assert.equal(fakeUpstream.chats().length, chatCountBefore)
  } finally {
    fakeUpstream.setAgentModels(null)
    fakeUpstream.setConfigModels(null)
    fakeUpstream.setImageModels(null)
    resetAccountCaches()
  }
})

test("text/plain 响应里的 SSE 数据帧按帧解析，不把 raw JSON 写进回答", async () => {
  resetAccountCaches()
  const token = basicToken({ phone: "13600136045", secret: "textplain_sse1" })
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/plain; charset=utf-8" })
    responseObject.write(frame("文本", { modelType: "blian_qwen38_max" }))
    responseObject.write(frame("帧回答", { finishReason: "stop" }))
    responseObject.write(stopFrame())
    responseObject.end()
  })
  try {
    const loader = await loaderFor(token)
    const jsonResponse = await loader.fetch(
      `${loader.baseURL}/chat/completions`,
      chatInit({ model: "Qwen3.8-Max", stream: false, messages: [{ role: "user", content: "hi" }] }),
    )
    assert.equal(jsonResponse.status, 200)
    const jsonRawText = await jsonResponse.text()
    const jsonBody = JSON.parse(jsonRawText)
    assert.equal(jsonBody.model, "qwen3.8-max")
    assert.equal(jsonBody.choices[0].message.content, "文本帧回答")
    assert.ok(!jsonRawText.includes("blian_qwen38_max"))
    assert.ok(!jsonBody.choices[0].message.content.includes("data:"))
    assert.ok(!jsonBody.choices[0].message.content.includes("success"))

    const streamResponse = await loader.fetch(
      `${loader.baseURL}/chat/completions`,
      chatInit({ model: "Qwen3.8-Max", stream: true, messages: [{ role: "user", content: "hi" }] }),
    )
    assert.equal(streamResponse.status, 200)
    const streamRawText = await streamResponse.text()
    const sseEvents = parseSseEvents(streamRawText)
    const contentText = sseEvents
      .map((eventItem) => eventItem.choices?.[0]?.delta?.content || "")
      .join("")
    assert.equal(contentText, "文本帧回答")
    for (const sseEvent of sseEvents) assert.equal(sseEvent.model, "qwen3.8-max")
    assert.ok(!streamRawText.includes("blian_qwen38_max"))
  } finally {
    fakeUpstream.setChatHandler(null)
    resetAccountCaches()
  }
})
