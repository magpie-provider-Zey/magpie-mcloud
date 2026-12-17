import { envInteger } from "./config.mjs"
import { redactText } from "./redact.mjs"

export const CLIENT_INFO = "||9|7.18.1|shell|shellVs|visitorId||android 13||||||"

export const DEFAULT_JSON_TIMEOUT_MS = 30_000
export const DEFAULT_FIRST_PACKET_TIMEOUT_MS = 60_000
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 120_000
export const MAX_TIMEOUT_MS = 3_600_000

export function configuredFirstPacketTimeoutMs(env = process.env) {
  return envInteger(env, "MCLOUD_FIRST_PACKET_TIMEOUT_MS", DEFAULT_FIRST_PACKET_TIMEOUT_MS, {
    min: 1,
    max: MAX_TIMEOUT_MS,
  })
}

export function configuredStreamIdleTimeoutMs(env = process.env) {
  return envInteger(env, "MCLOUD_STREAM_IDLE_TIMEOUT_MS", DEFAULT_STREAM_IDLE_TIMEOUT_MS, {
    min: 1,
    max: MAX_TIMEOUT_MS,
  })
}

export function requestSignalWithTimeout(signal, timeoutMs) {
  const timeoutValue = Number(timeoutMs)
  if (!Number.isFinite(timeoutValue) || timeoutValue <= 0) return signal
  const timeoutSignal = AbortSignal.timeout(timeoutValue)
  return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
}

export async function fetchWithTimeout({ url, init = {}, fetchImpl = fetch, signal, timeoutMs } = {}) {
  const numericTimeout = Number(timeoutMs)
  if (!Number.isFinite(numericTimeout) || numericTimeout <= 0) {
    return fetchImpl(url, { ...init, ...(signal ? { signal } : {}) })
  }
  const timeoutController = new AbortController()
  const timeoutSeconds = Math.max(1, Math.round(numericTimeout / 1000))
  const timeoutTimer = setTimeout(() => {
    timeoutController.abort(new DOMException(`上游 ${timeoutSeconds} 秒没有返回响应`, "TimeoutError"))
  }, numericTimeout)
  const requestSignal = signal ? AbortSignal.any([signal, timeoutController.signal]) : timeoutController.signal
  try {
    return await fetchImpl(url, { ...init, signal: requestSignal })
  } finally {
    clearTimeout(timeoutTimer)
  }
}

export const AI_BASE = (process.env.MCLOUD_AI_BASE || "https://ai.yun.139.com").replace(/\/+$/, "")

export function userBase() {
  return (process.env.MCLOUD_USER_BASE || "https://user-njs.yun.139.com").replace(/\/+$/, "")
}

export function sourceChannel() {
  return String(process.env.MCLOUD_SOURCE_CHANNEL || "101")
}

export function h5Version() {
  return String(process.env.MCLOUD_H5_VERSION || "3.5.2")
}

export function requestHeaders({ authorization, version = "v1", accept = "application/json", tid } = {}) {
  return {
    "content-type": "application/json",
    Authorization: authorization,
    "x-yun-api-version": version,
    "x-yun-app-channel": sourceChannel(),
    "x-yun-client-info": CLIENT_INFO,
    "x-yun-tid": tid || crypto.randomUUID(),
    accept,
  }
}

export class UpstreamError extends Error {
  constructor(message, { status = 502, code = "", body = "", headers = null } = {}) {
    super(message)
    this.name = "UpstreamError"
    this.status = status
    this.code = code
    this.body = body
    this.headers = headers
  }
}

export async function postJson(url, { authorization, body, version = "v2", fetchImpl = fetch, signal, timeoutMs = DEFAULT_JSON_TIMEOUT_MS } = {}) {
  const httpResponse = await fetchImpl(url, {
    method: "POST",
    headers: requestHeaders({ authorization, version }),
    body: JSON.stringify(body ?? {}),
    signal: requestSignalWithTimeout(signal, timeoutMs),
  })
  const responseText = await httpResponse.text()
  let parsedJson = null
  try {
    parsedJson = JSON.parse(responseText)
  } catch {
  }
  if (!httpResponse.ok || !parsedJson || parsedJson.success === false) {
    const rawMessage = parsedJson?.message || parsedJson?.msg || responseText.slice(0, 200) || `HTTP ${httpResponse.status}`
    throw new UpstreamError(redactText(String(rawMessage)).slice(0, 300), {
      status: httpResponse.status,
      code: String(parsedJson?.code || ""),
      body: redactText(responseText.slice(0, 2000)),
      headers: httpResponse.headers,
    })
  }
  return parsedJson
}

export async function fetchUserId({ authorization, fetchImpl = fetch, signal } = {}) {
  const userPayload = await postJson(`${userBase()}/user/getUser`, {
    authorization,
    body: {},
    version: "v1",
    fetchImpl,
    signal,
  }).catch((requestError) => {
    if (requestError?.status === 404 || requestError?.status === 405) {
      return postJson(`${userBase()}/user/getUser`, { authorization, body: {}, version: "v2", fetchImpl, signal })
    }
    throw requestError
  })
  const userId = String(userPayload?.data?.userDomainId || userPayload?.data?.userId || "")
  if (!userId) throw new UpstreamError("换 userId 失败：响应里没有 userDomainId", { body: JSON.stringify(userPayload).slice(0, 500) })
  return userId
}

export async function postChat({
  authorization,
  userId,
  dialogue,
  prompt = "",
  thinking = false,
  webSearch = false,
  forceLlm = false,
  sessionId = "",
  attachment,
  signal,
  fetchImpl = fetch,
  tid,
  timeoutMs = configuredFirstPacketTimeoutMs(),
} = {}) {
  const requestBody = {
    userId,
    sessionId,
    applicationType: "chat",
    applicationId: "",
    sourceChannel: sourceChannel(),
    dialogueInput: {
      dialogue,
      prompt,
      inputTime: localIso(),
      enableForceLlm: !!forceLlm,
      enableForceNetworkSearch: !!webSearch,
      enableModelThinking: !!thinking,
      enableAllNetworkSearch: false,
      enableKnowledgeAndNetworkSearch: false,
      enableRegenerate: false,
      versionInfo: { h5Version: h5Version() },
      extInfo: "{}",
      sortInfo: {},
      toolSetting: { imageToolSetting: { enableLlmDescribe: true } },
      ...(attachment ? { attachment } : {}),
    },
  }
  const httpResponse = await fetchWithTimeout({
    url: `${AI_BASE}/api/outer/assistant/chat/v2/add`,
    init: {
      method: "POST",
      headers: requestHeaders({ authorization, version: "v1", accept: "text/event-stream", tid }),
      body: JSON.stringify(requestBody),
    },
    fetchImpl,
    signal,
    timeoutMs,
  })
  return { res: httpResponse, body: requestBody }
}

export async function getAgentList({ authorization, userId, fetchImpl = fetch, signal } = {}) {
  const response = await postJson(`${AI_BASE}/api/adapter/assistant/agent/list`, {
    authorization,
    body: { userId, sourceChannel: sourceChannel() },
    version: "v1",
    fetchImpl,
    signal,
  })
  const agents = Array.isArray(response?.data?.agentList) ? response.data.agentList : []
  return agents.find((agent) => agent?.agentId === "lingxi") || agents[0] || {}
}

export async function getAccountConfig({ authorization, userId, fetchImpl = fetch, signal } = {}) {
  const agentConfigResponse = await postJson(`${AI_BASE}/api/adapter/assistant/agent/config/get`, {
    authorization,
    body: { userId, sourceChannel: sourceChannel(), agentId: "lingxi" },
    version: "v1",
    fetchImpl,
    signal,
  })
  return agentConfigResponse.data || {}
}

export async function switchModel({ authorization, userId, modelType, thinking, networkSearch, fetchImpl = fetch, signal } = {}) {
  const requestBody = { userId, sourceChannel: sourceChannel(), agentId: "lingxi", agentModelCode: modelType }
  if (thinking !== undefined) requestBody.modelThinkingStatus = !!thinking
  if (networkSearch !== undefined) requestBody.networkSearchStatus = !!networkSearch
  return postJson(`${AI_BASE}/api/adapter/assistant/agent/config/set`, {
    authorization,
    body: requestBody,
    version: "v1",
    fetchImpl,
    signal,
  })
}

export function localIso(date = new Date()) {
  const padNumber = (value, width = 2) => String(Math.abs(value)).padStart(width, "0")
  const offsetMinutes = -date.getTimezoneOffset()
  const offsetSign = offsetMinutes >= 0 ? "+" : "-"
  return (
    `${date.getFullYear()}-${padNumber(date.getMonth() + 1)}-${padNumber(date.getDate())}T` +
    `${padNumber(date.getHours())}:${padNumber(date.getMinutes())}:${padNumber(date.getSeconds())}.` +
    `${padNumber(date.getMilliseconds(), 3)}${offsetSign}${padNumber(Math.trunc(offsetMinutes / 60))}:${padNumber(offsetMinutes % 60)}`
  )
}
