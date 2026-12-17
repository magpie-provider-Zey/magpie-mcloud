import assert from "node:assert/strict"
import test from "node:test"

import {
  DEFAULT_REQUEST_INTERVAL_MS,
  DEFAULT_REQUEST_JITTER_PCT,
  configuredRequestIntervalMs,
  configuredRequestJitterPct,
  resetAccountPacing,
  waitForAccountRequestSlot,
} from "../src/pacing.mjs"

test("节流环境变量：默认间隔 0（关闭）与抖动 20%，非法值回落默认", () => {
  assert.equal(DEFAULT_REQUEST_INTERVAL_MS, 0)
  assert.equal(DEFAULT_REQUEST_JITTER_PCT, 20)
  assert.equal(configuredRequestIntervalMs({}), 0)
  assert.equal(configuredRequestJitterPct({}), 20)
  assert.equal(configuredRequestIntervalMs({ MCLOUD_REQUEST_INTERVAL_MS: "300" }), 300)
  assert.equal(configuredRequestJitterPct({ MCLOUD_REQUEST_JITTER_PCT: "0" }), 0)
  assert.equal(configuredRequestIntervalMs({ MCLOUD_REQUEST_INTERVAL_MS: "-1" }), 0)
  assert.equal(configuredRequestIntervalMs({ MCLOUD_REQUEST_INTERVAL_MS: "999999" }), 0)
  assert.equal(configuredRequestJitterPct({ MCLOUD_REQUEST_JITTER_PCT: "150" }), 20)
  assert.equal(configuredRequestJitterPct({ MCLOUD_REQUEST_JITTER_PCT: "abc" }), 20)
})

test("账号级节流：间隔为 0 时直接放行，不调用 sleep", async () => {
  resetAccountPacing()
  let sleepCalls = 0
  const result = await waitForAccountRequestSlot("Basic pacing-zero", {
    intervalMs: 0,
    sleep: async () => {
      sleepCalls += 1
    },
  })
  assert.equal(result.waitedMs, 0)
  assert.equal(sleepCalls, 0)
})

test("账号级节流：同账号按最小间隔加抖动排队，不同账号互不等待", async () => {
  resetAccountPacing()
  let currentTime = 1_000
  const sleepCalls = []
  const fakeNow = () => currentTime
  const fakeSleep = async (delayMs) => {
    sleepCalls.push(delayMs)
    currentTime += delayMs
  }
  const options = { intervalMs: 100, jitterPct: 20, random: () => 0.5, now: fakeNow, sleep: fakeSleep }
  const first = await waitForAccountRequestSlot("Basic pacing-account-a", options)
  const second = await waitForAccountRequestSlot("Basic pacing-account-a", options)
  const third = await waitForAccountRequestSlot("Basic pacing-account-a", options)
  const otherAccount = await waitForAccountRequestSlot("Basic pacing-account-b", options)
  assert.equal(first.waitedMs, 0)
  assert.equal(second.waitedMs, 110)
  assert.equal(third.waitedMs, 110)
  assert.equal(otherAccount.waitedMs, 0)
  assert.deepEqual(sleepCalls, [110, 110])
  resetAccountPacing()
})

test("账号级节流：抖动比例 0 与 100% 的边界", async () => {
  resetAccountPacing()
  let currentTime = 0
  const fakeNow = () => currentTime
  const fakeSleep = async (delayMs) => {
    currentTime += delayMs
  }
  const noJitterOptions = { intervalMs: 100, jitterPct: 0, random: () => 1, now: fakeNow, sleep: fakeSleep }
  await waitForAccountRequestSlot("Basic pacing-jitter-zero", noJitterOptions)
  const noJitterSecond = await waitForAccountRequestSlot("Basic pacing-jitter-zero", noJitterOptions)
  assert.equal(noJitterSecond.waitedMs, 100)

  resetAccountPacing()
  currentTime = 0
  const fullJitterOptions = { intervalMs: 100, jitterPct: 100, random: () => 1, now: fakeNow, sleep: fakeSleep }
  await waitForAccountRequestSlot("Basic pacing-jitter-full", fullJitterOptions)
  const fullJitterSecond = await waitForAccountRequestSlot("Basic pacing-jitter-full", fullJitterOptions)
  assert.equal(fullJitterSecond.waitedMs, 200)
  resetAccountPacing()
})

test("账号级节流：等待期间取消立即拒绝并回滚槽位，已取消的 signal 立即拒绝", async () => {
  resetAccountPacing()
  const authorization = "Basic pacing-abort-account"
  await waitForAccountRequestSlot(authorization, { intervalMs: 20, jitterPct: 0, random: () => 0 })
  const abortController = new AbortController()
  const waitingPromise = waitForAccountRequestSlot(authorization, {
    intervalMs: 500,
    jitterPct: 0,
    random: () => 0,
    signal: abortController.signal,
  })
  setTimeout(() => abortController.abort(new DOMException("stop pacing", "AbortError")), 20)
  const startedAt = Date.now()
  await assert.rejects(
    waitingPromise,
    (pacingError) => pacingError?.name === "AbortError" || /stop pacing/.test(String(pacingError?.message)),
  )
  assert.ok(Date.now() - startedAt < 400, "取消后应立刻返回")
  const afterAbort = await waitForAccountRequestSlot(authorization, { intervalMs: 20, jitterPct: 0, random: () => 0 })
  assert.ok(afterAbort.waitedMs < 100, `中止请求不应占住槽位，实际等待 ${afterAbort.waitedMs}`)

  const alreadyAborted = new AbortController()
  alreadyAborted.abort(new DOMException("already aborted", "AbortError"))
  await assert.rejects(
    () => waitForAccountRequestSlot(authorization, { intervalMs: 50, signal: alreadyAborted.signal }),
    (abortError) => abortError?.name === "AbortError",
  )
  resetAccountPacing()
})
