import assert from "node:assert/strict"
import test from "node:test"

import {
  accountCacheKey,
  accountCacheMaps,
  accountModels,
  ensureModel,
  ensureUserId,
  modelSwitchNeeded,
  resetAccountCaches,
  runAccountExclusive,
  runWithAccountModel,
} from "../src/account.mjs"

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } })
}

function delayMs(delayValue) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, delayValue))
}

function createModelWorld() {
  let activeModel = "start-model"
  const switchCalls = []
  const fetchImpl = async (url, init) => {
    const requestUrl = String(url)
    if (requestUrl.includes("/user/getUser")) {
      return jsonResponse({ success: true, data: { userDomainId: "u-world" } })
    }
    if (requestUrl.includes("/api/adapter/assistant/agent/config/set")) {
      const requestBody = JSON.parse(init?.body || "{}")
      switchCalls.push(requestBody.agentModelCode)
      await delayMs(10)
      activeModel = requestBody.agentModelCode
      return jsonResponse({ success: true, data: {} })
    }
    throw new Error(`意外请求：${requestUrl}`)
  }
  return { fetchImpl, switchCalls, modelOf: () => activeModel }
}

test("并发：同一账号的任务按提交顺序执行，不交叉", async () => {
  const order = []
  const task = (name, delay) => async () => {
    order.push(`${name}:开始`)
    await new Promise((resolve) => setTimeout(resolve, delay))
    order.push(`${name}:结束`)
    return name
  }
  const results = await Promise.all([
    runAccountExclusive("Basic token-a", task("甲", 30)),
    runAccountExclusive("Basic token-a", task("乙", 5)),
    runAccountExclusive("Basic token-a", task("丙", 1)),
  ])
  assert.deepEqual(results, ["甲", "乙", "丙"])
  assert.deepEqual(order, ["甲:开始", "甲:结束", "乙:开始", "乙:结束", "丙:开始", "丙:结束"])
})

test("并发：不同账号互不排队", async () => {
  const order = []
  const slowTask = async () => {
    order.push("甲:开始")
    await new Promise((resolve) => setTimeout(resolve, 40))
    order.push("甲:结束")
  }
  const fastTask = async () => {
    order.push("乙:开始")
    order.push("乙:结束")
  }
  await Promise.all([runAccountExclusive("Basic token-a", slowTask), runAccountExclusive("Basic token-b", fastTask)])
  assert.ok(order.indexOf("乙:结束") < order.indexOf("甲:结束"), "不同账号不该互相等")
})

test("切模型：没切过算需要切，切完算不需要，空模型不排队", async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes("/user/getUser")) {
      return new Response(JSON.stringify({ success: true, data: { userDomainId: "user-1" } }), { status: 200 })
    }
    return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 })
  }
  const authorization = "Basic token-switch-test"
  assert.equal(modelSwitchNeeded({ authorization, modelType: "blian_deepseek_v4_pro" }), true)
  await ensureModel({ authorization, modelType: "blian_deepseek_v4_pro", fetchImpl })
  assert.equal(modelSwitchNeeded({ authorization, modelType: "blian_deepseek_v4_pro" }), false)
  assert.equal(modelSwitchNeeded({ authorization, modelType: "blian_qwen38_max" }), true)
  assert.equal(modelSwitchNeeded({ authorization, modelType: "" }), false)
})

test("缓存键：只存账号与令牌的哈希，不含明文令牌", () => {
  const plainToken = "Basic plaintext-mobile-13800138000-secret-abcdef"
  const cacheKey = accountCacheKey(plainToken)
  assert.match(cacheKey, /^[0-9a-f]{16}$/)
  assert.ok(!cacheKey.includes("plaintext"))
  assert.ok(!cacheKey.includes("13800138000"))
  assert.equal(accountCacheKey(plainToken), cacheKey)
  assert.notEqual(accountCacheKey("Basic other"), cacheKey)
})

test("single-flight：ensureUserId 冷启动并发只打一次 user/getUser", async () => {
  resetAccountCaches()
  const authorization = "Basic single-flight-user-token"
  let userRequestCount = 0
  const fetchImpl = async (url) => {
    if (String(url).includes("/user/getUser")) {
      userRequestCount += 1
      await delayMs(20)
      return jsonResponse({ success: true, data: { userDomainId: "u-sf-1" } })
    }
    throw new Error(`意外请求：${url}`)
  }
  const userIds = await Promise.all(
    Array.from({ length: 6 }, () => ensureUserId({ authorization, fetchImpl })),
  )
  assert.equal(userRequestCount, 1)
  assert.ok(userIds.every((userId) => userId === "u-sf-1"))
  for (const cacheMap of Object.values(accountCacheMaps)) {
    for (const cacheKey of cacheMap.keys()) assert.ok(!cacheKey.includes("single-flight-user-token"))
  }
})

test("single-flight：accountModels 冷启动并发只打一遍目录接口", async () => {
  resetAccountCaches()
  const authorization = "Basic single-flight-models-token"
  const requestCounts = { user: 0, list: 0, config: 0 }
  const fetchImpl = async (url) => {
    const requestUrl = String(url)
    if (requestUrl.includes("/user/getUser")) {
      requestCounts.user += 1
      await delayMs(15)
      return jsonResponse({ success: true, data: { userDomainId: "u-m-1" } })
    }
    if (requestUrl.includes("/api/adapter/assistant/agent/list")) {
      requestCounts.list += 1
      await delayMs(10)
      return jsonResponse({
        success: true,
        data: {
          agentList: [
            {
              agentId: "lingxi",
              modelList: [
                { modelCode: "chat-a", description: "Chat A", defaultMode: 1, maxInputLength: 10000 },
                { modelCode: "chat-b", description: "Chat B", maxInputLength: 20000 },
              ],
            },
          ],
        },
      })
    }
    if (requestUrl.includes("/api/adapter/assistant/agent/config/get")) {
      requestCounts.config += 1
      await delayMs(10)
      return jsonResponse({
        success: true,
        data: { modelList: [], imageModelInfoList: [{ modelCode: "Seedream-5.0-flash", enabled: true }] },
      })
    }
    throw new Error(`意外请求：${requestUrl}`)
  }
  const modelLists = await Promise.all(
    Array.from({ length: 5 }, () => accountModels({ authorization, fetchImpl })),
  )
  assert.deepEqual(requestCounts, { user: 1, list: 1, config: 1 })
  assert.equal(modelLists[0].length, 3)
  for (const modelList of modelLists) {
    assert.deepEqual(modelList.map((modelItem) => modelItem.code), ["chat-a", "chat-b", "Seedream-5.0-flash"])
  }
  assert.equal(accountCacheMaps.configCache.size, 1)
  for (const cacheKey of accountCacheMaps.configCache.keys()) {
    assert.ok(!cacheKey.includes("single-flight-models-token"))
  }
})

test("缓存：目录拉取失败不写缓存，下一次会重试并成功", async () => {
  resetAccountCaches()
  const authorization = "Basic failure-not-cached-token"
  let configGetCount = 0
  let configShouldFail = true
  const fetchImpl = async (url) => {
    const requestUrl = String(url)
    if (requestUrl.includes("/user/getUser")) {
      return jsonResponse({ success: true, data: { userDomainId: "u-f-1" } })
    }
    if (requestUrl.includes("/api/adapter/assistant/agent/list")) {
      return jsonResponse({ success: true, data: { agentList: [] } })
    }
    if (requestUrl.includes("/api/adapter/assistant/agent/config/get")) {
      configGetCount += 1
      if (configShouldFail) return jsonResponse({ success: false, message: "config down" }, 500)
      return jsonResponse({
        success: true,
        data: {
          modelList: [{ modelCode: "fresh-model", description: "Fresh", maxInputLength: 12000 }],
          imageModelInfoList: [],
        },
      })
    }
    throw new Error(`意外请求：${requestUrl}`)
  }
  await assert.rejects(() => accountModels({ authorization, fetchImpl }), /config down/)
  assert.equal(accountCacheMaps.configCache.size, 0)
  configShouldFail = false
  const recoveredModels = await accountModels({ authorization, fetchImpl })
  assert.equal(recoveredModels[0].code, "fresh-model")
  assert.equal(configGetCount, 2)
  await accountModels({ authorization, fetchImpl })
  assert.equal(configGetCount, 2)
})

test("last-good：TTL 过期后上游失败先回旧目录并标 stale，恢复后刷新", async () => {
  resetAccountCaches()
  const authorization = "Basic last-good-models-token"
  let configGetCount = 0
  let configShouldFail = false
  let offeredModelCode = "old-model"
  const fetchImpl = async (url) => {
    const requestUrl = String(url)
    if (requestUrl.includes("/user/getUser")) {
      return jsonResponse({ success: true, data: { userDomainId: "u-lg-1" } })
    }
    if (requestUrl.includes("/api/adapter/assistant/agent/list")) {
      return jsonResponse({ success: true, data: { agentList: [] } })
    }
    if (requestUrl.includes("/api/adapter/assistant/agent/config/get")) {
      configGetCount += 1
      if (configShouldFail) return jsonResponse({ success: false, message: "config down" }, 500)
      return jsonResponse({
        success: true,
        data: {
          modelList: [{ modelCode: offeredModelCode, description: offeredModelCode, maxInputLength: 8000 }],
          imageModelInfoList: [],
        },
      })
    }
    throw new Error(`意外请求：${requestUrl}`)
  }
  const firstModels = await accountModels({ authorization, fetchImpl })
  assert.equal(firstModels[0].code, "old-model")
  assert.equal(firstModels.stale, undefined)

  for (const cacheKey of [...accountCacheMaps.configCache.keys()]) accountCacheMaps.configCache.delete(cacheKey)
  configShouldFail = true
  const staleModels = await accountModels({ authorization, fetchImpl })
  assert.equal(staleModels.stale, true)
  assert.equal(staleModels[0].code, "old-model")
  assert.equal(accountCacheMaps.configCache.size, 0, "失败不缓存，下一次仍重试")
  assert.equal(configGetCount, 2)

  configShouldFail = false
  offeredModelCode = "new-model"
  const refreshedModels = await accountModels({ authorization, fetchImpl })
  assert.equal(refreshedModels.stale, undefined)
  assert.equal(refreshedModels[0].code, "new-model")
  assert.equal(configGetCount, 3)
})

test("last-good：ensureUserId 遇上游故障回旧值，鉴权失败不掩盖", async () => {
  resetAccountCaches()
  const authorization = "Basic last-good-user-token"
  let userRequestCount = 0
  let userFailureMode = "ok"
  const fetchImpl = async (url) => {
    if (!String(url).includes("/user/getUser")) throw new Error(`意外请求：${url}`)
    userRequestCount += 1
    if (userFailureMode === "server") return jsonResponse({ success: false, message: "user down" }, 500)
    if (userFailureMode === "auth") return jsonResponse({ success: false, code: "01000002", message: "鉴权失败" }, 406)
    return jsonResponse({ success: true, data: { userDomainId: "u-lg-user" } })
  }
  assert.equal(await ensureUserId({ authorization, fetchImpl }), "u-lg-user")
  for (const cacheKey of [...accountCacheMaps.userIdCache.keys()]) accountCacheMaps.userIdCache.delete(cacheKey)
  userFailureMode = "server"
  assert.equal(await ensureUserId({ authorization, fetchImpl }), "u-lg-user")
  userFailureMode = "auth"
  await assert.rejects(() => ensureUserId({ authorization, fetchImpl }), /鉴权失败/)
  assert.equal(userRequestCount, 3)
})

test("账号级模型闸门：冷启动同模型并发只切一次并且并行执行", async () => {
  resetAccountCaches()
  const world = createModelWorld()
  const authorization = "Basic gate-same-model-token"
  let activeTurnCount = 0
  let maxActiveTurnCount = 0
  const observedModels = []
  const turnTask = async () => {
    activeTurnCount += 1
    maxActiveTurnCount = Math.max(maxActiveTurnCount, activeTurnCount)
    observedModels.push(world.modelOf())
    await delayMs(30)
    observedModels.push(world.modelOf())
    activeTurnCount -= 1
    return world.modelOf()
  }
  const results = await Promise.all(
    Array.from({ length: 5 }, () =>
      runWithAccountModel({ authorization, modelType: "model-alpha", fetchImpl: world.fetchImpl, task: turnTask }),
    ),
  )
  assert.deepEqual(world.switchCalls, ["model-alpha"], "冷启动同模型只应切一次")
  assert.ok(maxActiveTurnCount >= 2, "同模型并发不该被串行化")
  assert.equal(results.length, 5)
  assert.ok(observedModels.every((modelCode) => modelCode === "model-alpha"))
})

test("账号级模型闸门：不同模型并发排空在途轮次，不串味", async () => {
  resetAccountCaches()
  const world = createModelWorld()
  const authorization = "Basic gate-different-model-token"
  let activeTurnCount = 0
  let maxActiveTurnCount = 0
  const turnTaskFor = (modelType) => async () => {
    activeTurnCount += 1
    maxActiveTurnCount = Math.max(maxActiveTurnCount, activeTurnCount)
    const startModel = world.modelOf()
    await delayMs(25)
    const endModel = world.modelOf()
    activeTurnCount -= 1
    return { startModel, endModel }
  }
  const [alphaResult, betaResult] = await Promise.all([
    runWithAccountModel({
      authorization,
      modelType: "model-alpha",
      fetchImpl: world.fetchImpl,
      task: turnTaskFor("model-alpha"),
    }),
    runWithAccountModel({
      authorization,
      modelType: "model-beta",
      fetchImpl: world.fetchImpl,
      task: turnTaskFor("model-beta"),
    }),
  ])
  assert.equal(maxActiveTurnCount, 1, "不同模型不能重叠执行")
  assert.equal(world.switchCalls.length, 2)
  assert.deepEqual(alphaResult, { startModel: "model-alpha", endModel: "model-alpha" })
  assert.deepEqual(betaResult, { startModel: "model-beta", endModel: "model-beta" })
})

test("single-flight 取消：一个等待者取消不影响其他等待者，也不中止在途请求", async () => {
  resetAccountCaches()
  const authorization = "Basic single-flight-cancel-partial"
  let fetchCount = 0
  let sawAbort = false
  const fetchImpl = (_url, init) =>
    new Promise((resolveRequest, rejectRequest) => {
      fetchCount += 1
      const abortSignal = init?.signal
      const onAbort = () => {
        sawAbort = true
        rejectRequest(abortSignal.reason || new DOMException("aborted", "AbortError"))
      }
      if (abortSignal?.aborted) return onAbort()
      abortSignal?.addEventListener("abort", onAbort, { once: true })
      setTimeout(() => {
        abortSignal?.removeEventListener?.("abort", onAbort)
        resolveRequest(jsonResponse({ success: true, data: { userDomainId: "u-cancel-partial" } }))
      }, 30)
    })
  const firstController = new AbortController()
  const firstPromise = ensureUserId({ authorization, fetchImpl, signal: firstController.signal })
  const secondPromise = ensureUserId({ authorization, fetchImpl })
  setTimeout(() => firstController.abort(new DOMException("caller left", "AbortError")), 5)
  await assert.rejects(firstPromise, (leftError) => leftError?.name === "AbortError" || /caller left/.test(String(leftError?.message)))
  assert.equal(await secondPromise, "u-cancel-partial")
  assert.equal(fetchCount, 1)
  assert.equal(sawAbort, false, "还有等待者时不能取消共享请求")
})

test("single-flight 取消：所有等待者取消后中止在途请求，之后重试能恢复", async () => {
  resetAccountCaches()
  const authorization = "Basic single-flight-cancel-all"
  let fetchCount = 0
  let sawAbort = false
  let hangingMode = true
  const fetchImpl = (_url, init) =>
    new Promise((resolveRequest, rejectRequest) => {
      fetchCount += 1
      if (!hangingMode) return resolveRequest(jsonResponse({ success: true, data: { userDomainId: "u-cancel-all" } }))
      const abortSignal = init?.signal
      const onAbort = () => {
        sawAbort = true
        rejectRequest(abortSignal.reason || new DOMException("aborted", "AbortError"))
      }
      if (abortSignal?.aborted) return onAbort()
      abortSignal?.addEventListener("abort", onAbort, { once: true })
    })
  const firstController = new AbortController()
  const secondController = new AbortController()
  const firstPromise = ensureUserId({ authorization, fetchImpl, signal: firstController.signal })
  const secondPromise = ensureUserId({ authorization, fetchImpl, signal: secondController.signal })
  setTimeout(() => {
    firstController.abort(new DOMException("first cancelled", "AbortError"))
    secondController.abort(new DOMException("second cancelled", "AbortError"))
  }, 10)
  await assert.rejects(firstPromise, (firstError) => firstError?.name === "AbortError")
  await assert.rejects(secondPromise, (secondError) => secondError?.name === "AbortError")
  assert.equal(fetchCount, 1)
  assert.equal(sawAbort, true, "所有等待者都取消后要中止在途请求")
  await delayMs(10)
  hangingMode = false
  assert.equal(await ensureUserId({ authorization, fetchImpl }), "u-cancel-all")
  assert.equal(fetchCount, 2)
})

test("single-flight 取消：已取消的 signal 立即拒绝，不启动共享请求", async () => {
  resetAccountCaches()
  const authorization = "Basic single-flight-cancel-pre"
  let fetchCount = 0
  const abortedController = new AbortController()
  abortedController.abort(new DOMException("already gone", "AbortError"))
  await assert.rejects(
    () =>
      ensureUserId({
        authorization,
        fetchImpl: async () => {
          fetchCount += 1
          return jsonResponse({ success: true, data: { userDomainId: "u-never" } })
        },
        signal: abortedController.signal,
      }),
    (abortFailure) => abortFailure?.name === "AbortError",
  )
  assert.equal(fetchCount, 0)
})

test("并发切换：等待排空期间同模型新请求并入当前模型，不提前切到新模型", async () => {
  resetAccountCaches()
  const world = createModelWorld()
  const authorization = "Basic gate-join-current-token"
  let releaseFirstAlpha
  const firstAlphaGate = new Promise((resolveGate) => {
    releaseFirstAlpha = resolveGate
  })
  let markFirstAlphaStarted
  const firstAlphaStarted = new Promise((resolveStarted) => {
    markFirstAlphaStarted = resolveStarted
  })
  let betaStarted = false
  const alphaOnePromise = runWithAccountModel({
    authorization,
    modelType: "model-alpha",
    fetchImpl: world.fetchImpl,
    task: async () => {
      markFirstAlphaStarted()
      await firstAlphaGate
      return world.modelOf()
    },
  })
  await firstAlphaStarted
  const betaPromise = runWithAccountModel({
    authorization,
    modelType: "model-beta",
    fetchImpl: world.fetchImpl,
    task: async () => {
      betaStarted = true
      await delayMs(5)
      return world.modelOf()
    },
  })
  await delayMs(20)
  assert.deepEqual(world.switchCalls, ["model-alpha"], "alpha 在途时不能提前切到 beta")
  assert.equal(betaStarted, false)
  const alphaTwoResult = await runWithAccountModel({
    authorization,
    modelType: "model-alpha",
    fetchImpl: world.fetchImpl,
    task: async () => {
      await delayMs(10)
      return world.modelOf()
    },
  })
  assert.equal(alphaTwoResult, "model-alpha")
  assert.equal(betaStarted, false, "beta 必须等 alpha 全部结束")
  releaseFirstAlpha()
  const [alphaOneResult, betaResult] = await Promise.all([alphaOnePromise, betaPromise])
  assert.equal(alphaOneResult, "model-alpha")
  assert.equal(betaResult, "model-beta")
  assert.deepEqual(world.switchCalls, ["model-alpha", "model-beta"])
})

test("并发切换：排空等待被取消时返回 AbortError，不切换模型，在途继续", async () => {
  resetAccountCaches()
  const world = createModelWorld()
  const authorization = "Basic gate-cancel-drain-token"
  let releaseAlpha
  const alphaGate = new Promise((resolveGate) => {
    releaseAlpha = resolveGate
  })
  let markAlphaStarted
  const alphaStarted = new Promise((resolveStarted) => {
    markAlphaStarted = resolveStarted
  })
  const alphaPromise = runWithAccountModel({
    authorization,
    modelType: "model-alpha",
    fetchImpl: world.fetchImpl,
    task: async () => {
      markAlphaStarted()
      await alphaGate
      return world.modelOf()
    },
  })
  await alphaStarted
  const betaController = new AbortController()
  const betaPromise = runWithAccountModel({
    authorization,
    modelType: "model-beta",
    fetchImpl: world.fetchImpl,
    signal: betaController.signal,
    task: async () => {
      throw new Error("被取消的请求不应执行任务")
    },
  })
  await delayMs(15)
  betaController.abort(new DOMException("beta cancelled", "AbortError"))
  await assert.rejects(betaPromise, (cancelFailure) => cancelFailure?.name === "AbortError")
  assert.deepEqual(world.switchCalls, ["model-alpha"])
  releaseAlpha()
  assert.equal(await alphaPromise, "model-alpha")
  assert.deepEqual(world.switchCalls, ["model-alpha"])
})
