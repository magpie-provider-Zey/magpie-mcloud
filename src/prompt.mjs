import { escapeToolMarkup, renderToolManual } from "./tools.mjs"

export const DEFAULT_BUDGET = 14000
export const DEFAULT_HISTORY_BUDGET = 840000
export const HISTORY_OMITTED_MARK = "…[更早的历史已省略]…"

function isImagePart(contentPart) {
  return contentPart?.type === "image_url" || contentPart?.type === "image"
}

export function migrateToolResultImages(messages) {
  const list = Array.isArray(messages) ? messages : []
  const migrated = []
  for (const message of list) {
    if (
      !message ||
      typeof message !== "object" ||
      (message.role !== "tool" && message.role !== "function") ||
      !Array.isArray(message.content)
    ) {
      migrated.push(message)
      continue
    }
    const textParts = []
    const imageParts = []
    for (const contentPart of message.content) {
      if (isImagePart(contentPart)) imageParts.push(contentPart)
      else textParts.push(contentPart)
    }
    if (!imageParts.length) {
      migrated.push(message)
      continue
    }
    migrated.push({ ...message, content: textParts.length ? textParts : "" })
    migrated.push({
      role: "user",
      synthetic: true,
      content: [{ type: "text", text: "工具结果附带的图片：" }, ...imageParts],
    })
  }
  return migrated
}

export function contentToText(content) {
  if (content == null) return ""
  if (typeof content === "string") return escapeToolMarkup(content)
  if (!Array.isArray(content)) return escapeToolMarkup(String(content))
  const parts = []
  for (const contentPart of content) {
    if (!contentPart || typeof contentPart !== "object") continue
    if (contentPart.type === "text" && typeof contentPart.text === "string") parts.push(escapeToolMarkup(contentPart.text))
    else if (isImagePart(contentPart)) parts.push("[图片]")
    else if (contentPart.type === "file" || contentPart.type === "input_file") {
      const fileName = contentPart.filename || contentPart.file?.filename || contentPart.name || ""
      const inlineText = contentPart.text || contentPart.content || contentPart.file?.text
      if (typeof inlineText === "string" && inlineText) parts.push(`【文件 ${escapeToolMarkup(fileName)}】\n${escapeToolMarkup(inlineText)}`)
      else parts.push(`[文件 ${escapeToolMarkup(fileName || "未命名")}]`)
    }
  }
  return parts.join("\n")
}

export function renderMessage(messageRecord) {
  const role = String(messageRecord?.role || "")
  const text = contentToText(messageRecord?.content)
  if (role === "user") return text ? `用户：${text}` : ""
  if (role === "assistant") {
    const toolCallNotes = (messageRecord?.tool_calls || []).map(
      (toolCall) =>
        `【工具调用 id=${escapeToolMarkup(toolCall.id)} name=${escapeToolMarkup(toolCall.function?.name)}】${escapeToolMarkup(toolCall.function?.arguments || "{}")}`,
    )
    const messageBody = [text, ...toolCallNotes].filter(Boolean).join("\n")
    return messageBody ? `助手：${messageBody}` : ""
  }
  if (role === "tool" || role === "function") {
    const callIdSuffix = messageRecord?.tool_call_id ? ` id=${escapeToolMarkup(messageRecord.tool_call_id)}` : ""
    const toolNameSuffix = messageRecord?.name ? ` name=${escapeToolMarkup(messageRecord.name)}` : ""
    return `【工具结果${callIdSuffix}${toolNameSuffix}】\n${text || "（空）"}`
  }
  return text
}

const MESSAGE_SEPARATOR = "\n\n"

function joinedLengthOf(renderedEntries) {
  if (!renderedEntries.length) return 0
  const characterCount = renderedEntries.reduce(
    (lengthSum, renderedEntry) => lengthSum + renderedEntry.messageText.length,
    0,
  )
  return characterCount + MESSAGE_SEPARATOR.length * (renderedEntries.length - 1)
}

function truncatedText(text, maxLength) {
  if (text.length <= maxLength) return text
  const marker = "\n…[内容已截断]…\n"
  const availableLength = Math.max(0, maxLength - marker.length)
  const headLength = Math.ceil(availableLength * 0.6)
  const tailLength = Math.max(0, availableLength - headLength)
  return `${text.slice(0, headLength)}${marker}${tailLength ? text.slice(-tailLength) : ""}`
}

function fitEntriesToBudget(entries, budget) {
  const fittedEntries = entries.map((renderedEntry) => ({ ...renderedEntry }))
  let totalLength = joinedLengthOf(fittedEntries)
  for (let trimAttempt = 0; trimAttempt < 12 && totalLength > budget; trimAttempt++) {
    let largestEntry = null
    for (const renderedEntry of fittedEntries) {
      if (renderedEntry.messageText.length <= 200) continue
      if (!largestEntry || renderedEntry.messageText.length > largestEntry.messageText.length) {
        largestEntry = renderedEntry
      }
    }
    if (!largestEntry) break
    const targetLength = Math.max(200, largestEntry.messageText.length - (totalLength - budget) - 8)
    if (targetLength >= largestEntry.messageText.length) break
    const nextText = truncatedText(largestEntry.messageText, targetLength)
    totalLength += nextText.length - largestEntry.messageText.length
    largestEntry.messageText = nextText
  }
  return fittedEntries
}

export function buildDialogue(messages, { budget = DEFAULT_BUDGET } = {}) {
  const characterBudget = Math.max(1, Number(budget) || DEFAULT_BUDGET)
  const messageList = migrateToolResultImages(messages).filter(
    (messageRecord) => messageRecord && messageRecord.role && messageRecord.role !== "system",
  )
  const firstUserIndex = messageList.findIndex((messageRecord) => messageRecord.role === "user" && !messageRecord.synthetic)
  const lastRealUserIndex = messageList.findLastIndex((messageRecord) => messageRecord.role === "user" && !messageRecord.synthetic)
  const originalLastMessageIndex = messageList.length - 1
  const lastMessage = messageList.at(-1)
  if (lastMessage?.role === "tool" || lastMessage?.role === "function") {
    messageList.push({ role: "user", content: "请根据上面的工具结果回答我。" })
  }
  const renderedEntries = messageList
    .map((messageRecord) => renderMessage(messageRecord))
    .map((messageText, messageIndex) => ({ messageIndex, messageText }))
    .filter((renderedEntry) => renderedEntry.messageText)
  if (!renderedEntries.length) return ""

  const requiredMessageIndexes = new Set([
    firstUserIndex,
    lastRealUserIndex,
    originalLastMessageIndex,
    messageList.length - 1,
  ])
  const requiredEntries = renderedEntries.filter((renderedEntry) =>
    requiredMessageIndexes.has(renderedEntry.messageIndex),
  )
  const requiredIndexSet = new Set(requiredEntries.map((renderedEntry) => renderedEntry.messageIndex))
  const selectedEntries = requiredEntries.slice()
  let selectedLength = joinedLengthOf(selectedEntries)

  for (let entryPosition = renderedEntries.length - 1; entryPosition >= 0; entryPosition--) {
    const renderedEntry = renderedEntries[entryPosition]
    if (requiredIndexSet.has(renderedEntry.messageIndex)) continue
    const addedLength = renderedEntry.messageText.length + (selectedEntries.length ? MESSAGE_SEPARATOR.length : 0)
    if (selectedLength + addedLength > characterBudget) continue
    selectedEntries.push(renderedEntry)
    selectedLength += addedLength
  }

  selectedEntries.sort((leftEntry, rightEntry) => leftEntry.messageIndex - rightEntry.messageIndex)
  const fittedEntries = fitEntriesToBudget(selectedEntries, characterBudget)
  return fittedEntries.map((renderedEntry) => renderedEntry.messageText).join(MESSAGE_SEPARATOR)
}

export function buildSystemPrompt({ system = "", tools = [], required = false, requestId = "" } = {}) {
  const parts = []
  const systemText = escapeToolMarkup(String(system || "").trim())
  if (systemText) parts.push(systemText)
  const toolManual = renderToolManual(tools, { required, requestId })
  if (toolManual) parts.push(toolManual)
  if (toolManual) {
    parts.push("需要动手时直接输出工具调用标记，不要只描述你要做什么；拿不到工具结果就不要编造结果。")
  }
  return parts.join("\n\n")
}

export function buildHistoryText(messages, { budget = DEFAULT_HISTORY_BUDGET } = {}) {
  const characterBudget = Math.max(1, Number(budget) || DEFAULT_HISTORY_BUDGET)
  const messageList = migrateToolResultImages(messages).filter(
    (messageRecord) => messageRecord && messageRecord.role && messageRecord.role !== "system",
  )
  const lastUserIndex = messageList.findLastIndex((messageRecord) => messageRecord.role === "user" && !messageRecord.synthetic)
  if (lastUserIndex <= 0) return ""
  const historyMessages = messageList.slice(0, lastUserIndex)
  const historyText = historyMessages.map((messageRecord) => renderMessage(messageRecord)).filter(Boolean).join(MESSAGE_SEPARATOR)
  if (historyText.length <= characterBudget) return historyText
  const availableLength = Math.max(0, characterBudget - HISTORY_OMITTED_MARK.length - MESSAGE_SEPARATOR.length)
  if (!availableLength) return HISTORY_OMITTED_MARK.slice(0, characterBudget)
  return `${HISTORY_OMITTED_MARK}${MESSAGE_SEPARATOR}${historyText.slice(-availableLength)}`
}

export function buildCurrentTurnText(messages, { budget = DEFAULT_BUDGET } = {}) {
  const messageList = migrateToolResultImages(messages).filter(
    (messageRecord) => messageRecord && messageRecord.role && messageRecord.role !== "system",
  )
  const lastUserIndex = messageList.findLastIndex((messageRecord) => messageRecord.role === "user" && !messageRecord.synthetic)
  const currentTurnStart = lastUserIndex < 0 ? 0 : lastUserIndex
  return buildDialogue(messageList.slice(currentTurnStart), { budget })
}

export function buildTurnPayload(messages, { historyBudget = DEFAULT_HISTORY_BUDGET, turnBudget = DEFAULT_BUDGET } = {}) {
  return {
    historyText: buildHistoryText(messages, { budget: historyBudget }),
    dialogueText: buildCurrentTurnText(messages, { budget: turnBudget }),
  }
}

export function buildPromptText({ system = "", tools = [], required = false, historyText = "", reminderText = "", requestId = "" } = {}) {
  return [
    buildSystemPrompt({ system, tools, required, requestId }),
    escapeToolMarkup(String(historyText || "").trim()),
    String(reminderText || "").trim(),
  ]
    .filter(Boolean)
    .join("\n\n")
}
