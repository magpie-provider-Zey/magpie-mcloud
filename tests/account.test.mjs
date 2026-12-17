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
