import { accountCacheKey } from "./account.mjs"
import { envInteger } from "./config.mjs"

export const DEFAULT_REQUEST_INTERVAL_MS = 0
export const DEFAULT_REQUEST_JITTER_PCT = 20
export const MAX_REQUEST_INTERVAL_MS = 10_000

export function configuredRequestIntervalMs(env = process.env) {
  return envInteger(env, "MCLOUD_REQUEST_INTERVAL_MS", DEFAULT_REQUEST_INTERVAL_MS, {
    min: 0,
    max: MAX_REQUEST_INTERVAL_MS,
  })
}

export function configuredRequestJitterPct(env = process.env) {
  return envInteger(env, "MCLOUD_REQUEST_JITTER_PCT", DEFAULT_REQUEST_JITTER_PCT, { min: 0, max: 100 })
}

const accountSlots = new Map()
const accountChains = new Map()

export function accountPacingKey(authorization) {
  return authorization ? accountCacheKey(authorization) : "anonymous"
}

export function resetAccountPacing() {
  accountSlots.clear()
  accountChains.clear()
}

function abortError() {
  return new DOMException("The operation was aborted", "AbortError")
}

function sleepWithAbort(delayMs, signal, sleep) {
  if (!signal) return sleep(delayMs)
  if (signal.aborted) return Promise.reject(signal.reason || abortError())
  return new Promise((resolveSleep, rejectSleep) => {
    let settledSleep = false
    const finishSleep = (failed, failureReason) => {
      if (settledSleep) return
      settledSleep = true
      signal.removeEventListener("abort", onAbort)
      if (failed) rejectSleep(failureReason)
      else resolveSleep()
    }
    const onAbort = () => finishSleep(true, signal.reason || abortError())
    signal.addEventListener("abort", onAbort, { once: true })
    Promise.resolve(sleep(delayMs)).then(
      () => finishSleep(false),
      (sleepError) => finishSleep(true, sleepError),
    )
  })
}

export async function waitForAccountRequestSlot(
  authorization,
  {
    signal,
    intervalMs = configuredRequestIntervalMs(),
    jitterPct = configuredRequestJitterPct(),
    now = Date.now,
    sleep = (delayMs) => new Promise((resolveSleep) => setTimeout(resolveSleep, delayMs)),
    random = Math.random,
  } = {},
) {
  if (signal?.aborted) throw signal.reason || abortError()
  const numericInterval = Number(intervalMs) > 0 ? Number(intervalMs) : 0
  if (numericInterval <= 0) return { waitedMs: 0, startAt: now() }

  const pacingKey = accountPacingKey(authorization)
  const previousChain = accountChains.get(pacingKey) || Promise.resolve()
  let releaseChain
  const currentChain = new Promise((resolveChain) => {
    releaseChain = resolveChain
  })
  const nextChain = previousChain.then(() => currentChain)
  accountChains.set(pacingKey, nextChain)
  await previousChain

  let previousStartAt
  let reservedStartAt
  try {
    const boundedJitterPct = Math.min(100, Math.max(0, Number(jitterPct) || 0))
    const randomValue = Math.min(1, Math.max(0, Number(random()) || 0))
    const jitterMs = Math.round(numericInterval * (boundedJitterPct / 100) * randomValue)
    previousStartAt = accountSlots.get(pacingKey)
    const earliestStartAt = (previousStartAt ?? -Infinity) + numericInterval + jitterMs
    reservedStartAt = Math.max(now(), earliestStartAt)
    accountSlots.set(pacingKey, reservedStartAt)
  } finally {
    releaseChain()
    if (accountChains.get(pacingKey) === nextChain) accountChains.delete(pacingKey)
  }

  const waitMs = Math.max(0, reservedStartAt - now())
  if (waitMs <= 0) return { waitedMs: 0, startAt: reservedStartAt }
  try {
    await sleepWithAbort(waitMs, signal, sleep)
  } catch (waitFailure) {
    if (accountSlots.get(pacingKey) === reservedStartAt) {
      if (previousStartAt === undefined) accountSlots.delete(pacingKey)
      else accountSlots.set(pacingKey, previousStartAt)
    }
    throw waitFailure
  }
  return { waitedMs: waitMs, startAt: reservedStartAt }
}
