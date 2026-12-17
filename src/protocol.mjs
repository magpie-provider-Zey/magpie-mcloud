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

function streamTimeoutError(timeoutMs) {
  const timeoutSeconds = Math.max(1, Math.round(Number(timeoutMs) / 1000))
  const timeoutError = new Error(`上游流式响应 ${timeoutSeconds} 秒没有新数据`)
  timeoutError.name = "TimeoutError"
  timeoutError.status = 504
  return timeoutError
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

  try {
    for (;;) {
      if (stopped) break
      const { done, value } = await readWithTimeout()
      if (done) {
        if (lineBuffer.trim()) handleLine(lineBuffer)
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
