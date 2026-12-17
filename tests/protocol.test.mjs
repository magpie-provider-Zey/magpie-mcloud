import assert from "node:assert/strict"
import test from "node:test"

import { appendDelta, classifyResponseText, parseFrame, readSse } from "../src/protocol.mjs"

const upstreamFrame = (outContent, extra = {}) =>
  JSON.stringify({ success: true, data: { flowResult: { outContent, ...extra }, sessionId: "s", dialogueId: "d" } })

test("正文帧与收尾帧", () => {
  assert.equal(parseFrame(upstreamFrame("你好")).text, "你好")
  assert.equal(parseFrame(upstreamFrame("你好")).done, false)
  assert.equal(parseFrame(upstreamFrame("", { finishReason: "stop" })).done, true)
})

test("失败帧带原文与上游码", () => {
  const parsedErrorFrame = parseFrame(JSON.stringify({ success: false, code: "10030301", message: "文本输入内容已超最大字符限制" }))
  assert.equal(parsedErrorFrame.code, "10030301")
  assert.match(parsedErrorFrame.error, /超最大字符限制/)
})

test("心跳、空行、[DONE]、非 JSON 行都不炸", () => {
  assert.equal(parseFrame("[DONE]").done, true)
  assert.equal(parseFrame("").skip, true)
  assert.equal(parseFrame(": keep-alive").text, ": keep-alive")
})

test("真实模型名从帧里读（请求体里没有模型字段）", () => {
  assert.equal(parseFrame(upstreamFrame("x", { modelType: "huoshan_glm_5_3" })).model, "huoshan_glm_5_3")
})

test("功能推荐卡片：正文与思考都空 + leadCopy", () => {
  const cardPayload = JSON.stringify({
    success: true,
    data: { outputCommand: { command: "036" }, leadCopy: { promptCopy: "为您推荐以下功能" }, flowResult: { outContent: "" } },
  })
  assert.equal(parseFrame(cardPayload).card, true)
})

test("带正文的 036 不算卡片", () => {
  const textPayload = JSON.stringify({
    success: true,
    data: { outputCommand: { command: "036" }, flowResult: { outContent: "图里是一只猫" } },
  })
  const parsedTextFrame = parseFrame(textPayload)
  assert.equal(parsedTextFrame.card, false)
  assert.equal(parsedTextFrame.text, "图里是一只猫")
})

test("errorMessage 保留上游原文，只忽略明确表示成功的内容", () => {
  assert.equal(parseFrame(upstreamFrame("x", { errorMessage: "请求成功" })).error, "")
  assert.equal(parseFrame(upstreamFrame("x", { errorMessage: "quota exceeded" })).error, "quota exceeded")
  assert.match(parseFrame(upstreamFrame("x", { errorMessage: "模型调用失败" })).error, /失败/)
})

test("增量拼接：上游每帧只带一小段，拼起来才是全文", () => {
  let accumulatedText = ""
  for (const chunkText of ["天空", "呈现", "蓝色"]) accumulatedText = appendDelta(accumulatedText, chunkText)
  assert.equal(accumulatedText, "天空呈现蓝色")
  assert.equal(appendDelta("已有", ""), "已有", "空帧不影响")
  assert.equal(appendDelta("已有", null), "已有")
})

test("readSse 跨包切帧、丢心跳", async () => {
  const textEncoder = new TextEncoder()
  const sseChunks = ['data: {"a":1}\n\ndata: {"b"', ':2}\n\n: ping\ndata: [DONE]\n\n']
  const responseBody = new ReadableStream({
    start(controller) {
      for (const chunkText of sseChunks) controller.enqueue(textEncoder.encode(chunkText))
      controller.close()
    },
  })
  const receivedPayloads = []
  await readSse(responseBody, (ssePayload) => receivedPayloads.push(ssePayload))
  assert.deepEqual(receivedPayloads, ['{"a":1}', '{"b":2}', "[DONE]"])
})

test("readSse：多行 data: 拼成一个 JSON 负载", async () => {
  const textEncoder = new TextEncoder()
  const responseBody = new ReadableStream({
    start(controller) {
      controller.enqueue(textEncoder.encode('data: {"a":\ndata: 1}\n\n'))
      controller.close()
    },
  })
  const receivedPayloads = []
  await readSse(responseBody, (ssePayload) => receivedPayloads.push(ssePayload))
  assert.equal(receivedPayloads.length, 1)
  assert.deepEqual(JSON.parse(receivedPayloads[0]), { a: 1 })
})

test("readSse：[DONE] 之后立刻停止并取消 reader，不等连接关闭", async () => {
  const textEncoder = new TextEncoder()
  let cancelCalled = false
  const responseBody = new ReadableStream({
    start(controller) {
      controller.enqueue(textEncoder.encode('data: [DONE]\n\ndata: {"after":1}\n\n'))
    },
    cancel() {
      cancelCalled = true
    },
  })
  const receivedPayloads = []
  await readSse(responseBody, (ssePayload) => receivedPayloads.push(ssePayload))
  assert.deepEqual(receivedPayloads, ["[DONE]"])
  assert.equal(cancelCalled, true)
})

test("readSse：回调返回 true（frame.done）后停止并取消 reader", async () => {
  const textEncoder = new TextEncoder()
  let cancelCalled = false
  const responseBody = new ReadableStream({
    start(controller) {
      controller.enqueue(textEncoder.encode('data: {"n":1}\n\ndata: {"n":2}\n\n'))
    },
    cancel() {
      cancelCalled = true
    },
  })
  const receivedPayloads = []
  await readSse(responseBody, (ssePayload) => {
    receivedPayloads.push(ssePayload)
    return ssePayload.includes('"n":1')
  })
  assert.deepEqual(receivedPayloads, ['{"n":1}'])
  assert.equal(cancelCalled, true)
})

test("readSse：空闲超时抛 504 TimeoutError 并取消 reader", async () => {
  const textEncoder = new TextEncoder()
  let cancelCalled = false
  const responseBody = new ReadableStream({
    start(controller) {
      controller.enqueue(textEncoder.encode('data: {"a":1}\n\n'))
    },
    cancel() {
      cancelCalled = true
    },
  })
  const caughtError = await readSse(responseBody, () => {}, { idleTimeoutMs: 30 }).then(
    () => null,
    (error) => error,
  )
  assert.equal(caughtError?.name, "TimeoutError")
  assert.equal(caughtError?.status, 504)
  assert.match(caughtError?.message, /没有新数据/)
  assert.equal(cancelCalled, true)
})

test("readSse：无尾换行的纯文本只回调一次，文本不翻倍", async () => {
  const textEncoder = new TextEncoder()
  const responseBody = new ReadableStream({
    start(controller) {
      controller.enqueue(textEncoder.encode("直接回答"))
      controller.close()
    },
  })
  const receivedPayloads = []
  await readSse(responseBody, (ssePayload) => receivedPayloads.push(ssePayload))
  assert.deepEqual(receivedPayloads, ["直接回答"])
})

test("readSse：无尾换行的 JSON 与 data: SSE 负载各只回调一次", async () => {
  const textEncoder = new TextEncoder()
  const payloadText = JSON.stringify({ success: true, data: { flowResult: { outContent: "一次" } } })
  const bodyOfText = (rawText) =>
    new ReadableStream({
      start(controller) {
        controller.enqueue(textEncoder.encode(rawText))
        controller.close()
      },
    })
  for (const rawText of [payloadText, `data: ${payloadText}`]) {
    const receivedPayloads = []
    await readSse(bodyOfText(rawText), (ssePayload) => receivedPayloads.push(ssePayload))
    assert.deepEqual(receivedPayloads, [payloadText], rawText)
  }
})

test("classifyResponseText：区分 SSE、JSON 与 data:/: 开头纯文本", () => {
  const payloadText = JSON.stringify({ success: true, data: { flowResult: { outContent: "一次" } } })
  assert.equal(classifyResponseText(`data: ${payloadText}`), "sse")
  assert.equal(classifyResponseText("data: [DONE]"), "sse")
  assert.equal(classifyResponseText(payloadText), "json")
  assert.equal(classifyResponseText("data: 普通文本"), "plain")
  assert.equal(classifyResponseText(": 普通文本"), "plain")
  assert.equal(classifyResponseText("普通文本"), "plain")
  assert.equal(classifyResponseText(""), "empty")
})

test("readSse：首包超时先触发，不等空闲超时", async () => {
  let cancelCalled = false
  const silentBody = new ReadableStream({
    cancel() {
      cancelCalled = true
    },
  })
  const startAt = Date.now()
  const caughtError = await readSse(silentBody, () => {}, { firstPacketTimeoutMs: 30, idleTimeoutMs: 5_000 }).then(
    () => null,
    (error) => error,
  )
  const elapsedMs = Date.now() - startAt
  assert.equal(caughtError?.name, "TimeoutError")
  assert.ok(elapsedMs < 500, `首包超时应很快触发，实际 ${elapsedMs}ms`)
  assert.match(caughtError?.message, /没有新数据/)
  assert.equal(cancelCalled, true)
})
