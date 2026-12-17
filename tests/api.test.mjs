import assert from "node:assert/strict"
import test from "node:test"

process.env.MCLOUD_AI_BASE = "https://ai.test.invalid"
process.env.MCLOUD_USER_BASE = "https://user.test.invalid"

const apiModule = await import("../src/api.mjs")
const {
  DEFAULT_FIRST_PACKET_TIMEOUT_MS,
  DEFAULT_JSON_TIMEOUT_MS,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  UpstreamError,
  configuredFirstPacketTimeoutMs,
  configuredStreamIdleTimeoutMs,
  postChat,
  postJson,
  requestSignalWithTimeout,
} = apiModule

function hangingFetch(_url, init) {
  return new Promise((_resolve, reject) => {
    if (!init?.signal) return
    if (init.signal.aborted) return reject(init.signal.reason)
    init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true })
  })
}

test("默认超时常量：JSON 30 秒、首包 60 秒、流式空闲 120 秒，不再有 300 秒整请求上限", () => {
  assert.equal(DEFAULT_JSON_TIMEOUT_MS, 30_000)
  assert.equal(DEFAULT_FIRST_PACKET_TIMEOUT_MS, 60_000)
  assert.equal(DEFAULT_STREAM_IDLE_TIMEOUT_MS, 120_000)
  assert.equal(apiModule.DEFAULT_STREAM_TIMEOUT_MS, undefined)
})

test("超时环境变量：合法值覆盖默认，空值/非数字/越界回落默认", () => {
  assert.equal(configuredFirstPacketTimeoutMs({}), 60_000)
  assert.equal(configuredStreamIdleTimeoutMs({}), 120_000)
  assert.equal(configuredFirstPacketTimeoutMs({ MCLOUD_FIRST_PACKET_TIMEOUT_MS: "1500" }), 1500)
  assert.equal(configuredStreamIdleTimeoutMs({ MCLOUD_STREAM_IDLE_TIMEOUT_MS: "2500" }), 2500)
  assert.equal(configuredFirstPacketTimeoutMs({ MCLOUD_FIRST_PACKET_TIMEOUT_MS: "abc" }), 60_000)
  assert.equal(configuredFirstPacketTimeoutMs({ MCLOUD_FIRST_PACKET_TIMEOUT_MS: "0" }), 60_000)
  assert.equal(configuredFirstPacketTimeoutMs({ MCLOUD_FIRST_PACKET_TIMEOUT_MS: "-5" }), 60_000)
  assert.equal(configuredStreamIdleTimeoutMs({ MCLOUD_STREAM_IDLE_TIMEOUT_MS: "999999999" }), 120_000)
})

test("postJson：上游挂起时按 timeoutMs 超时中止", async () => {
  await assert.rejects(
    () => postJson("https://json.test.invalid/any", { authorization: "Basic x", body: {}, fetchImpl: hangingFetch, timeoutMs: 25 }),
    (caughtError) => caughtError?.name === "TimeoutError",
  )
})

test("postChat：上游挂起时按 timeoutMs 首包超时中止", async () => {
  await assert.rejects(
    () => postChat({ authorization: "Basic x", userId: "u-1", dialogue: "你好", fetchImpl: hangingFetch, timeoutMs: 25 }),
    (caughtError) => caughtError?.name === "TimeoutError",
  )
})

test("postChat：响应头到达后清除首包定时器，慢流不会被首包超时掐断", async () => {
  const textEncoder = new TextEncoder()
  let capturedRequestSignal = null
  const slowBodyFetch = (_url, init) => {
    capturedRequestSignal = init?.signal || null
    const slowResponseBody = new ReadableStream({
      start(controller) {
        setTimeout(() => {
          controller.enqueue(textEncoder.encode("late-body"))
          controller.close()
        }, 60)
      },
    })
    return Promise.resolve(new Response(slowResponseBody, { status: 200, headers: { "content-type": "text/event-stream" } }))
  }
  const { res } = await postChat({
    authorization: "Basic x",
    userId: "u-1",
    dialogue: "你好",
    fetchImpl: slowBodyFetch,
    timeoutMs: 20,
  })
  await new Promise((resolveTimer) => setTimeout(resolveTimer, 80))
  assert.equal(capturedRequestSignal?.aborted, false, "首包超时不应变成整请求上限")
  assert.equal(await res.text(), "late-body")
})

test("外层 signal 与外层 abort 仍然生效，不能被默认超时吞掉", async () => {
  const abortController = new AbortController()
  const requestSignal = requestSignalWithTimeout(abortController.signal, 10_000)
  assert.equal(requestSignal.aborted, false)
  abortController.abort()
  assert.equal(requestSignal.aborted, true)
  const timeoutError = await postJson("https://json.test.invalid/any", {
    authorization: "Basic x",
    body: {},
    fetchImpl: hangingFetch,
    signal: abortController.signal,
    timeoutMs: 10_000,
  }).then(
    () => null,
    (caughtError) => caughtError,
  )
  assert.equal(timeoutError?.name, "AbortError")
})

test("timeoutMs 关闭时直接返回原 signal", () => {
  assert.equal(requestSignalWithTimeout(undefined, 0), undefined)
  const abortController = new AbortController()
  assert.equal(requestSignalWithTimeout(abortController.signal, 0), abortController.signal)
})

test("postJson 失败：UpstreamError 保留响应头并脱敏 message/body", async () => {
  const secretText = "Bearer abcdef1234567890"
  const failingFetch = () =>
    Promise.resolve(
      new Response(JSON.stringify({ success: false, code: "01000002", message: `鉴权失败 ${secretText}` }), {
        status: 406,
        headers: { "content-type": "application/json", "retry-after": "2", "x-ratelimit-remaining": "0" },
      }),
    )
  const caughtError = await postJson("https://json.test.invalid/any", {
    authorization: "Basic x",
    body: {},
    fetchImpl: failingFetch,
  }).then(
    () => null,
    (error) => error,
  )
  assert.ok(caughtError instanceof UpstreamError)
  assert.equal(caughtError.status, 406)
  assert.equal(caughtError.code, "01000002")
  assert.equal(caughtError.headers.get("retry-after"), "2")
  assert.equal(caughtError.headers.get("x-ratelimit-remaining"), "0")
  assert.ok(!caughtError.message.includes("abcdef1234567890"))
  assert.ok(!caughtError.body.includes("abcdef1234567890"))
  assert.match(caughtError.message, /\[REDACTED\]/)
})
