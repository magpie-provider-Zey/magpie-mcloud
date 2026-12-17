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

const { noteAccountCooldown, resetAccountCooldowns } = await import("../src/cooldown.mjs")
const { resetAccountPacing } = await import("../src/pacing.mjs")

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

function delayMs(delayValue) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, delayValue))
}

test("参数：response_format json_object / json_schema 明确 400，不发上游", async () => {
  const chatCountBefore = fakeUpstream.chats().length
  const loader = await loaderFor(basicToken({ phone: "13500135041", secret: "paramjsonfmt01" }))
  for (const formatType of ["json_object", "json_schema"]) {
    const fetchResponse = await loader.fetch(
      `${loader.baseURL}/chat/completions`,
      chatInit({
        model: "huoshan_deepseek_v4_1_flash",
        stream: false,
        messages: [{ role: "user", content: "hi" }],
        response_format: formatType === "json_schema" ? { type: "json_schema", json_schema: { name: "x" } } : { type: "json_object" },
      }),
    )
    assert.equal(fetchResponse.status, 400, formatType)
    const responseBody = await fetchResponse.json()
    assert.equal(responseBody.error.code, "invalid_request")
    assert.match(responseBody.error.message, /response_format/)
    assert.match(responseBody.error.message, new RegExp(formatType))
  }
  assert.equal(fakeUpstream.chats().length, chatCountBefore, "不支持的 response_format 不能发往上游")
})

test("参数：非法类型与越界值明确 400，不发上游", async () => {
  const chatCountBefore = fakeUpstream.chats().length
  const loader = await loaderFor(basicToken({ phone: "13500135042", secret: "paraminvalid001" }))
  const invalidCases = [
    [{ temperature: 2.5 }, /temperature/],
    [{ temperature: "warm" }, /temperature/],
    [{ top_p: 1.2 }, /top_p/],
    [{ top_p: -0.1 }, /top_p/],
    [{ max_tokens: 0 }, /max_tokens/],
    [{ max_tokens: 1.5 }, /max_tokens/],
    [{ max_completion_tokens: -3 }, /max_completion_tokens/],
    [{ stop: 123 }, /stop/],
    [{ stop: [] }, /stop/],
    [{ stop: ["a", "b", "c", "d", "e"] }, /stop/],
    [{ response_format: "text" }, /response_format/],
    [{ response_format: {} }, /response_format/],
    [{ response_format: { type: "xml" } }, /response_format/],
  ]
  for (const [extraParams, expectedPattern] of invalidCases) {
    const fetchResponse = await loader.fetch(
      `${loader.baseURL}/chat/completions`,
      chatInit({
        model: "huoshan_deepseek_v4_1_flash",
        stream: false,
        messages: [{ role: "user", content: "hi" }],
        ...extraParams,
      }),
    )
    assert.equal(fetchResponse.status, 400, JSON.stringify(extraParams))
    const responseBody = await fetchResponse.json()
    assert.equal(responseBody.error.code, "invalid_request")
    assert.match(responseBody.error.message, expectedPattern)
  }
  assert.equal(fakeUpstream.chats().length, chatCountBefore, "非法参数不能发往上游")
})

test("参数：合法但上游不支持的参数被忽略，响应头列出（JSON 与 SSE）", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("好", { finishReason: "stop" }))
    responseObject.end()
  })
  const loader = await loaderFor(basicToken({ phone: "13500135043", secret: "paramignored001" }))
  const ignoredParams = {
    temperature: 0.7,
    top_p: 0.9,
    max_tokens: 256,
    max_completion_tokens: 128,
    stop: ["END"],
    response_format: { type: "text" },
  }
  const jsonResponse = await loader.fetch(
    `${loader.baseURL}/chat/completions`,
    chatInit({
      model: "huoshan_deepseek_v4_1_flash",
      stream: false,
      messages: [{ role: "user", content: "hi" }],
      ...ignoredParams,
    }),
  )
  assert.equal(jsonResponse.status, 200)
  const jsonIgnoredHeader = jsonResponse.headers.get("x-magpie-ignored-params")
  assert.equal(jsonIgnoredHeader, "max_tokens,max_completion_tokens,temperature,top_p,stop")
  assert.equal((await jsonResponse.json()).choices[0].message.content, "好")

  const streamResponse = await loader.fetch(
    `${loader.baseURL}/chat/completions`,
    chatInit({
      model: "huoshan_deepseek_v4_1_flash",
      stream: true,
      messages: [{ role: "user", content: "hi" }],
      ...ignoredParams,
    }),
  )
  assert.equal(streamResponse.status, 200)
  assert.equal(streamResponse.headers.get("x-magpie-ignored-params"), jsonIgnoredHeader)
  await streamResponse.text()

  const plainResponse = await loader.fetch(
    `${loader.baseURL}/chat/completions`,
    chatInit({
      model: "huoshan_deepseek_v4_1_flash",
      stream: false,
      messages: [{ role: "user", content: "hi" }],
      response_format: { type: "text" },
    }),
  )
  assert.equal(plainResponse.status, 200)
  assert.equal(plainResponse.headers.get("x-magpie-ignored-params"), null, "没有忽略参数时不写头")
  await plainResponse.text()
})

test("图片：response_format=url 直接返回签名地址不下载，非法值 400", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(
      `data: ${JSON.stringify({
        success: true,
        data: {
          flowResult: {
            modelType: "Seedream-5.0-flash",
            finishReason: "stop",
            fileList: [{ fileId: "f-url", category: "image", content: `${PUBLIC_ASSET_BASE}/img/red.png` }],
          },
        },
      })}\n\n`,
    )
    responseObject.end()
  })
  const loader = await loaderFor(basicToken({ phone: "13500135044", secret: "imageurlfmt001" }))
  const downloadCountBefore = fakeUpstream.requests.filter((requestRecord) => requestRecord.path === "/img/red.png").length
  const urlResponse = await loader.fetch(
    `${loader.baseURL}/images/generations`,
    chatInit({ prompt: "画一只猫", n: 1, response_format: "url", size: "1024x1024" }),
  )
  assert.equal(urlResponse.status, 200)
  assert.equal(urlResponse.headers.get("x-magpie-ignored-params"), "size")
  const urlBody = await urlResponse.json()
  assert.equal(urlBody.data.length, 1)
  assert.equal(urlBody.data[0].url, `${PUBLIC_ASSET_BASE}/img/red.png`)
  assert.equal(urlBody.data[0].b64_json, undefined)
  const downloadCountAfter = fakeUpstream.requests.filter((requestRecord) => requestRecord.path === "/img/red.png").length
  assert.equal(downloadCountAfter, downloadCountBefore, "response_format=url 不应下载图片")

  const chatCountBefore = fakeUpstream.chats().length
  const invalidResponse = await loader.fetch(
    `${loader.baseURL}/images/generations`,
    chatInit({ prompt: "画一只猫", response_format: "base64" }),
  )
  assert.equal(invalidResponse.status, 400)
  assert.match((await invalidResponse.json()).error.message, /response_format/)
  assert.equal(fakeUpstream.chats().length, chatCountBefore)
})

test("模型能力：temperature 声明为 false，与参数边界一致", () => {
  const cfg = {}
  pluginHooks.config(cfg)
  for (const modelRecord of Object.values(cfg.provider.mcloud.models)) {
    assert.equal(modelRecord.capabilities.temperature, false, modelRecord.id)
  }
})

test("环境变量：首包超时缩到 80ms 时上游挂起返回 504 upstream_timeout", async () => {
  const savedTimeout = process.env.MCLOUD_FIRST_PACKET_TIMEOUT_MS
  process.env.MCLOUD_FIRST_PACKET_TIMEOUT_MS = "80"
  let stalledTimer = null
  let stalledResponse = null
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    stalledResponse = responseObject
    stalledTimer = setTimeout(() => {
      if (responseObject.writableEnded) return
      responseObject.writeHead(200, { "content-type": "text/event-stream" })
      responseObject.write(frame("迟到", { finishReason: "stop" }))
      responseObject.end()
    }, 400)
  })
  try {
    const loader = await loaderFor(basicToken({ phone: "13500135045", secret: "envtimeoutfirst1" }))
    const startedAt = Date.now()
    const fetchResponse = await loader.fetch(
      `${loader.baseURL}/chat/completions`,
      chatInit({ model: "huoshan_deepseek_v4_1_flash", stream: false, messages: [{ role: "user", content: "hi" }] }),
    )
    assert.equal(fetchResponse.status, 504)
    assert.equal((await fetchResponse.json()).error.code, "upstream_timeout")
    assert.ok(Date.now() - startedAt < 350, "应按环境变量提前超时")
  } finally {
    if (stalledTimer) clearTimeout(stalledTimer)
    if (stalledResponse && !stalledResponse.writableEnded) stalledResponse.end()
    if (savedTimeout === undefined) delete process.env.MCLOUD_FIRST_PACKET_TIMEOUT_MS
    else process.env.MCLOUD_FIRST_PACKET_TIMEOUT_MS = savedTimeout
  }
})

test("环境变量：流空闲超时缩到 80ms 时静默长流返回 504 upstream_timeout", async () => {
  const savedIdle = process.env.MCLOUD_STREAM_IDLE_TIMEOUT_MS
  process.env.MCLOUD_STREAM_IDLE_TIMEOUT_MS = "80"
  let stalledResponse = null
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    stalledResponse = responseObject
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("开头"))
  })
  try {
    const loader = await loaderFor(basicToken({ phone: "13500135046", secret: "envtimeoutidle1" }))
    const startedAt = Date.now()
    const fetchResponse = await loader.fetch(
      `${loader.baseURL}/chat/completions`,
      chatInit({ model: "huoshan_deepseek_v4_1_flash", stream: false, messages: [{ role: "user", content: "hi" }] }),
    )
    assert.equal(fetchResponse.status, 504)
    assert.equal((await fetchResponse.json()).error.code, "upstream_timeout")
    assert.ok(Date.now() - startedAt < 350, "应按空闲超时环境变量提前失败")
  } finally {
    if (stalledResponse && !stalledResponse.writableEnded) stalledResponse.end()
    if (savedIdle === undefined) delete process.env.MCLOUD_STREAM_IDLE_TIMEOUT_MS
    else process.env.MCLOUD_STREAM_IDLE_TIMEOUT_MS = savedIdle
  }
})

test("冷却过期：冷却期内不发上游，到期后自动恢复", async () => {
  resetAccountCooldowns()
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("恢复了", { finishReason: "stop" }))
    responseObject.end()
  })
  const cooldownToken = basicToken({ phone: "13500135047", secret: "cooldownexpiry1" })
  const loader = await loaderFor(cooldownToken)
  const chatRequest = { model: "huoshan_deepseek_v4_1_flash", stream: false, messages: [{ role: "user", content: "hi" }] }
  noteAccountCooldown(cooldownToken, 40)
  const chatCountBefore = fakeUpstream.chats().length
  const blockedResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, chatInit(chatRequest))
  assert.equal(blockedResponse.status, 429)
  assert.equal((await blockedResponse.json()).error.code, "account_cooldown")
  assert.equal(fakeUpstream.chats().length, chatCountBefore, "冷却期内不能发上游")

  await delayMs(70)
  const recoveredResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, chatInit(chatRequest))
  assert.equal(recoveredResponse.status, 200)
  assert.equal((await recoveredResponse.json()).choices[0].message.content, "恢复了")
  assert.equal(fakeUpstream.chats().length, chatCountBefore + 1)
  resetAccountCooldowns()
})

test("流式：同一流中真实换模型，所有内容帧与末帧统一回显请求公开模型 id", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("前半", { modelType: "huoshan_deepseek_v4_1_flash" }))
    responseObject.write(frame("后半", { modelType: "blian_qwen38_flash", finishReason: "stop" }))
    responseObject.end()
  })
  const loader = await loaderFor(basicToken({ phone: "13500135048", secret: "streamswapmid01" }))
  const fetchResponse = await loader.fetch(
    `${loader.baseURL}/chat/completions`,
    chatInit({ model: "huoshan_deepseek_v4_1_flash", stream: true, messages: [{ role: "user", content: "hi" }] }),
  )
  const rawText = await fetchResponse.text()
  const sseEvents = parseSseEvents(rawText)
  const contentEvents = sseEvents.filter((eventItem) => eventItem.choices?.[0]?.delta?.content)
  assert.equal(contentEvents.length, 2)
  assert.equal(contentEvents[0].model, "deepseek-v4.1-flash-1017", "换模型前的帧回显请求公开 id")
  assert.equal(contentEvents[1].model, "deepseek-v4.1-flash-1017", "换模型后的帧仍回显请求公开 id")
  const finalUsageEvent = sseEvents.find(
    (eventItem) => Array.isArray(eventItem.choices) && eventItem.choices.length === 0 && eventItem.usage,
  )
  assert.equal(finalUsageEvent.model, "deepseek-v4.1-flash-1017")
  assert.ok(!rawText.includes("blian_qwen38_flash"), "响应不能泄漏换模型后的 raw id")
})

test("账号级节流接入：MCLOUD_REQUEST_INTERVAL_MS 开启后同账号请求按间隔起步", async () => {
  const savedInterval = process.env.MCLOUD_REQUEST_INTERVAL_MS
  const savedJitter = process.env.MCLOUD_REQUEST_JITTER_PCT
  process.env.MCLOUD_REQUEST_INTERVAL_MS = "60"
  process.env.MCLOUD_REQUEST_JITTER_PCT = "0"
  resetAccountPacing()
  const arrivalTimes = []
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    arrivalTimes.push(Date.now())
    setTimeout(() => {
      responseObject.writeHead(200, { "content-type": "text/event-stream" })
      responseObject.write(frame("好", { finishReason: "stop" }))
      responseObject.end()
    }, 5)
  })
  try {
    const loader = await loaderFor(basicToken({ phone: "13500135049", secret: "pacingplug00001" }))
    const responses = await Promise.all(
      Array.from({ length: 3 }, () =>
        loader.fetch(
          `${loader.baseURL}/chat/completions`,
          chatInit({ model: "huoshan_deepseek_v4_1_flash", stream: false, messages: [{ role: "user", content: "hi" }] }),
        ),
      ),
    )
    assert.ok(responses.every((responseItem) => responseItem.status === 200))
    await Promise.all(responses.map((responseItem) => responseItem.text()))
    assert.equal(arrivalTimes.length, 3)
    const sortedArrivalTimes = [...arrivalTimes].sort((leftTime, rightTime) => leftTime - rightTime)
    const firstGap = sortedArrivalTimes[1] - sortedArrivalTimes[0]
    const secondGap = sortedArrivalTimes[2] - sortedArrivalTimes[1]
    assert.ok(firstGap >= 35, `第一个间隔应接近 60ms，实际 ${firstGap}`)
    assert.ok(secondGap >= 35, `第二个间隔应接近 60ms，实际 ${secondGap}`)
  } finally {
    resetAccountPacing()
    if (savedInterval === undefined) delete process.env.MCLOUD_REQUEST_INTERVAL_MS
    else process.env.MCLOUD_REQUEST_INTERVAL_MS = savedInterval
    if (savedJitter === undefined) delete process.env.MCLOUD_REQUEST_JITTER_PCT
    else process.env.MCLOUD_REQUEST_JITTER_PCT = savedJitter
  }
})
