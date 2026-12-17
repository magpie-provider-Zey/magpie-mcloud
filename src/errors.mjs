import { AUTH_CODE, AUTH_CODE_NO_VERSION, MODEL_UNAVAILABLE_CODE, OVER_LIMIT_CODE, PERMISSION_CODE } from "./protocol.mjs"
import {
  DEFAULT_QUOTA_COOLDOWN_MS,
  DEFAULT_RATE_LIMIT_COOLDOWN_MS,
  DEFAULT_RISK_COOLDOWN_MS,
  configuredMaxCooldownMs,
  noteAccountCooldown,
} from "./cooldown.mjs"
import { redactText } from "./redact.mjs"

export const CODES = Object.freeze({
  signInRequired: "sign_in_required",
  sessionExpired: "session_expired",
  permissionDenied: "permission_denied",
  riskControl: "risk_control",
  contentFiltered: "content_filtered",
  invalidRequest: "invalid_request",
  contextLengthExceeded: "context_length_exceeded",
  modelNotFound: "model_not_found",
  rateLimited: "rate_limited",
  accountCooldown: "account_cooldown",
  insufficientQuota: "insufficient_quota",
  requestAborted: "request_aborted",
  upstreamError: "upstream_error",
  upstreamIntention: "upstream_intention",
  upstreamUnavailable: "upstream_unavailable",
  upstreamTimeout: "upstream_timeout",
  notImplemented: "not_implemented",
  internalError: "internal_error",
})

const UPSTREAM = Object.freeze({
  auth: AUTH_CODE,
  authNoVersion: AUTH_CODE_NO_VERSION,
  model: MODEL_UNAVAILABLE_CODE,
  overLimit: OVER_LIMIT_CODE,
  permission: PERMISSION_CODE,
})

const AUTH_TEXT = /鉴权失败|认证失败|未授权|unauthor|token.{0,6}(无效|失效|过期)|令牌.{0,6}(无效|失效|过期)|重新登录/i
const OVER_LIMIT_TEXT = /超.{0,4}最大字符限制|超过.{0,4}字符限制|文本输入内容已超|exceed.{0,24}(max|maximum).{0,24}(char|length|token)/i
const MODEL_TEXT = /模型.{0,12}(不存在|不可用|未开通)|model.{0,12}(not found|unavailable)|白名单/i
const IMAGE_TEXT = /图片格式不支持|图片.{0,6}(不支持|无法处理)|unsupported image/i
const RISK_CONTROL_TEXT = /风控|风险(?:拦截|控制|提示|操作)|账号.{0,8}(?:异常|受限|风险)|安全(?:拦截|风控)|risk[ _-]?(?:control|blocked|rule)|abnormal.{0,12}(?:request|account)/i
const CONTENT_FILTER_TEXT = /内容(?:审核|安全|违规|过滤|不合规)|审核未通过|违规内容|敏感(?:词|内容)|content[ _-]?filter|sensitive|moderation|inappropriate|unsafe[ _-]?content/i

const PERMISSION_HINT = "当前账号没有该模型或功能的权限：请在云盘 App 里确认已开通，或换一个模型或账号再试"
const RISK_CONTROL_HINT = "上游风控拦截（不是登录失效）：请降低并发、等几分钟后再试，或换网络出口"
const CONTENT_FILTER_HINT = "上游内容审核未通过：请修改提问或附件里的敏感内容后重试"
const ABORT_MESSAGE = "请求已取消（客户端中断或超时中止）"

const ERROR_HEADER_ALLOWLIST = Object.freeze([
  "retry-after",
  "retry-after-ms",
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "x-ratelimit-reset-requests",
  "x-ratelimit-reset-tokens",
  "request-id",
  "x-request-id",
])

function errorBody({ message, code, type, status }) {
  return { error: { message: String(message || ""), type, code, status } }
}

function headerEntriesOf(headers) {
  if (!headers) return []
  if (typeof headers.forEach === "function" && !Array.isArray(headers)) {
    const collectedEntries = []
    headers.forEach((headerValue, headerName) => collectedEntries.push([headerName, headerValue]))
    return collectedEntries
  }
  if (Array.isArray(headers)) return headers.map((headerEntry) => [headerEntry[0], headerEntry[1]])
  return Object.keys(headers).map((headerName) => [headerName, headers[headerName]])
}

function headerValueOf(headers, wantedName) {
  const wantedLower = String(wantedName).toLowerCase()
  for (const [headerName, headerValue] of headerEntriesOf(headers)) {
    if (String(headerName).toLowerCase() !== wantedLower) continue
    if (headerValue === undefined || headerValue === null) continue
    return String(headerValue).trim()
  }
  return ""
}

export function retryAfterMsOf(headers, now = Date.now()) {
  const millisecondHeader = headerValueOf(headers, "retry-after-ms")
  if (/^\d+(?:\.\d+)?$/.test(millisecondHeader)) return Math.max(0, Math.ceil(Number(millisecondHeader)))
  const retryHeader = headerValueOf(headers, "retry-after")
  if (!retryHeader) return 0
  if (/^\d+(?:\.\d+)?$/.test(retryHeader)) return Math.max(0, Math.ceil(Number(retryHeader) * 1000))
  const parsedTimestamp = Date.parse(retryHeader)
  if (Number.isNaN(parsedTimestamp)) return 0
  return Math.max(0, parsedTimestamp - now)
}

function passthroughHeadersOf(sourceHeaders, computedHeaders = {}) {
  const outputHeaders = {}
  for (const headerName of ERROR_HEADER_ALLOWLIST) {
    const headerValue = headerValueOf(sourceHeaders, headerName)
    if (headerValue) outputHeaders[headerName] = headerValue
  }
  for (const [headerName, headerValue] of Object.entries(computedHeaders)) outputHeaders[headerName] = String(headerValue)
  return outputHeaders
}

function messageWithHint(message, hintText) {
  return message ? `${message}（${hintText}）` : hintText
}

const errorTypeFor = (status) =>
  status === 401
    ? "authentication_error"
    : status === 403
      ? "permission_error"
      : status === 404
        ? "model_not_found"
        : status === 429
          ? "rate_limited"
          : status === 501
            ? "not_implemented"
            : status >= 500
              ? "upstream_error"
              : "invalid_request_error"

export function jsonError(status, message, code, type, headers = {}) {
  const responseHeaders = new Headers({ "content-type": "application/json; charset=utf-8" })
  if (status === 401) responseHeaders.set("X-Magpie-Sign-In", "expired")
  for (const [headerName, headerValue] of headerEntriesOf(headers)) {
    if (headerValue === undefined || headerValue === null) continue
    responseHeaders.set(String(headerName), String(headerValue))
  }
  return new Response(
    JSON.stringify(errorBody({ message: redactText(message), code, type: type || errorTypeFor(status), status })),
    {
      status,
      headers: responseHeaders,
    },
  )
}

const upstreamFallback = (status) => `上游返回${status ? ` ${status}` : "错误"}`

export function errorResponse(err, context = {}) {
  const httpStatus = Number(err?.status) || 0
  const rawMessage = String(err?.message ?? (typeof err === "string" ? err : "") ?? "")
  const message = redactText(rawMessage)
  const errorCode = String(err?.code ?? "")
  const errHeaders = err?.headers
  const plainHeaders = passthroughHeadersOf(errHeaders)
  const retryAfterMs = Number(err?.retryAfterMs) > 0 ? Number(err.retryAfterMs) : retryAfterMsOf(errHeaders)
  const markCooldown = (cooldownMs) => {
    if (context?.authorization && cooldownMs > 0) noteAccountCooldown(context.authorization, cooldownMs)
  }

  if (errorCode === UPSTREAM.auth || errorCode === UPSTREAM.authNoVersion || httpStatus === 401 || AUTH_TEXT.test(message)) {
    return jsonError(401, message || upstreamFallback(401), CODES.sessionExpired, "authentication_error", plainHeaders)
  }
  if (errorCode === UPSTREAM.permission || httpStatus === 403) {
    if (CONTENT_FILTER_TEXT.test(message)) {
      return jsonError(403, messageWithHint(message, CONTENT_FILTER_HINT), CODES.contentFiltered, "permission_error", plainHeaders)
    }
    if (RISK_CONTROL_TEXT.test(message)) {
      markCooldown(DEFAULT_RISK_COOLDOWN_MS)
      return jsonError(403, messageWithHint(message, RISK_CONTROL_HINT), CODES.riskControl, "permission_error", plainHeaders)
    }
    return jsonError(403, messageWithHint(message, PERMISSION_HINT), CODES.permissionDenied, "permission_error", plainHeaders)
  }
  if (errorCode === UPSTREAM.overLimit || OVER_LIMIT_TEXT.test(message)) {
    return jsonError(400, message || upstreamFallback(400), CODES.contextLengthExceeded, undefined, plainHeaders)
  }
  if (MODEL_TEXT.test(message)) {
    return jsonError(404, message || upstreamFallback(404), CODES.modelNotFound, "model_not_found", plainHeaders)
  }
  if (errorCode === UPSTREAM.model) {
    return jsonError(400, message || upstreamFallback(400), CODES.invalidRequest, undefined, plainHeaders)
  }
  if (IMAGE_TEXT.test(message)) {
    return jsonError(400, message || upstreamFallback(400), CODES.invalidRequest, undefined, plainHeaders)
  }
  if (httpStatus === 402) {
    markCooldown(DEFAULT_QUOTA_COOLDOWN_MS)
    return jsonError(402, message || upstreamFallback(402), CODES.insufficientQuota, "insufficient_quota", plainHeaders)
  }
  if (httpStatus === 413) return jsonError(413, message || upstreamFallback(413), CODES.invalidRequest, undefined, plainHeaders)
  if (httpStatus === 429) {
    const retrySeconds = retryAfterMs > 0 ? Math.max(1, Math.ceil(retryAfterMs / 1000)) : 0
    const retryHint = retrySeconds ? `请约 ${retrySeconds} 秒后再试` : "请稍后再试"
    const retryMessage = `${message || "上游返回 429"}（已被上游限流，${retryHint}；本插件不会自动重试）`
    const responseHeaders = passthroughHeadersOf(errHeaders, retrySeconds ? { "retry-after": String(retrySeconds) } : {})
    markCooldown(Math.min(configuredMaxCooldownMs(), Math.max(1000, retryAfterMs || DEFAULT_RATE_LIMIT_COOLDOWN_MS)))
    return jsonError(429, retryMessage, CODES.rateLimited, "rate_limited", responseHeaders)
  }
  if (httpStatus === 501) return jsonError(501, message || upstreamFallback(501), CODES.notImplemented, "not_implemented", plainHeaders)
  if (httpStatus === 503) return jsonError(503, message || upstreamFallback(503), CODES.upstreamUnavailable, undefined, plainHeaders)
  if (httpStatus === 504) return jsonError(504, message || upstreamFallback(504), CODES.upstreamTimeout, undefined, plainHeaders)
  if (err?.name === "AbortError") return jsonError(499, ABORT_MESSAGE, CODES.requestAborted, "invalid_request_error", plainHeaders)
  if (err?.name === "TimeoutError") {
    const timeoutMessage = message && /[\u4e00-\u9fff]/.test(message) ? message : "上游请求超时，请稍后重试"
    return jsonError(504, timeoutMessage, CODES.upstreamTimeout, undefined, plainHeaders)
  }
  if (httpStatus === 400) return jsonError(400, message || upstreamFallback(400), CODES.invalidRequest, undefined, plainHeaders)
  if (httpStatus >= 500 || httpStatus === 0) {
    return jsonError(httpStatus || 502, message || upstreamFallback(httpStatus || 502), CODES.upstreamError, undefined, plainHeaders)
  }
  return jsonError(httpStatus >= 400 ? httpStatus : 502, message || upstreamFallback(httpStatus), CODES.upstreamError, undefined, plainHeaders)
}

export const signInRequired = (message) => jsonError(401, message, CODES.signInRequired, "authentication_error")
export const notImplemented = (what) =>
  jsonError(501, `暂不支持 ${what}：本插件只提供 /chat/completions、/images/generations 与 /models`, CODES.notImplemented, "not_implemented")
