import assert from "node:assert/strict"
import test from "node:test"

import { CODES, errorResponse, jsonError, notImplemented, retryAfterMsOf, signInRequired } from "../src/errors.mjs"
import { accountCooldownRemaining, noteAccountCooldown, resetAccountCooldowns } from "../src/cooldown.mjs"

async function bodyOf(responseObject) {
  return responseObject.json()
}

test("鉴权：406 + 01000002 必须是 401（当成上游故障就会一直重试）", async () => {
  const responseObject = errorResponse({ status: 406, code: "01000002", message: "鉴权失败" })
  assert.equal(responseObject.status, 401)
  assert.equal((await bodyOf(responseObject)).error.code, CODES.sessionExpired)
})

test("鉴权：只有文案也要认", async () => {
  assert.equal(errorResponse({ status: 406, message: "鉴权失败" }).status, 401)
  assert.equal(errorResponse({ status: 500, message: "token 已过期，请重新登录" }).status, 401)
})

test("鉴权：不带版本头的 01000005 也映射 401 session_expired", async () => {
  const responseObject = errorResponse({ status: 200, code: "01000005", message: "something else" })
  assert.equal(responseObject.status, 401)
  assert.equal((await bodyOf(responseObject)).error.code, CODES.sessionExpired)
})

test("超时：TimeoutError 映射 504 upstream_timeout", async () => {
  const timeoutError = new DOMException("The operation was aborted due to timeout", "TimeoutError")
  const responseObject = errorResponse(timeoutError)
  assert.equal(responseObject.status, 504)
  const bodyObject = await bodyOf(responseObject)
  assert.equal(bodyObject.error.code, CODES.upstreamTimeout)
  assert.match(bodyObject.error.message, /超时/)
})

test("超长：10030301 / 文案 → 400 context_length_exceeded", async () => {
  const responseObject = errorResponse({ status: 200, code: "10030301", message: "文本输入内容已超最大字符限制" })
  assert.equal(responseObject.status, 400)
  const bodyObject = await bodyOf(responseObject)
  assert.equal(bodyObject.error.code, CODES.contextLengthExceeded)
  assert.equal(bodyObject.error.message, "文本输入内容已超最大字符限制")
})

test("无权限：上游 200 + 05050006 → 403 permission_denied，保留原话并附中文提示", async () => {
  const responseObject = errorResponse({ status: 200, code: "05050006", message: "暂无权限！" })
  assert.equal(responseObject.status, 403)
  const bodyObject = await bodyOf(responseObject)
  assert.equal(bodyObject.error.code, CODES.permissionDenied)
  assert.match(bodyObject.error.message, /^暂无权限！/)
  assert.match(bodyObject.error.message, /权限/)
})

test("缺 message：只写中性占位，不补原因", async () => {
  assert.match((await bodyOf(errorResponse({ status: 429 }))).error.message, /^上游返回 429（已被上游限流/)
  assert.equal((await bodyOf(errorResponse({ status: 500 }))).error.message, "上游返回 500")
  assert.equal((await bodyOf(errorResponse({ status: 200, code: "10030301" }))).error.message, "上游返回 400")
})

test("01000001 只说参数错误 → 400；文案点名模型才 404", async () => {
  const parameterResponse = errorResponse({ status: 200, code: "01000001", message: "参数错误" })
  assert.equal(parameterResponse.status, 400)
  assert.equal((await bodyOf(parameterResponse)).error.code, CODES.invalidRequest)
  const modelResponse = errorResponse({ status: 200, code: "01000001", message: "模型不可用" })
  assert.equal(modelResponse.status, 404)
  assert.equal((await bodyOf(modelResponse)).error.code, CODES.modelNotFound)
})

test("400 里出现 token 字样不等于要重新登录", async () => {
  const responseObject = errorResponse({ status: 400, message: "invalid token count" })
  assert.equal(responseObject.status, 400)
  assert.equal((await bodyOf(responseObject)).error.code, CODES.invalidRequest)
})

test("限流 / 不可用 / 超时 各有各的码", async () => {
  assert.equal((await bodyOf(errorResponse({ status: 429, message: "x" }))).error.code, CODES.rateLimited)
  assert.equal((await bodyOf(errorResponse({ status: 503, message: "x" }))).error.code, CODES.upstreamUnavailable)
  assert.equal((await bodyOf(errorResponse({ status: 504, message: "x" }))).error.code, CODES.upstreamTimeout)
})

test("没有 status 的错误按 502 处理，不算我们的 bug", async () => {
  const responseObject = errorResponse(new Error("socket hang up"))
  assert.equal(responseObject.status, 502)
  assert.equal((await bodyOf(responseObject)).error.code, CODES.upstreamError)
})

test("卡片文案不再走错误映射（卡片作为正文返回）", async () => {
  const responseObject = errorResponse({ message: "【云盘卡片 021（功能搜索）】没搜到你想要的功能" })
  assert.notEqual(responseObject.status, 400)
})

test("jsonError / notImplemented 形状正确", async () => {
  const jsonErrorResponse = jsonError(401, "没有令牌", CODES.signInRequired)
  assert.equal(jsonErrorResponse.status, 401)
  assert.equal((await bodyOf(jsonErrorResponse)).error.type, "authentication_error")
  const unsupportedResponse = notImplemented("/embeddings")
  assert.equal(unsupportedResponse.status, 501)
  assert.match((await bodyOf(unsupportedResponse)).error.message, /只提供/)
})

test("图片格式不支持 → 400，交给用户换图，不当 502", () => {
  const responseObject = errorResponse({ message: "当前图片格式不支持处理，请重新选择图片", status: 502, code: "upstream_error" })
  assert.equal(responseObject.status, 400)
  return responseObject.json().then((bodyObject) => {
    assert.equal(bodyObject.error.code, "invalid_request")
    assert.match(bodyObject.error.message, /图片/)
  })
})

test("登录失效：所有 401 都带 X-Magpie-Sign-In: expired", async () => {
  const authResponses = [
    errorResponse({ status: 406, code: "01000002", message: "鉴权失败" }),
    errorResponse({ status: 200, code: "01000005", message: "whatever" }),
    errorResponse({ status: 406, message: "token 已过期，请重新登录" }),
    signInRequired("还没有登录"),
    jsonError(401, "令牌已在 2026-12-01T00:00:00.000Z 过期", CODES.sessionExpired, "authentication_error"),
  ]
  for (const responseObject of authResponses) {
    assert.equal(responseObject.status, 401)
    assert.equal(responseObject.headers.get("x-magpie-sign-in"), "expired")
  }
  assert.equal(jsonError(400, "缺参数", CODES.invalidRequest).headers.get("x-magpie-sign-in"), null)
  assert.equal(jsonError(429, "限流", CODES.rateLimited, "rate_limited", { "Retry-After": "3" }).headers.get("retry-after"), "3")
})

test("429：读取秒数 Retry-After、透传限流头并写中文说明", async () => {
  resetAccountCooldowns()
  const authorization = "Basic ratelimit-account-one"
  const upstreamHeaders = new Headers({ "retry-after": "7", "x-ratelimit-remaining": "0" })
  const responseObject = errorResponse(
    { status: 429, message: "too many requests", headers: upstreamHeaders },
    { authorization },
  )
  assert.equal(responseObject.status, 429)
  assert.equal(responseObject.headers.get("retry-after"), "7")
  assert.equal(responseObject.headers.get("x-ratelimit-remaining"), "0")
  const bodyObject = await bodyOf(responseObject)
  assert.equal(bodyObject.error.code, CODES.rateLimited)
  assert.match(bodyObject.error.message, /too many requests/)
  assert.match(bodyObject.error.message, /7 秒/)
  const remainingMs = accountCooldownRemaining(authorization)
  assert.ok(remainingMs > 0 && remainingMs <= 7000, `冷却应为 7 秒，实际 ${remainingMs}`)
  assert.equal(accountCooldownRemaining("Basic ratelimit-account-two"), 0)
})

test("429：Retry-After 支持 HTTP 日期，解析为剩余秒数", async () => {
  const retryDate = new Date(Date.now() + 12_000).toUTCString()
  const upstreamHeaders = { "Retry-After": retryDate }
  const computedMs = retryAfterMsOf(upstreamHeaders)
  assert.ok(computedMs > 8_000 && computedMs <= 12_000, `HTTP 日期应换算成剩余毫秒，实际 ${computedMs}`)
  const responseObject = errorResponse({ status: 429, message: "slow down", headers: upstreamHeaders })
  const retryHeader = Number(responseObject.headers.get("retry-after"))
  assert.ok(retryHeader >= 8 && retryHeader <= 12, `Retry-After 应为剩余秒数，实际 ${retryHeader}`)
  assert.match((await bodyOf(responseObject)).error.message, new RegExp(`${retryHeader} 秒`))
})

test("429：超大 Retry-After 不空等，本地冷却封顶", async () => {
  resetAccountCooldowns()
  const authorization = "Basic ratelimit-huge-account"
  const startAt = Date.now()
  const responseObject = errorResponse(
    { status: 429, message: "mega limit", headers: { "retry-after": "99999" } },
    { authorization },
  )
  assert.ok(Date.now() - startAt < 500, "不能为超大 Retry-After 原地等待")
  assert.equal(responseObject.headers.get("retry-after"), "99999")
  const remainingMs = accountCooldownRemaining(authorization)
  assert.ok(remainingMs > 0 && remainingMs <= 30 * 60_000, `本地冷却应封顶 30 分钟，实际 ${remainingMs}`)
})

test("403 分类：risk_control / content_filtered / permission_denied 各自带中文提示", async () => {
  resetAccountCooldowns()
  const riskAuthorization = "Basic risk-account-one"
  const riskResponse = errorResponse({ status: 403, message: "触发风控拦截" }, { authorization: riskAuthorization })
  assert.equal(riskResponse.status, 403)
  const riskBody = await bodyOf(riskResponse)
  assert.equal(riskBody.error.code, CODES.riskControl)
  assert.match(riskBody.error.message, /风控拦截/)
  assert.match(riskBody.error.message, /降低并发/)
  assert.ok(accountCooldownRemaining(riskAuthorization) > 0, "风控拦截应记账号冷却")

  const contentResponse = errorResponse({ status: 403, message: "内容审核未通过，包含敏感内容" })
  const contentBody = await bodyOf(contentResponse)
  assert.equal(contentBody.error.code, CODES.contentFiltered)
  assert.match(contentBody.error.message, /内容审核未通过/)
  assert.match(contentBody.error.message, /敏感内容/)

  const permissionResponse = errorResponse({ status: 403, message: "access denied" })
  const permissionBody = await bodyOf(permissionResponse)
  assert.equal(permissionBody.error.code, CODES.permissionDenied)
  assert.match(permissionBody.error.message, /权限/)
})

test("402 额度不足记账号冷却，不影响别的账号", async () => {
  resetAccountCooldowns()
  const authorization = "Basic quota-account-one"
  const responseObject = errorResponse({ status: 402, message: "额度不足" }, { authorization })
  assert.equal(responseObject.status, 402)
  assert.equal((await bodyOf(responseObject)).error.code, CODES.insufficientQuota)
  const remainingMs = accountCooldownRemaining(authorization)
  assert.ok(remainingMs > 0 && remainingMs <= 30 * 60_000)
  assert.equal(accountCooldownRemaining("Basic quota-account-two"), 0)
  resetAccountCooldowns()
})

test("AbortError 映射为 499 request_aborted，不当上游 502", async () => {
  const abortError = new DOMException("This operation was aborted", "AbortError")
  const responseObject = errorResponse(abortError)
  assert.equal(responseObject.status, 499)
  const bodyObject = await bodyOf(responseObject)
  assert.equal(bodyObject.error.code, CODES.requestAborted)
  assert.match(bodyObject.error.message, /取消/)
})

test("错误文案脱敏：Bearer、Basic、手机号不留原文", async () => {
  const responseObject = errorResponse({
    status: 400,
    message: "Authorization: Bearer secret-token-123456 Basic YWJjZGVmZ2hpamtsbW5vcA== 13800138000",
  })
  const messageText = (await bodyOf(responseObject)).error.message
  assert.ok(!messageText.includes("secret-token-123456"))
  assert.ok(!messageText.includes("YWJjZGVmZ2hpamtsbW5vcA=="))
  assert.ok(!messageText.includes("13800138000"))
  assert.match(messageText, /\[REDACTED\]/)
  assert.match(messageText, /138\*\*\*\*8000/)
})

test("冷却过期：到期后自动解除，过期后再命中重新计数", () => {
  resetAccountCooldowns()
  const authorization = "Basic cooldown-expiry-account"
  const baseTime = 1_700_000_000_000
  noteAccountCooldown(authorization, 5_000, baseTime)
  assert.equal(accountCooldownRemaining(authorization, baseTime + 4_999), 1)
  assert.equal(accountCooldownRemaining(authorization, baseTime + 5_000), 0)
  assert.equal(accountCooldownRemaining(authorization, baseTime + 9_000), 0)
  assert.equal(noteAccountCooldown(authorization, 1_000, baseTime + 9_000), 1_000, "过期后重新从基础时长算")
  resetAccountCooldowns()
})

test("冷却递增：短时间重复命中按 2 倍递增，受 MCLOUD_MAX_COOLDOWN_MS 约束", () => {
  resetAccountCooldowns()
  const authorization = "Basic cooldown-streak-account"
  const baseTime = 1_700_000_000_000
  assert.equal(noteAccountCooldown(authorization, 1_000, baseTime), 1_000)
  assert.equal(noteAccountCooldown(authorization, 1_000, baseTime + 1_000), 2_000)
  assert.equal(noteAccountCooldown(authorization, 1_000, baseTime + 3_000), 4_000)
  assert.equal(noteAccountCooldown(authorization, 1_000, baseTime + 10_000), 8_000)
  resetAccountCooldowns()

  const savedMax = process.env.MCLOUD_MAX_COOLDOWN_MS
  process.env.MCLOUD_MAX_COOLDOWN_MS = "5000"
  try {
    assert.equal(noteAccountCooldown(authorization, 20_000, baseTime), 5_000)
  } finally {
    if (savedMax === undefined) delete process.env.MCLOUD_MAX_COOLDOWN_MS
    else process.env.MCLOUD_MAX_COOLDOWN_MS = savedMax
  }
  resetAccountCooldowns()
})

test("429：MCLOUD_MAX_COOLDOWN_MS 可收紧冷却上限", async () => {
  resetAccountCooldowns()
  const authorization = "Basic cooldown-env-max-account"
  const savedMax = process.env.MCLOUD_MAX_COOLDOWN_MS
  process.env.MCLOUD_MAX_COOLDOWN_MS = "4000"
  try {
    const responseObject = errorResponse(
      { status: 429, message: "mega limit", headers: { "retry-after": "99999" } },
      { authorization },
    )
    assert.equal(responseObject.status, 429)
    const remainingMs = accountCooldownRemaining(authorization)
    assert.ok(remainingMs > 0 && remainingMs <= 4000, `冷却应受环境上限 4 秒约束，实际 ${remainingMs}`)
  } finally {
    if (savedMax === undefined) delete process.env.MCLOUD_MAX_COOLDOWN_MS
    else process.env.MCLOUD_MAX_COOLDOWN_MS = savedMax
    resetAccountCooldowns()
  }
})
