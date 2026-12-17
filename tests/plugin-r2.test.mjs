import assert from "node:assert/strict"
import test, { after } from "node:test"

import { basicToken, frame, startFakeUpstream } from "./helpers/fake-upstream.mjs"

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
const pluginHooks = await LingxiPlugin({})

function loaderFor(token) {
  return pluginHooks.auth.loader(async () => ({ type: "api", key: token }))
}

function parseSseEvents(rawText) {
  return rawText
    .split("\n\n")
    .filter((sseLine) => sseLine.startsWith("data: ") && !sseLine.includes("[DONE]"))
    .map((sseLine) => JSON.parse(sseLine.slice(6)))
}

function chatInit(bodyObject) {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(bodyObject),
  }
}

test("images/generations：未验证可路由的 Wan2.7-Image → 501，不发上游", async () => {
  const chatCountBefore = fakeUpstream.chats().length
  const loader = await loaderFor(basicToken({ phone: "13500135011", secret: "unverifiedimg" }))
  const fetchResponse = await loader.fetch(
    `${loader.baseURL}/images/generations`,
    chatInit({ model: "Wan2.7-Image", prompt: "画一只猫", n: 1 }),
  )
  assert.equal(fetchResponse.status, 501)
  const responseBody = await fetchResponse.json()
  assert.equal(responseBody.error.code, "not_implemented")
  assert.match(responseBody.error.message, /Wan2\.7-Image/)
  assert.match(responseBody.error.message, /暂不支持/)
  assert.equal(fakeUpstream.chats().length, chatCountBefore, "未验证图片模型不能发往上游")
})

test("images/generations：上游报 raw 模型时映射公开图片 id，请求带模型时始终回显请求公开 id", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(
      `data: ${JSON.stringify({
        success: true,
        data: {
          flowResult: {
            modelType: "Seedream-5.0-flash",
            finishReason: "stop",
            fileList: [{ fileId: "f1", category: "image", content: `${PUBLIC_ASSET_BASE}/img/red.png` }],
          },
        },
      })}\n\n`,
    )
    responseObject.end()
  })
  const modelReportingLoader = await loaderFor(basicToken({ phone: "13500135018", secret: "imageactual1" }))
  const reportedResponse = await modelReportingLoader.fetch(
    `${modelReportingLoader.baseURL}/images/generations`,
    chatInit({ prompt: "画一只猫", n: 1 }),
  )
  assert.equal(reportedResponse.status, 200)
  assert.equal((await reportedResponse.json()).model, "Seedream-5.0-flash-image")

  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(
      `data: ${JSON.stringify({
        success: true,
        data: {
          flowResult: {
            finishReason: "stop",
            fileList: [{ fileId: "f2", category: "image", content: `${PUBLIC_ASSET_BASE}/img/red.png` }],
          },
        },
      })}\n\n`,
    )
    responseObject.end()
  })
  const silentModelLoader = await loaderFor(basicToken({ phone: "13500135019", secret: "imagesilent1" }))
  const silentResponse = await silentModelLoader.fetch(
    `${silentModelLoader.baseURL}/images/generations`,
    chatInit({ model: "Seedream-5.0-flash-image", prompt: "画一只猫", n: 1 }),
  )
  assert.equal(silentResponse.status, 200)
  const silentBody = await silentResponse.json()
  assert.equal(silentBody.model, "Seedream-5.0-flash-image", "请求带公开模型时统一回显请求公开 id")
})

test("流式：真实换模型时每个内容帧与末帧都用请求公开模型 id，不泄漏上游 raw id", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("旧模型", { modelType: "blian_qwen38_flash" }))
    responseObject.write(frame("回答", { modelType: "blian_qwen38_flash", finishReason: "stop" }))
    responseObject.end()
  })
  const loader = await loaderFor(basicToken({ phone: "13500135012", secret: "streamswap01" }))
  const fetchResponse = await loader.fetch(
    `${loader.baseURL}/chat/completions`,
    chatInit({ model: "huoshan_deepseek_v4_1_flash", stream: true, messages: [{ role: "user", content: "hi" }] }),
  )
  const rawText = await fetchResponse.text()
  const sseEvents = parseSseEvents(rawText)
  const contentEvents = sseEvents.filter((eventItem) => eventItem.choices?.[0]?.delta?.content)
  assert.ok(contentEvents.length >= 1)
  for (const contentEvent of contentEvents) {
    assert.equal(contentEvent.model, "deepseek-v4.1-flash-1017", "delta 帧回显请求公开模型 id")
  }
  const finalUsageEvent = sseEvents.find(
    (eventItem) => Array.isArray(eventItem.choices) && eventItem.choices.length === 0 && eventItem.usage,
  )
  assert.equal(finalUsageEvent.model, "deepseek-v4.1-flash-1017")
  assert.ok(!rawText.includes("blian_qwen38_flash"), "响应不能泄漏上游 raw id")
})

test("流式：按显示名请求时帧间 model 统一为公开 id，非流式同样回显公开 id", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("按名", { modelType: "blian_qwen38_max", finishReason: "stop" }))
    responseObject.end()
  })
  const loader = await loaderFor(basicToken({ phone: "13500135020", secret: "displayname1" }))
  const streamResponse = await loader.fetch(
    `${loader.baseURL}/chat/completions`,
    chatInit({ model: "qwen3.8-Max", stream: true, messages: [{ role: "user", content: "hi" }] }),
  )
  const sseEvents = parseSseEvents(await streamResponse.text())
  const contentEvents = sseEvents.filter((eventItem) => eventItem.choices?.[0]?.delta?.content)
  assert.ok(contentEvents.length >= 1)
  for (const contentEvent of contentEvents) assert.equal(contentEvent.model, "qwen3.8-max")
  const finalUsageEvent = sseEvents.find(
    (eventItem) => Array.isArray(eventItem.choices) && eventItem.choices.length === 0 && eventItem.usage,
  )
  assert.equal(finalUsageEvent.model, "qwen3.8-max")

  const jsonResponse = await loader.fetch(
    `${loader.baseURL}/chat/completions`,
    chatInit({ model: "qwen3.8-Max", stream: false, messages: [{ role: "user", content: "hi" }] }),
  )
  assert.equal((await jsonResponse.json()).model, "qwen3.8-max")
})

test("流式：未知上游模型不原样透传，仍回显请求公开 id", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("新模型", { modelType: "brand_new_upstream_model", finishReason: "stop" }))
    responseObject.end()
  })
  const loader = await loaderFor(basicToken({ phone: "13500135021", secret: "unknownmodel1" }))
  const fetchResponse = await loader.fetch(
    `${loader.baseURL}/chat/completions`,
    chatInit({ model: "huoshan_deepseek_v4_1_flash", stream: true, messages: [{ role: "user", content: "hi" }] }),
  )
  const rawText = await fetchResponse.text()
  const sseEvents = parseSseEvents(rawText)
  const contentEvents = sseEvents.filter((eventItem) => eventItem.choices?.[0]?.delta?.content)
  assert.ok(contentEvents.length >= 1)
  for (const contentEvent of contentEvents) assert.equal(contentEvent.model, "deepseek-v4.1-flash-1017")
  const finalUsageEvent = sseEvents.find(
    (eventItem) => Array.isArray(eventItem.choices) && eventItem.choices.length === 0 && eventItem.usage,
  )
  assert.equal(finalUsageEvent.model, "deepseek-v4.1-flash-1017")
  assert.ok(!rawText.includes("brand_new_upstream_model"), "未知上游 raw id 不能出现在响应里")
})

test("思考内容：非流式与流式都双写 reasoning_content 与 reasoning", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(
      frame("答", { reasoningContent: "思", modelType: "huoshan_deepseek_v4_1_flash", finishReason: "stop" }),
    )
    responseObject.end()
  })
  const loader = await loaderFor(basicToken({ phone: "13500135022", secret: "reasoning001" }))
  const jsonResponse = await loader.fetch(
    `${loader.baseURL}/chat/completions`,
    chatInit({ model: "huoshan_deepseek_v4_1_flash", stream: false, messages: [{ role: "user", content: "hi" }] }),
  )
  const messageObject = (await jsonResponse.json()).choices[0].message
  assert.equal(messageObject.reasoning_content, "思")
  assert.equal(messageObject.reasoning, "思")

  const streamResponse = await loader.fetch(
    `${loader.baseURL}/chat/completions`,
    chatInit({ model: "huoshan_deepseek_v4_1_flash", stream: true, messages: [{ role: "user", content: "hi" }] }),
  )
  const sseEvents = parseSseEvents(await streamResponse.text())
  const reasoningEvent = sseEvents.find((eventItem) => eventItem.choices?.[0]?.delta?.reasoning_content)
  assert.ok(reasoningEvent)
  assert.equal(reasoningEvent.choices[0].delta.reasoning_content, "思")
  assert.equal(reasoningEvent.choices[0].delta.reasoning, "思")
})

test("401 登录失效：本地过期与上游鉴权失败都带 X-Magpie-Sign-In: expired", async () => {
  const expiredLoader = await loaderFor(
    basicToken({ phone: "13500135023", secret: "expiredtoken1", expiresAt: Date.now() - 60_000 }),
  )
  const expiredResponse = await expiredLoader.fetch(
    `${expiredLoader.baseURL}/chat/completions`,
    chatInit({ model: "huoshan_deepseek_v4_1_flash", messages: [{ role: "user", content: "hi" }] }),
  )
  assert.equal(expiredResponse.status, 401)
  assert.equal(expiredResponse.headers.get("x-magpie-sign-in"), "expired")
  assert.match((await expiredResponse.json()).error.message, /过期/)

  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(406, { "content-type": "application/json" })
    responseObject.end(JSON.stringify({ success: false, code: "01000002", message: "鉴权失败" }))
  })
  const upstreamLoader = await loaderFor(basicToken({ phone: "13500135024", secret: "authupstream1" }))
  const upstreamResponse = await upstreamLoader.fetch(
    `${upstreamLoader.baseURL}/chat/completions`,
    chatInit({ model: "huoshan_deepseek_v4_1_flash", stream: false, messages: [{ role: "user", content: "hi" }] }),
  )
  assert.equal(upstreamResponse.status, 401)
  assert.equal(upstreamResponse.headers.get("x-magpie-sign-in"), "expired")
  assert.equal((await upstreamResponse.json()).error.code, "session_expired")
})

test("429 集成：透传 Retry-After 并记账号冷却，冷却内不再打上游", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(429, { "content-type": "application/json", "retry-after": "5" })
    responseObject.end(JSON.stringify({ success: false, code: "10000001", message: "请求过于频繁" }))
  })
  const loader = await loaderFor(basicToken({ phone: "13500135025", secret: "ratelimitplug1" }))
  const chatRequest = { model: "huoshan_deepseek_v4_1_flash", stream: false, messages: [{ role: "user", content: "hi" }] }
  const firstResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, chatInit(chatRequest))
  assert.equal(firstResponse.status, 429)
  assert.equal(firstResponse.headers.get("retry-after"), "5")
  const firstBody = await firstResponse.json()
  assert.equal(firstBody.error.code, "rate_limited")
  assert.match(firstBody.error.message, /5 秒/)

  const chatCountAfterFirst = fakeUpstream.chats().length
  const secondResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, chatInit(chatRequest))
  assert.equal(secondResponse.status, 429)
  const secondBody = await secondResponse.json()
  assert.equal(secondBody.error.code, "account_cooldown")
  assert.match(secondBody.error.message, /冷却/)
  assert.ok(Number(secondResponse.headers.get("retry-after")) >= 1)
  assert.equal(fakeUpstream.chats().length, chatCountAfterFirst, "冷却期间不能发上游")
})

test("并发：冷启动同模型 4 路并发只切一次模型并且并行执行", async () => {
  const concurrencyToken = basicToken({ phone: "13500135026", secret: "gatesame0001" })
  let activeChats = 0
  let maxActiveChats = 0
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    activeChats += 1
    maxActiveChats = Math.max(maxActiveChats, activeChats)
    setTimeout(() => {
      activeChats -= 1
      responseObject.writeHead(200, { "content-type": "text/event-stream" })
      responseObject.write(frame("好", { finishReason: "stop" }))
      responseObject.end()
    }, 30)
  })
  const loader = await loaderFor(concurrencyToken)
  const countModelSwitches = () =>
    fakeUpstream.requests.filter(
      (requestRecord) =>
        requestRecord.path === "/api/adapter/assistant/agent/config/set" &&
        requestRecord.body?.agentModelCode === "blian_qwen38_max",
    ).length
  const switchesBefore = countModelSwitches()
  const responses = await Promise.all(
    Array.from({ length: 4 }, () =>
      loader.fetch(
        `${loader.baseURL}/chat/completions`,
        chatInit({ model: "blian_qwen38_max", stream: false, messages: [{ role: "user", content: "hi" }] }),
      ),
    ),
  )
  assert.ok(responses.every((responseItem) => responseItem.status === 200))
  assert.equal(countModelSwitches() - switchesBefore, 1, "冷启动同模型并发只应切一次")
  assert.ok(maxActiveChats >= 2, `同模型并发不该被串行化，实际最大并发 ${maxActiveChats}`)
})

test("并发：不同模型同时请求时排空在途轮次，账号模型不串味", async () => {
  const concurrencyToken = basicToken({ phone: "13500135027", secret: "gatediff0001" })
  let activeChats = 0
  let maxActiveChats = 0
  const observedTurns = []
  fakeUpstream.setChatHandler((requestBody, _requestObject, responseObject) => {
    activeChats += 1
    maxActiveChats = Math.max(maxActiveChats, activeChats)
    const tokenSwitches = fakeUpstream.requests.filter(
      (requestRecord) =>
        requestRecord.path === "/api/adapter/assistant/agent/config/set" &&
        requestRecord.headers.authorization === concurrencyToken,
    )
    const currentModel = tokenSwitches.at(-1)?.body?.agentModelCode || "huoshan_deepseek_v4_1_flash"
    const dialogueText = String(requestBody?.dialogueInput?.dialogue || "")
    setTimeout(() => {
      activeChats -= 1
      observedTurns.push({ dialogueText, currentModel })
      responseObject.writeHead(200, { "content-type": "text/event-stream" })
      responseObject.write(frame("好", { finishReason: "stop" }))
      responseObject.end()
    }, 25)
  })
  const loader = await loaderFor(concurrencyToken)
  const [alphaResponse, betaResponse] = await Promise.all([
    loader.fetch(
      `${loader.baseURL}/chat/completions`,
      chatInit({ model: "huoshan_deepseek_v4_1_flash", stream: false, messages: [{ role: "user", content: "问甲" }] }),
    ),
    loader.fetch(
      `${loader.baseURL}/chat/completions`,
      chatInit({ model: "blian_qwen38_max", stream: false, messages: [{ role: "user", content: "问乙" }] }),
    ),
  ])
  assert.equal(alphaResponse.status, 200)
  assert.equal(betaResponse.status, 200)
  assert.equal(maxActiveChats, 1, "不同模型不能同时在跑")
  const alphaTurn = observedTurns.find((turnRecord) => turnRecord.dialogueText.includes("问甲"))
  const betaTurn = observedTurns.find((turnRecord) => turnRecord.dialogueText.includes("问乙"))
  assert.equal(alphaTurn.currentModel, "huoshan_deepseek_v4_1_flash")
  assert.equal(betaTurn.currentModel, "blian_qwen38_max")
})

test("流式：上游发 stop 帧后不关连接也会立即收尾", async () => {
  let pendingResponse = null
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    pendingResponse = responseObject
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("收尾", { finishReason: "stop" }))
  })
  const loader = await loaderFor(basicToken({ phone: "13500135028", secret: "stopnoclos01" }))
  let timeoutTimer = null
  try {
    const fetchResponse = await loader.fetch(
      `${loader.baseURL}/chat/completions`,
      chatInit({ model: "huoshan_deepseek_v4_1_flash", stream: true, messages: [{ role: "user", content: "hi" }] }),
    )
    const timeoutPromise = new Promise((_resolve, reject) => {
      timeoutTimer = setTimeout(() => reject(new Error("流式没有在 stop 帧后收尾")), 1500)
    })
    const rawText = await Promise.race([fetchResponse.text(), timeoutPromise])
    assert.match(rawText, /收尾/)
    assert.match(rawText, /\[DONE\]/)
  } finally {
    if (timeoutTimer) clearTimeout(timeoutTimer)
    if (pendingResponse) pendingResponse.end()
  }
})
