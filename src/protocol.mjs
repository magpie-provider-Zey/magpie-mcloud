export const OVER_LIMIT_CODE = "10030301"
export const AUTH_CODE = "01000002"
export const AUTH_CODE_NO_VERSION = "01000005"
export const MODEL_UNAVAILABLE_CODE = "01000001"
export const PERMISSION_CODE = "05050006"

export const IMAGE_COMMAND = "002"
export const VIDEO_COMMAND = "045"

export const COMMAND_NAMES = Object.freeze({
  "000": "文本回答",
  "001": "图片配文",
  "002": "文生图",
  "003": "智能抠图",
  "004": "AI漫画风",
  "005": "活照片",
  "006": "AI消除",
  "007": "AI头像",
  "008": "老照片修复",
  "009": "画质修复",
  "010": "智能美颜",
  "011": "妙云相机",
  "012": "搜图",
  "013": "搜文档",
  "014": "搜视频",
  "015": "搜音频",
  "016": "搜文件",
  "017": "搜笔记",
  "018": "综合搜索",
  "020": "活动搜索",
  "021": "功能搜索",
  "022": "发现搜索",
  "023": "群搜索",
  "024": "写笔记",
  "025": "AI扩图",
  "026": "朋友圈9图",
  "027": "语音笔记",
  "028": "邮箱搜索",
  "029": "宝宝时光机",
  "030": "宝宝长相预测",
  "031": "AI表情包",
  "032": "发邮件",
  "033": "智能鉴伪",
  "035": "知识库",
  "036": "文本指令",
  "037": "AI改图",
  "038": "知识库搜索",
  "040": "邮箱助理",
  "042": "AI拼多图",
  "043": "文件整理",
  "044": "图文搜人",
  "045": "视频创作",
  "046": "会议纪要",
})

export const SUB_COMMAND_NAMES = Object.freeze({
  "036001": "AI生成PPT",
  "036002": "AI会议纪要",
  "036003": "AI代码助手",
  "036004": "拍照解题",
  "036005": "拍照翻译",
  "036006": "拍照问答",
  "036007": "图书快速阅读",
  "036025": "找合照",
  "036026": "邮件AI摘要",
  "036030": "AI相机",
  "036031": "相机扫描文档",
  "036032": "相机截屏",
  "036033": "相机扫描文档",
  "036034": "相机扫描证件",
  "040001": "搜邮件",
  "040002": "AI邮件回答",
  "043001": "相册整理",
  "043002": "文件整理",
})

export function commandNameOf(command, subCommand = "") {
  const subName = SUB_COMMAND_NAMES[String(subCommand || "")]
  if (subName) return subName
  return COMMAND_NAMES[String(command || "")] || ""
}

export function commandLabelOf(command, subCommand = "") {
  const name = commandNameOf(command, subCommand)
  const commandText = String(command || "")
  if (!commandText) return name
  return name ? `${commandText}（${name}）` : commandText
}

function imagesOf(fileList) {
  const images = []
  for (const fileItem of Array.isArray(fileList) ? fileList : []) {
    if (!fileItem) continue
    if (fileItem.category && fileItem.category !== "image") continue
    const imageUrl = fileItem.content || fileItem.url || fileItem.src || fileItem.thumbnailUrl || ""
    if (!imageUrl) continue
    if (images.some((existingImage) => existingImage.url === imageUrl)) continue
    images.push({
      url: String(imageUrl),
      fileId: String(fileItem.fileId || ""),
      name: String(fileItem.name || ""),
    })
  }
  return images
}

export function parseFrame(payload) {
  const framePayload = String(payload ?? "").trim()
  if (!framePayload) return { skip: true }
  if (framePayload === "[DONE]") return { done: true }
  if (!framePayload.startsWith("{")) return { text: framePayload }

  let frameObject
  try {
    frameObject = JSON.parse(framePayload)
  } catch {
    return { skip: true }
  }
  if (frameObject && frameObject.success === false) {
    return {
      error: String(frameObject.message || frameObject.msg || frameObject.code || "上游返回失败"),
      code: String(frameObject.code || ""),
    }
  }

  const frameData = frameObject?.data
  if (!frameData) return { skip: true }
  const flowResult = frameData.flowResult || {}

  const reasoning = typeof flowResult.reasoningContent === "string" ? flowResult.reasoningContent : ""
  let text = typeof flowResult.outContent === "string" ? flowResult.outContent : ""
  if (!text && typeof frameData.content === "string") text = frameData.content
  if (!text && typeof frameData.text === "string") text = frameData.text

  const cardCopy = leadCopyText(frameData.leadCopy)
  const command = String(
    typeof frameData.outputCommand === "string" ? frameData.outputCommand : frameData.outputCommand?.command ?? "",
  )
  const subCommand = String(
    typeof frameData.outputCommand === "object" ? frameData.outputCommand?.subCommand ?? "" : "",
  )
  const intentionCommand = String(frameData.leadCopy?.intentionCommand || "")
  const images = imagesOf(flowResult.fileList)
  const resultType = Number(flowResult.resultType) || 0

  const finished =
    flowResult.finishReason === "stop" || frameData.finishReason === "stop" || !!frameData.isTypeWriteEnd

  const card =
    !String(text).trim() &&
    !String(reasoning).trim() &&
    images.length === 0 &&
    (cardCopy !== "" || (command !== "" && command !== "000" && command !== IMAGE_COMMAND))

  return {
    text,
    reasoning,
    done: finished,
    card,
    cardCopy,
    command,
    subCommand,
    commandLabel: commandLabelOf(command, subCommand),
    intentionCommand,
    images,
    resultType,
    model: typeof flowResult.modelType === "string" ? flowResult.modelType : "",
    error: meaningfulErrorMessage(flowResult.errorMessage),
    sessionId: frameData.sessionId,
    dialogueId: frameData.dialogueId,
  }
}

function leadCopyText(leadCopyValue) {
  if (!leadCopyValue) return ""
  if (typeof leadCopyValue === "string") return leadCopyValue.trim()
  if (typeof leadCopyValue !== "object") return ""
  for (const field of ["promptCopy", "titleCopy", "content", "buttonCopy", "linkName"]) {
    const copyText = leadCopyValue[field]
    if (typeof copyText === "string" && copyText.trim()) return copyText.trim()
  }
  return ""
}

function meaningfulErrorMessage(errorText) {
  const trimmedText = typeof errorText === "string" ? errorText.trim() : ""
  if (!trimmedText) return ""
  if (/^(请求成功|成功|success|ok)$/i.test(trimmedText)) return ""
  return trimmedText
}

export function appendDelta(previousText, deltaChunk) {
  const deltaText = typeof deltaChunk === "string" ? deltaChunk : ""
  if (!deltaText) return previousText
  return `${previousText || ""}${deltaText}`
}

function payloadLooksComplete(payload) {
  const trimmedPayload = String(payload ?? "").trim()
  if (!trimmedPayload) return false
  if (trimmedPayload === "[DONE]") return true
  if (!trimmedPayload.startsWith("{") && !trimmedPayload.startsWith("[")) return true
  try {
    JSON.parse(trimmedPayload)
    return true
  } catch {
    return false
  }
}

function isSseDataPayload(dataPayload) {
  return dataPayload === "[DONE]" || dataPayload.startsWith("{") || dataPayload.startsWith("[")
}

const SSE_FIELD_PREFIXES = Object.freeze([":", "id:", "event:", "retry:"])

function partialSseDataPayloadOf(lineBuffer, pendingDataLines) {
  if (pendingDataLines.length) return ""
  const trimmedLine = String(lineBuffer ?? "").trim()
  if (!trimmedLine.startsWith("data:")) return ""
  const dataPayload = trimmedLine.slice(5).trim()
  if (!isSseDataPayload(dataPayload) || !payloadLooksComplete(dataPayload)) return ""
  return dataPayload
}

function looksLikeSseFieldPrefix(textValue) {
  const trimmedValue = String(textValue ?? "").trimStart()
  if (!trimmedValue) return true
  for (const fieldPrefix of [":", "id:", "event:", "retry:", "data:"]) {
    if (fieldPrefix.startsWith(trimmedValue) || trimmedValue.startsWith(fieldPrefix)) return true
  }
  return false
}

function streamTimeoutError(timeoutMs) {
  const timeoutSeconds = Math.max(1, Math.round(Number(timeoutMs) / 1000))
  const timeoutError = new Error(`上游流式响应 ${timeoutSeconds} 秒没有新数据`)
  timeoutError.name = "TimeoutError"
  timeoutError.status = 504
  return timeoutError
}

function readChunkWithTimeout(reader, timeoutMs, signal) {
  const timeoutValue = Number(timeoutMs) || 0
  if (timeoutValue <= 0 && !signal) return reader.read()
  return new Promise((resolveRead, rejectRead) => {
    let settledRead = false
    const finishRead = (completeRead, readResult) => {
      if (settledRead) return
      settledRead = true
      if (timeoutTimer) clearTimeout(timeoutTimer)
      signal?.removeEventListener?.("abort", onAbort)
      if (completeRead) resolveRead(readResult)
      else rejectRead(readResult)
    }
    const timeoutTimer =
      timeoutValue > 0 ? setTimeout(() => finishRead(false, streamTimeoutError(timeoutValue)), timeoutValue) : null
    const onAbort = () => finishRead(false, signal.reason || new DOMException("The operation was aborted", "AbortError"))
    if (signal) {
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener("abort", onAbort, { once: true })
    }
    reader.read().then(
      (readResult) => finishRead(true, readResult),
      (readError) => finishRead(false, readError),
    )
  })
}

export function classifyResponseText(rawText) {
  const responseText = String(rawText ?? "")
  const trimmedText = responseText.trim()
  if (!trimmedText) return "empty"
  for (const rawLine of responseText.split(/\r?\n/)) {
    const trimmedLine = rawLine.trim()
    if (!trimmedLine.startsWith("data:")) continue
    const dataPayload = trimmedLine.slice(5).trim()
    if (isSseDataPayload(dataPayload)) return "sse"
  }
  if (trimmedText.startsWith("{") || trimmedText.startsWith("[")) {
    try {
      JSON.parse(trimmedText)
      return "json"
    } catch {}
  }
  return "plain"
}

export async function readSse(body, onPayload, { idleTimeoutMs = 0, firstPacketTimeoutMs = 0, signal } = {}) {
  if (!body) return
  const reader = body.getReader()
  const textDecoder = new TextDecoder()
  let lineBuffer = ""
  let pendingDataLines = []
  let sawAnyPayload = false
  let stopped = false

  const dispatchPayload = (payload) => {
    if (stopped) return
    sawAnyPayload = true
    const callbackResult = onPayload(payload)
    if (payload === "[DONE]" || callbackResult === true) stopped = true
  }
  const flushPendingData = () => {
    if (!pendingDataLines.length) return
    const combinedPayload = pendingDataLines.join("\n")
    pendingDataLines = []
    dispatchPayload(combinedPayload)
  }
  const handleLine = (line) => {
    const trimmedLine = line.trim()
    if (!trimmedLine) {
      flushPendingData()
      return
    }
    if (
      trimmedLine.startsWith(":") ||
      trimmedLine.startsWith("event:") ||
      trimmedLine.startsWith("id:") ||
      trimmedLine.startsWith("retry:")
    )
      return
    if (trimmedLine.startsWith("data:")) {
      const dataPayload = trimmedLine.slice(5).trim()
      if (!dataPayload && !pendingDataLines.length) return
      pendingDataLines.push(dataPayload)
      const combinedPayload = pendingDataLines.join("\n")
      if (payloadLooksComplete(combinedPayload)) {
        pendingDataLines = []
        dispatchPayload(combinedPayload)
      }
      return
    }
    flushPendingData()
    dispatchPayload(trimmedLine)
  }
  const readWithTimeout = () => {
    const timeoutValue = Number(sawAnyPayload ? idleTimeoutMs : firstPacketTimeoutMs || idleTimeoutMs) || 0
    return readChunkWithTimeout(reader, timeoutValue, signal)
  }

  try {
    for (;;) {
      if (stopped) break
      const { done, value } = await readWithTimeout()
      if (done) {
        lineBuffer += textDecoder.decode()
        const finalLine = lineBuffer
        lineBuffer = ""
        if (finalLine.trim()) handleLine(finalLine)
        flushPendingData()
        break
      }
      lineBuffer += textDecoder.decode(value, { stream: true })
      const lines = lineBuffer.split(/\r?\n/)
      lineBuffer = lines.pop() ?? ""
      for (const line of lines) {
        handleLine(line)
        if (stopped) break
      }
      if (!stopped) {
        const partialPayload = partialSseDataPayloadOf(lineBuffer, pendingDataLines)
        if (partialPayload) {
          lineBuffer = ""
          dispatchPayload(partialPayload)
        }
      }
    }
    if (!stopped && lineBuffer.trim()) handleLine(lineBuffer)
    if (!stopped) flushPendingData()
  } catch (readFailure) {
    try {
      await reader.cancel(readFailure)
    } catch {}
    throw readFailure
  } finally {
    if (stopped) {
      try {
        await reader.cancel()
      } catch {}
    }
  }
}

export async function readResponseStream(
  body,
  onPayload,
  { onPlainText = () => {}, contentType = "", idleTimeoutMs = 0, firstPacketTimeoutMs = 0, signal } = {},
) {
  if (!body) return
  if (String(contentType || "").toLowerCase().includes("text/event-stream")) {
    await readSse(body, onPayload, { idleTimeoutMs, firstPacketTimeoutMs, signal })
    return
  }
  const reader = body.getReader()
  const textDecoder = new TextDecoder()
  let streamMode = "detecting"
  let textBuffer = ""
  let lineBuffer = ""
  let pendingDataLines = []
  let sawAnyPayload = false
  let stopped = false

  const dispatchPayload = (payload) => {
    if (stopped) return
    sawAnyPayload = true
    const callbackResult = onPayload(payload)
    if (payload === "[DONE]" || callbackResult === true) stopped = true
  }
  const flushPendingData = () => {
    if (!pendingDataLines.length) return
    const combinedPayload = pendingDataLines.join("\n")
    pendingDataLines = []
    dispatchPayload(combinedPayload)
  }
  const handleSseLine = (line) => {
    const trimmedLine = line.trim()
    if (!trimmedLine) {
      flushPendingData()
      return
    }
    if (SSE_FIELD_PREFIXES.some((fieldPrefix) => trimmedLine.startsWith(fieldPrefix))) return
    if (trimmedLine.startsWith("data:")) {
      const dataPayload = trimmedLine.slice(5).trim()
      if (!dataPayload && !pendingDataLines.length) return
      pendingDataLines.push(dataPayload)
      const combinedPayload = pendingDataLines.join("\n")
      if (payloadLooksComplete(combinedPayload)) {
        pendingDataLines = []
        dispatchPayload(combinedPayload)
      }
      return
    }
    flushPendingData()
    dispatchPayload(trimmedLine)
  }
  const pushSseText = (textChunk) => {
    lineBuffer += textChunk
    const completeLines = lineBuffer.split(/\r?\n/)
    lineBuffer = completeLines.pop() ?? ""
    for (const lineText of completeLines) {
      handleSseLine(lineText)
      if (stopped) break
    }
    if (!stopped) {
      const partialPayload = partialSseDataPayloadOf(lineBuffer, pendingDataLines)
      if (partialPayload) {
        lineBuffer = ""
        dispatchPayload(partialPayload)
      }
    }
  }
  const emitPlainText = (textChunk) => {
    if (stopped || !textChunk) return
    sawAnyPayload = true
    onPlainText(textChunk)
  }
  const enterSseMode = () => {
    streamMode = "sse"
    const bufferedText = textBuffer
    textBuffer = ""
    if (bufferedText) pushSseText(bufferedText)
  }
  const enterPlainMode = () => {
    streamMode = "plain"
    const bufferedText = textBuffer
    textBuffer = ""
    emitPlainText(bufferedText)
  }
  const processDetecting = (atEnd) => {
    const leadingText = textBuffer.trimStart()
    if (!leadingText) {
      if (atEnd) enterPlainMode()
      return
    }
    if (leadingText.startsWith("{") || leadingText.startsWith("[")) {
      const trimmedBuffer = textBuffer.trim()
      if (trimmedBuffer === "[DONE]") {
        enterSseMode()
        dispatchPayload("[DONE]")
        return
      }
      try {
        JSON.parse(trimmedBuffer)
        streamMode = "json"
        textBuffer = ""
        dispatchPayload(trimmedBuffer)
        stopped = true
        return
      } catch {
        if (atEnd) enterPlainMode()
        return
      }
    }
    const bufferedLines = textBuffer.split(/\r?\n/)
    const partialLine = bufferedLines.pop() ?? ""
    for (const lineText of bufferedLines) {
      const trimmedLine = lineText.trim()
      if (!trimmedLine) continue
      if (trimmedLine.startsWith("data:")) {
        const dataPayload = trimmedLine.slice(5).trim()
        if (isSseDataPayload(dataPayload)) enterSseMode()
        else enterPlainMode()
        return
      }
      if (SSE_FIELD_PREFIXES.some((fieldPrefix) => trimmedLine.startsWith(fieldPrefix))) continue
      enterPlainMode()
      return
    }
    const trimmedPartial = partialLine.trimStart()
    if (!trimmedPartial) {
      if (atEnd) enterPlainMode()
      return
    }
    if (trimmedPartial.startsWith("data:")) {
      const partialPayload = trimmedPartial.slice(5).trim()
      if (!partialPayload) {
        if (atEnd) enterPlainMode()
        return
      }
      if (isSseDataPayload(partialPayload)) enterSseMode()
      else enterPlainMode()
      return
    }
    if (looksLikeSseFieldPrefix(trimmedPartial)) {
      if (atEnd) enterPlainMode()
      return
    }
    enterPlainMode()
  }
  const consumeText = (chunkText) => {
    if (!chunkText || stopped) return
    if (streamMode === "plain") {
      emitPlainText(chunkText)
      return
    }
    if (streamMode === "sse") {
      pushSseText(chunkText)
      return
    }
    textBuffer += chunkText
    processDetecting(false)
  }
  const finishReading = () => {
    if (stopped) return
    if (streamMode === "sse") {
      if (lineBuffer.trim()) handleSseLine(lineBuffer)
      lineBuffer = ""
      if (!stopped) flushPendingData()
      return
    }
    if (streamMode === "detecting") processDetecting(true)
  }

  try {
    for (;;) {
      if (stopped) break
      const timeoutValue = Number(sawAnyPayload ? idleTimeoutMs : firstPacketTimeoutMs || idleTimeoutMs) || 0
      const { done, value } = await readChunkWithTimeout(reader, timeoutValue, signal)
      if (done) {
        const tailText = textDecoder.decode()
        if (tailText) consumeText(tailText)
        if (!stopped) finishReading()
        break
      }
      const chunkText = textDecoder.decode(value, { stream: true })
      consumeText(chunkText)
    }
  } catch (readFailure) {
    try {
      await reader.cancel(readFailure)
    } catch {}
    throw readFailure
  } finally {
    if (stopped) {
      try {
        await reader.cancel()
      } catch {}
    }
  }
}
