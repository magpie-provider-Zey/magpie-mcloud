import {
  AI_BASE,
  UpstreamError,
  configuredFirstPacketTimeoutMs,
  configuredStreamIdleTimeoutMs,
  fetchWithTimeout,
  h5Version,
  localIso,
  requestHeaders,
  sourceChannel,
} from "./api.mjs"
import { errorFromResponse } from "./chat.mjs"
import { readSse } from "./protocol.mjs"
import { redactText } from "./redact.mjs"

const IMAGE_COMMAND = "002"

function imageRequestBody({ userId, prompt, sessionId }) {
  return {
    userId,
    sessionId: sessionId || "",
    applicationType: "chat",
    applicationId: "",
    sourceChannel: sourceChannel(),
    dialogueInput: {
      dialogue: prompt,
      prompt: "",
      inputTime: localIso(),
      enableForceLlm: false,
      enableForceNetworkSearch: false,
      enableModelThinking: false,
      enableAllNetworkSearch: false,
      enableKnowledgeAndNetworkSearch: false,
      enableRegenerate: false,
      versionInfo: { h5Version: h5Version() },
      extInfo: "{}",
      sortInfo: {},
      command: { command: IMAGE_COMMAND },
      toolSetting: { imageToolSetting: { enableLlmDescribe: true } },
    },
  }
}

export async function generateImages({
  authorization,
  userId,
  prompt,
  sessionId,
  fetchImpl = fetch,
  signal,
  timeoutMs = configuredFirstPacketTimeoutMs(),
  idleTimeoutMs = configuredStreamIdleTimeoutMs(),
  firstPacketTimeoutMs = configuredFirstPacketTimeoutMs(),
} = {}) {
  const requestBody = imageRequestBody({ userId, prompt, sessionId })
  const upstreamResponse = await fetchWithTimeout({
    url: `${AI_BASE}/api/outer/assistant/chat/v2/add`,
    init: {
      method: "POST",
      headers: requestHeaders({ authorization, version: "v1", accept: "text/event-stream" }),
      body: JSON.stringify(requestBody),
    },
    fetchImpl,
    signal,
    timeoutMs,
  })
  const contentType = upstreamResponse.headers.get("content-type") || ""
  if (!upstreamResponse.ok || contentType.includes("application/json")) throw await errorFromResponse(upstreamResponse)

  const images = []
  let streamError = null
  let resolvedSessionId = sessionId || ""
  let upstreamModel = ""
  await readSse(
    upstreamResponse.body,
    (payload) => {
      let frame = null
      try {
        frame = JSON.parse(payload)
      } catch {
        return
      }
      const frameData = frame?.data || {}
      if (frameData.sessionId) resolvedSessionId = frameData.sessionId
      if (frame?.success === false) {
        streamError = new UpstreamError(redactText(String(frame.message || frame.msg || "图片生成失败")), {
          code: String(frame.code || ""),
          body: redactText(payload.slice(0, 2000)),
        })
        return true
      }
      const flowResult = frameData.flowResult || {}
      if (typeof flowResult.modelType === "string" && flowResult.modelType.trim()) {
        upstreamModel = flowResult.modelType.trim()
      }
      if (flowResult.errorCode && flowResult.errorCode !== "0000") {
        streamError = new UpstreamError(redactText(String(flowResult.errorMessage || "图片生成失败")), {
          status: 502,
          code: String(flowResult.errorCode),
          body: redactText(payload.slice(0, 2000)),
        })
        return true
      }
      for (const fileItem of Array.isArray(flowResult.fileList) ? flowResult.fileList : []) {
        if (!fileItem?.content || (fileItem.category && fileItem.category !== "image")) continue
        if (images.some((existingImage) => existingImage.url === fileItem.content)) continue
        images.push({ url: fileItem.content, fileId: fileItem.fileId || "", name: fileItem.name || "" })
      }
      const finished =
        flowResult.finishReason === "stop" || frameData.finishReason === "stop" || !!frameData.isTypeWriteEnd
      return finished === true
    },
    { idleTimeoutMs, firstPacketTimeoutMs, signal },
  )
  if (streamError) throw streamError
  if (!images.length) throw new UpstreamError("上游没有返回图片", { status: 502 })
  return { created: Math.floor(Date.now() / 1000), data: images, sessionId: resolvedSessionId, model: upstreamModel }
}
