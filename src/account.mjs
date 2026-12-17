import crypto from "node:crypto"

import { UpstreamError, fetchUserId, getAccountConfig, getAgentList, switchModel } from "./api.mjs"
import { booleanFieldOf, isModelExplicitlyDisabled, isVerifiedImageModel, modelRequestMatches } from "./models.mjs"

const CACHE_TTL_MS = 5 * 60_000
const HIGHEST_CACHE_ENTRIES = 200
const AUTH_FAILURE_SET = new Set(["01000002", "01000005"])

const userIdCache = new Map()
const configCache = new Map()
const lastModelType = new Map()
const userIdLastGood = new Map()
const configLastGood = new Map()
const inflightFlights = new Map()
const modelStates = new Map()

export const accountCacheMaps = Object.freeze({
  userIdCache,
  configCache,
  lastModelType,
  userIdLastGood,
  configLastGood,
})

export function accountCacheKey(authorization) {
  return crypto.createHash("sha256").update(String(authorization ?? "")).digest("hex").slice(0, 16)
}

const cacheKeyOf = accountCacheKey

export function resetAccountCaches() {
  userIdCache.clear()
  configCache.clear()
  lastModelType.clear()
  userIdLastGood.clear()
  configLastGood.clear()
  inflightFlights.clear()
  modelStates.clear()
}

function storeCacheRecord(cacheMap, cacheKey, cacheValue) {
  if (!cacheMap.has(cacheKey) && cacheMap.size >= HIGHEST_CACHE_ENTRIES) {
    const oldestKey = cacheMap.keys().next().value
    if (oldestKey !== undefined) cacheMap.delete(oldestKey)
  }
  cacheMap.set(cacheKey, { cachedAt: Date.now(), value: cacheValue })
}

function recallCacheRecord(cacheMap, cacheKey) {
  const cacheRecord = cacheMap.get(cacheKey)
  if (!cacheRecord) return undefined
  if (Date.now() - cacheRecord.cachedAt >= CACHE_TTL_MS) {
    cacheMap.delete(cacheKey)
    return undefined
  }
  return cacheRecord.value
}

function recallLastGood(cacheMap, cacheKey) {
  const lastGoodRecord = cacheMap.get(cacheKey)
  return lastGoodRecord ? lastGoodRecord.value : undefined
}

function isAbortFailure(error, signal) {
  return Boolean(signal?.aborted) || error?.name === "AbortError"
}

function attachModelListMetadata(models, { disabledModels = [], disabledImageModels = [] } = {}) {
  const normalizedDisabledModels = [
    ...new Set(disabledModels.map((disabledValue) => String(disabledValue ?? "").trim()).filter(Boolean)),
  ]
  if (normalizedDisabledModels.length) {
    Object.defineProperty(models, "disabledModels", {
      value: normalizedDisabledModels,
      enumerable: false,
      configurable: true,
    })
  }
  const normalizedDisabledImageModels = [
    ...new Set(disabledImageModels.map((disabledValue) => String(disabledValue ?? "").trim()).filter(Boolean)),
  ]
  if (normalizedDisabledImageModels.length) {
    Object.defineProperty(models, "disabledImageModels", {
      value: normalizedDisabledImageModels,
      enumerable: false,
      configurable: true,
    })
  }
  return models
}

function markFailureDisabled(failure, { allModelsDisabled = false, disabledModels = [], disabledImageModels = [] } = {}) {
  if (!failure || typeof failure !== "object") return failure
  if (allModelsDisabled) {
    Object.defineProperty(failure, "allModelsDisabled", {
      value: true,
      enumerable: false,
      configurable: true,
    })
  }
  for (const [fieldName, fieldValues] of [
    ["disabledModels", disabledModels],
    ["disabledImageModels", disabledImageModels],
  ]) {
    const normalizedValues = [...new Set(fieldValues.map((fieldValue) => String(fieldValue ?? "").trim()).filter(Boolean))]
    if (!normalizedValues.length) continue
    Object.defineProperty(failure, fieldName, {
      value: normalizedValues,
      enumerable: false,
      configurable: true,
    })
  }
  return failure
}

function isModelDisabledBy(modelItem, disabledModels = []) {
  if (!modelItem || !Array.isArray(disabledModels) || !disabledModels.length) return false
  const modelCode = String(modelItem.code ?? "").trim()
  if (!modelCode) return false
  return disabledModels.some(
    (disabledModel) =>
      String(disabledModel ?? "").trim().toLowerCase() === modelCode.toLowerCase() ||
      modelRequestMatches({ code: disabledModel, kind: modelItem.kind || "chat" }, modelCode),
  )
}

export function isCredentialFailure(error) {
  const status = Number(error?.status) || 0
  const errorCode = String(error?.code ?? "")
  const errorMessage = String(error?.message ?? "")
  return (
    status === 401 ||
    status === 406 ||
    AUTH_FAILURE_SET.has(errorCode) ||
    /鉴权失败|认证失败|未授权|重新登录/.test(errorMessage)
  )
}

function runSharedFlight(cacheKey, flightKind, startTask, signal) {
  if (signal?.aborted) return Promise.reject(signal.reason || new DOMException("The operation was aborted", "AbortError"))
  const flightKey = `${flightKind}:${cacheKey}`
  let flight = inflightFlights.get(flightKey)
  if (!flight) {
    const flightController = new AbortController()
    const flightPromise = Promise.resolve().then(() => startTask(flightController.signal))
    flight = { flightController, flightPromise, waiters: 0, settled: false }
    inflightFlights.set(flightKey, flight)
    flightPromise.then(
      () => {
        flight.settled = true
      },
      () => {
        flight.settled = true
      },
    )
    flightPromise
      .catch(() => {})
      .finally(() => {
        if (inflightFlights.get(flightKey) === flight) inflightFlights.delete(flightKey)
      })
  }
  flight.waiters += 1
  let waiterFinished = false
  const finishWaiter = () => {
    if (waiterFinished) return
    waiterFinished = true
    flight.waiters -= 1
    if (flight.waiters <= 0 && !flight.settled) {
      flight.flightController.abort(new DOMException("所有等待者都已取消", "AbortError"))
    }
  }
  if (!signal) return flight.flightPromise.finally(finishWaiter)
  if (signal.aborted) {
    finishWaiter()
    return Promise.reject(signal.reason || new DOMException("The operation was aborted", "AbortError"))
  }
  return new Promise((resolveWait, rejectWait) => {
    const onAbort = () => {
      finishWaiter()
      rejectWait(signal.reason || new DOMException("The operation was aborted", "AbortError"))
    }
    signal.addEventListener("abort", onAbort, { once: true })
    flight.flightPromise.then(
      (result) => {
        signal.removeEventListener("abort", onAbort)
        finishWaiter()
        resolveWait(result)
      },
      (failure) => {
        signal.removeEventListener("abort", onAbort)
        finishWaiter()
        rejectWait(failure)
      },
    )
  })
}

function stateOf(cacheKey) {
  let modelState = modelStates.get(cacheKey)
  if (!modelState) {
    modelState = { currentModel: "", activeCount: 0, drainWaiters: [], decisionLock: Promise.resolve() }
    modelStates.set(cacheKey, modelState)
  }
  return modelState
}

function currentModelFor(cacheKey) {
  const modelState = stateOf(cacheKey)
  if (modelState.currentModel) return modelState.currentModel
  const cachedModel = recallCacheRecord(lastModelType, cacheKey)
  if (cachedModel) {
    modelState.currentModel = cachedModel
    return cachedModel
  }
  return ""
}

async function withDecisionLock(modelState, task) {
  const previousLock = modelState.decisionLock
  let releaseLock
  modelState.decisionLock = new Promise((resolveLock) => {
    releaseLock = resolveLock
  })
  await previousLock
  try {
    return await task()
  } finally {
    releaseLock()
  }
}

function waitForDrain(modelState, signal) {
  return new Promise((resolveDrain, rejectDrain) => {
    let settledDrain = false
    let drainWaiter = null
    const cleanupDrain = () => {
      const waiterIndex = modelState.drainWaiters.indexOf(drainWaiter)
      if (waiterIndex >= 0) modelState.drainWaiters.splice(waiterIndex, 1)
      signal?.removeEventListener?.("abort", onAbort)
    }
    drainWaiter = () => {
      if (settledDrain) return
      settledDrain = true
      cleanupDrain()
      resolveDrain()
    }
    const onAbort = () => {
      if (settledDrain) return
      settledDrain = true
      cleanupDrain()
      rejectDrain(signal.reason || new DOMException("The operation was aborted", "AbortError"))
    }
    modelState.drainWaiters.push(drainWaiter)
    if (!signal) return
    if (signal.aborted) {
      onAbort()
      return
    }
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

export async function ensureUserId({ authorization, fetchImpl = fetch, signal } = {}) {
  const cacheKey = cacheKeyOf(authorization)
  const cachedUserId = recallCacheRecord(userIdCache, cacheKey)
  if (cachedUserId !== undefined) return cachedUserId
  try {
    return await runSharedFlight(
      cacheKey,
      "userId",
      async (flightSignal) => {
        const userId = await fetchUserId({ authorization, fetchImpl, signal: flightSignal })
        storeCacheRecord(userIdCache, cacheKey, userId)
        storeCacheRecord(userIdLastGood, cacheKey, userId)
        return userId
      },
      signal,
    )
  } catch (fetchFailure) {
    if (isAbortFailure(fetchFailure, signal) || isCredentialFailure(fetchFailure)) throw fetchFailure
    const lastGoodUserId = recallLastGood(userIdLastGood, cacheKey)
    if (typeof lastGoodUserId === "string" && lastGoodUserId) return lastGoodUserId
    throw fetchFailure
  }
}

export async function ensureModel({ authorization, modelType, fetchImpl = fetch, signal } = {}) {
  if (!modelType) return
  const cacheKey = cacheKeyOf(authorization)
  if (recallCacheRecord(lastModelType, cacheKey) === modelType) {
    const existingState = modelStates.get(cacheKey)
    if (existingState) existingState.currentModel = modelType
    return
  }
  const userId = await ensureUserId({ authorization, fetchImpl, signal })
  await switchModel({ authorization, userId, modelType, fetchImpl, signal })
  storeCacheRecord(lastModelType, cacheKey, modelType)
  const modelState = modelStates.get(cacheKey)
  if (modelState) modelState.currentModel = modelType
  configCache.delete(cacheKey)
}

export async function accountModels({ authorization, fetchImpl = fetch, signal } = {}) {
  const cacheKey = cacheKeyOf(authorization)
  const cachedModels = recallCacheRecord(configCache, cacheKey)
  if (cachedModels) return cachedModels
  try {
    return await runSharedFlight(
      cacheKey,
      "models",
      async (flightSignal) => {
        const freshCached = recallCacheRecord(configCache, cacheKey)
        if (freshCached) return freshCached
        const userId = await ensureUserId({ authorization, fetchImpl, signal: flightSignal })
        const [agentResult, configResult] = await Promise.allSettled([
          getAgentList({ authorization, userId, fetchImpl, signal: flightSignal }),
          getAccountConfig({ authorization, userId, fetchImpl, signal: flightSignal }),
        ])
        const agentCatalog = agentResult.status === "fulfilled" ? agentResult.value : null
        const accountConfig = configResult.status === "fulfilled" ? configResult.value : null
        const agentModelList = Array.isArray(agentCatalog?.modelList) ? agentCatalog.modelList : []
        const configModelList = Array.isArray(accountConfig?.modelList) ? accountConfig.modelList : []
        const mapChatModels = (modelList) => {
          const mappedModels = []
          const disabledChatCodes = []
          for (const modelItem of modelList) {
            const modelCode = String(modelItem.modelCode || modelItem.modelType || modelItem.code || "").trim()
            if (isModelExplicitlyDisabled(modelItem)) {
              if (modelCode) disabledChatCodes.push(modelCode)
              continue
            }
            if (!modelCode) continue
            const paidValue = booleanFieldOf(modelItem, "paid")
            mappedModels.push({
              code: modelCode,
              name: String(modelItem.description || modelItem.name || "").trim(),
              kind: "chat",
              thinking: modelItem.enableSetThinking !== false,
              search: modelItem.enableNetworkSearch !== false,
              current: modelItem.defaultMode === 1,
              rate: modelItem.tokenRatio,
              context: modelItem.maxInputLength,
              output:
                modelItem.maxOutputLength ??
                modelItem.maxOutputTokens ??
                modelItem.max_tokens ??
                modelItem.maxTokens,
              ...(paidValue === undefined ? {} : { paid: paidValue }),
              ...(typeof modelItem.tag === "string" && modelItem.tag.trim() ? { tag: modelItem.tag.trim() } : {}),
            })
          }
          return { mappedModels, disabledChatCodes }
        }
        const agentChatMapping = mapChatModels(agentModelList)
        let chatMapping = agentModelList.length ? agentChatMapping : mapChatModels(configModelList)
        if (!chatMapping.mappedModels.length && agentModelList.length && configModelList.length) {
          const fallbackChatMapping = mapChatModels(configModelList)
          const mergedDisabledChatCodes = [
            ...new Set([...agentChatMapping.disabledChatCodes, ...fallbackChatMapping.disabledChatCodes]),
          ]
          chatMapping = {
            mappedModels: fallbackChatMapping.mappedModels.filter(
              (fallbackModel) => !isModelDisabledBy(fallbackModel, mergedDisabledChatCodes),
            ),
            disabledChatCodes: mergedDisabledChatCodes,
          }
        }
        const chatModels = chatMapping.mappedModels
        const rawImageModels = Array.isArray(accountConfig?.imageModelInfoList) ? accountConfig.imageModelInfoList : []
        const disabledImageCodes = []
        const enabledImageCodeSet = new Set()
        const imageModels = rawImageModels
          .filter((modelItem) => {
            const imageCode = String(modelItem?.modelCode || "").trim()
            if (!imageCode || !isVerifiedImageModel(imageCode)) return false
            if (isModelExplicitlyDisabled(modelItem)) {
              disabledImageCodes.push(imageCode)
              return false
            }
            enabledImageCodeSet.add(imageCode.toLowerCase())
            return true
          })
          .map((modelItem) => {
            const paidValue = booleanFieldOf(modelItem, "paid")
            return {
              code: String(modelItem.modelCode || "").trim(),
              name: String(modelItem.modelName || modelItem.modelCode || "").trim(),
              kind: "image",
              ...(paidValue === undefined ? {} : { paid: paidValue }),
              ...(typeof modelItem.tag === "string" && modelItem.tag.trim() ? { tag: modelItem.tag.trim() } : {}),
            }
          })
        const blockedImageModels = [...new Set(disabledImageCodes)].filter(
          (disabledImageCode) => !enabledImageCodeSet.has(disabledImageCode.toLowerCase()),
        )
        const explicitDisabledModels = [...new Set([...chatMapping.disabledChatCodes, ...blockedImageModels])]
        const models = [...chatModels, ...imageModels]

        if (!models.length) {
          const failureReasons = [agentResult, configResult]
            .filter((settledResult) => settledResult.status === "rejected")
            .map((settledResult) => settledResult.reason)
          const credentialFailure = failureReasons.find((failureReason) => isCredentialFailure(failureReason))
          const allModelsDisabled = failureReasons.length === 0 && explicitDisabledModels.length > 0
          const failureToThrow =
            credentialFailure ||
            failureReasons[0] ||
            new UpstreamError(allModelsDisabled ? "账号没有可用模型：当前账号禁用了全部模型" : "账号没有可用模型", {
              status: allModelsDisabled ? 403 : 502,
            })
          markFailureDisabled(failureToThrow, {
            allModelsDisabled,
            disabledModels: explicitDisabledModels,
            disabledImageModels: blockedImageModels,
          })
          throw failureToThrow
        }

        const currentModel = chatModels.find((modelItem) => modelItem.current)
        if (currentModel) {
          storeCacheRecord(lastModelType, cacheKey, currentModel.code)
          const modelState = modelStates.get(cacheKey)
          if (modelState && modelState.activeCount === 0) modelState.currentModel = currentModel.code
        }

        attachModelListMetadata(models, {
          disabledModels: explicitDisabledModels,
          disabledImageModels: blockedImageModels,
        })
        storeCacheRecord(configCache, cacheKey, models)
        storeCacheRecord(configLastGood, cacheKey, models)
        return models
      },
      signal,
    )
  } catch (fetchFailure) {
    if (isAbortFailure(fetchFailure, signal) || isCredentialFailure(fetchFailure)) throw fetchFailure
    if (fetchFailure?.allModelsDisabled) {
      configLastGood.delete(cacheKey)
      throw fetchFailure
    }
    const lastGoodModels = recallLastGood(configLastGood, cacheKey)
    if (Array.isArray(lastGoodModels) && lastGoodModels.length) {
      const freshDisabledModels = Array.isArray(fetchFailure?.disabledModels) ? fetchFailure.disabledModels : []
      const freshDisabledImageModels = Array.isArray(fetchFailure?.disabledImageModels)
        ? fetchFailure.disabledImageModels
        : []
      const lastGoodDisabledModels = Array.isArray(lastGoodModels.disabledModels) ? lastGoodModels.disabledModels : []
      const lastGoodDisabledImageModels = Array.isArray(lastGoodModels.disabledImageModels)
        ? lastGoodModels.disabledImageModels
        : []
      const mergedDisabledModels = [...new Set([...freshDisabledModels, ...freshDisabledImageModels, ...lastGoodDisabledModels])]
      const mergedDisabledImageModels = [...new Set([...freshDisabledImageModels, ...lastGoodDisabledImageModels])]
      const staleModels = lastGoodModels.filter(
        (lastGoodModel) => !isModelDisabledBy(lastGoodModel, mergedDisabledModels),
      )
      if (!staleModels.length) {
        configLastGood.delete(cacheKey)
        const disabledFailure = new UpstreamError("账号没有可用模型：当前账号禁用了全部模型", { status: 403 })
        markFailureDisabled(disabledFailure, {
          allModelsDisabled: true,
          disabledModels: mergedDisabledModels,
          disabledImageModels: mergedDisabledImageModels,
        })
        throw disabledFailure
      }
      staleModels.stale = true
      attachModelListMetadata(staleModels, {
        disabledModels: mergedDisabledModels,
        disabledImageModels: mergedDisabledImageModels,
      })
      storeCacheRecord(configLastGood, cacheKey, staleModels)
      return staleModels
    }
    throw fetchFailure
  }
}

export async function resolveModelType({ authorization, modelId, fetchImpl = fetch, signal } = {}) {
  if (!modelId) return ""
  const models = await accountModels({ authorization, fetchImpl, signal })
  const matchingModel = models.find(
    (modelItem) => modelItem.kind === "chat" && modelRequestMatches(modelItem, modelId),
  )
  return matchingModel ? matchingModel.code : ""
}

const accountQueues = new Map()

export function modelSwitchNeeded({ authorization, modelType }) {
  if (!modelType) return false
  const cacheKey = cacheKeyOf(authorization)
  const modelState = modelStates.get(cacheKey)
  if (modelState?.currentModel && modelState.activeCount > 0) return modelState.currentModel !== modelType
  return recallCacheRecord(lastModelType, cacheKey) !== modelType
}

export function runAccountExclusive(authorization, task) {
  const queueKey = cacheKeyOf(authorization)
  const previousTask = accountQueues.get(queueKey) || Promise.resolve()
  const nextTask = previousTask.then(task, task)
  const settledTask = nextTask.then(
    () => {},
    () => {},
  )
  accountQueues.set(queueKey, settledTask)
  settledTask.then(() => {
    if (accountQueues.get(queueKey) === settledTask) accountQueues.delete(queueKey)
  })
  return nextTask
}

export async function runWithAccountModel({ authorization, modelType, fetchImpl = fetch, signal, task } = {}) {
  if (!modelType) return task()
  const cacheKey = cacheKeyOf(authorization)
  const modelState = stateOf(cacheKey)
  let holdsSlot = false
  try {
    for (;;) {
      if (signal?.aborted) throw signal.reason || new DOMException("The operation was aborted", "AbortError")
      let drainPromise = null
      await withDecisionLock(modelState, async () => {
        const currentModel = currentModelFor(cacheKey)
        if (currentModel === modelType) {
          modelState.activeCount += 1
          holdsSlot = true
          return
        }
        if (modelState.activeCount === 0) {
          await ensureModel({ authorization, modelType, fetchImpl, signal })
          modelState.currentModel = modelType
          modelState.activeCount += 1
          holdsSlot = true
          return
        }
        drainPromise = waitForDrain(modelState, signal)
      })
      if (holdsSlot) break
      if (drainPromise) await drainPromise
    }
    return await task()
  } finally {
    if (holdsSlot) {
      modelState.activeCount = Math.max(0, modelState.activeCount - 1)
      if (modelState.activeCount === 0) {
        const drainWaiters = modelState.drainWaiters.splice(0)
        for (const resolveDrain of drainWaiters) resolveDrain()
      }
    }
  }
}
