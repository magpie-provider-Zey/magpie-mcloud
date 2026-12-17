import {
  UpstreamError,
  configuredFirstPacketTimeoutMs,
  configuredStreamIdleTimeoutMs,
  postChat,
} from "./api.mjs"
import { DEFAULT_BUDGET, DEFAULT_HISTORY_BUDGET, buildPromptText, buildTurnPayload } from "./prompt.mjs"
import { redactSummary, redactText } from "./redact.mjs"
import {
  IMAGE_COMMAND,
  OVER_LIMIT_CODE,
  SUB_COMMAND_NAMES,
  appendDelta,
  commandLabelOf,
  parseFrame,
  readResponseStream,
} from "./protocol.mjs"
import { createMarkerSplitter, escapeToolMarkup, extractToolCalls, hasToolMarker, randomRequestId, toolCallReminder } from "./tools.mjs"

const EMPTY_RETRY_DELAYS_MS = [600, 1500]

function sleepBeforeEmptyRetry(retryIndex) {
  return new Promise((resolve) => setTimeout(resolve, EMPTY_RETRY_DELAYS_MS[retryIndex - 1] || 1500))
}

const HELD_OUTPUT_LIMIT = 64
const BROKEN_MARKUP_PATTERN = /<\/?(?:arg_value|DSML|invoke|parameter)\b/i

function isCjkCodeUnit(codeUnit) {
  return (codeUnit >= 0x3400 && codeUnit <= 0x9fff) || (codeUnit >= 0xf900 && codeUnit <= 0xfaff)
}

export function estimateTokens(text) {
  const sourceText = String(text || "")
  let cjkCount = 0
  for (let characterIndex = 0; characterIndex < sourceText.length; characterIndex++) {
    if (isCjkCodeUnit(sourceText.charCodeAt(characterIndex))) cjkCount++
  }
  return Math.round(cjkCount + (sourceText.length - cjkCount) / 4)
}

export async function errorFromResponse(upstreamResponse) {
  const errorBodyText = await upstreamResponse.text().catch(() => "")
  let errorBodyJson = null
  try {
    errorBodyJson = JSON.parse(errorBodyText)
  } catch {}
  const rawMessage = String(
    errorBodyJson?.message ||
      errorBodyJson?.msg ||
      errorBodyJson?.error?.message ||
      errorBodyText.slice(0, 300) ||
      `HTTP ${upstreamResponse.status}`,
  )
  return new UpstreamError(redactSummary(rawMessage, 300), {
    status: upstreamResponse.status,
    code: String(errorBodyJson?.code || ""),
    body: redactText(errorBodyText.slice(0, 2000)),
    headers: upstreamResponse.headers,
  })
}

function cardMessage(cardCopy, command, subCommand) {
  const label = cardLabelOf(command, subCommand)
  const header = label ? `【云盘卡片 ${label}】` : "【云盘卡片】"
  if (cardCopy) return `${header}${cardCopy}`
  return `${header}上游只返回了卡片指令，没有卡片文案；这类卡片需要在中国移动云盘 App 里操作。`
}

function cardLabelOf(command, subCommand) {
  const subName = SUB_COMMAND_NAMES[String(subCommand || "")] || ""
  if (command && subCommand) return subName ? `${command}/${subCommand}（${subName}）` : `${command}/${subCommand}`
  return commandLabelOf(command, subCommand) || String(command || "")
}

function intentionCommandOf(command) {
  return command && command !== "000" && command !== IMAGE_COMMAND ? command : ""
}

export const _internal = { cardMessage, intentionCommandOf }

export async function runTurn(opts) {
  const {
    authorization,
    userId,
    messages,
    tools = [],
    toolsRequired = false,
    system = "",
    thinking = false,
    webSearch = false,
    stripToolMarkers = false,
    sessionId = "",
    attachment,
    signal,
    fetchImpl = fetch,
    onDelta = () => {},
    onReasoning = () => {},
    onModel = () => {},
    idleTimeoutMs = configuredStreamIdleTimeoutMs(),
    firstPacketTimeoutMs = configuredFirstPacketTimeoutMs(),
  } = opts

  let budget = Number(opts.budget) || DEFAULT_BUDGET
  let historyBudget = Number(opts.historyBudget) || DEFAULT_HISTORY_BUDGET
  let reminderUsed = false
  let reminderText = ""
  let emptyRetryCount = 0
  const maxRetry = 2
  const requestId = randomRequestId()

  for (let attempt = 0; ; attempt++) {
    const { historyText, dialogueText } = buildTurnPayload(messages, { historyBudget, turnBudget: budget })
    const promptText = buildPromptText({ system, tools, required: toolsRequired, historyText, reminderText, requestId })
    const { res: upstreamResponse } = await postChat({
      authorization,
      userId,
      dialogue: dialogueText,
      prompt: promptText,
      thinking,
      webSearch,
      sessionId,
      attachment,
      signal,
      fetchImpl,
      timeoutMs: firstPacketTimeoutMs,
    })

    const contentType = (upstreamResponse.headers.get("content-type") || "").toLowerCase()
    if (!upstreamResponse.ok || contentType.includes("application/json"))
      throw await errorFromResponse(upstreamResponse)
    if (!upstreamResponse.body) {
      const streamError = new Error("上游没有返回流（body 为空）")
      streamError.status = 502
      throw streamError
    }

    const holdsToolOutput = tools.length > 0 || stripToolMarkers
    const splitter = createMarkerSplitter({ enabled: holdsToolOutput })
    let accumulatedText = ""
    let reasoning = ""
    let error = ""
    let code = ""
    let model = ""
    let resolvedSessionId = sessionId
    let emitted = false
    let card = false
    let cardCopy = ""
    let command = ""
    let subCommand = ""
    let resultType = 0
    let holdBody = false
    const images = []
    let heldOutput = ""

    const flushHeldOutput = () => {
      if (!heldOutput) return
      onDelta(heldOutput)
      emitted = true
      heldOutput = ""
    }

    const applyTextDelta = (textDelta) => {
      if (!textDelta) return
      accumulatedText = appendDelta(accumulatedText, textDelta)
      const deltaText = splitter.push(accumulatedText)
      if (!deltaText) return
      if (!holdsToolOutput && !holdBody) {
        emitted = true
        onDelta(deltaText)
      } else {
        heldOutput += deltaText
        if (!holdBody && heldOutput.length >= HELD_OUTPUT_LIMIT) flushHeldOutput()
      }
    }

    const handleFramePayload = (framePayload) => {
      const frame = parseFrame(framePayload)
      if (!frame || frame.skip) return frame?.done === true
      if (frame.error) {
        error = frame.error
        code = frame.code || ""
      }
      if (frame.model && frame.model !== model) {
        model = frame.model
        onModel(model)
      }
      if (frame.sessionId) resolvedSessionId = frame.sessionId
      if (frame.command) command = frame.command
      if (frame.subCommand) subCommand = frame.subCommand
      if (frame.resultType) resultType = frame.resultType
      if (frame.command === IMAGE_COMMAND) holdBody = true
      if (frame.card) {
        card = true
        if (frame.cardCopy) cardCopy = frame.cardCopy
      }
      for (const imageEntry of frame.images || []) {
        if (!images.some((existingImage) => existingImage.url === imageEntry.url)) images.push(imageEntry)
      }
      if (frame.reasoning && !error) {
        reasoning = appendDelta(reasoning, frame.reasoning)
        onReasoning(frame.reasoning)
      }
      if (frame.text) applyTextDelta(frame.text)
      return frame.done === true
    }
    await readResponseStream(
      upstreamResponse.body,
      handleFramePayload,
      { onPlainText: applyTextDelta, contentType, idleTimeoutMs, firstPacketTimeoutMs, signal },
    )

    if (error && code === OVER_LIMIT_CODE && !emitted && attempt < maxRetry && budget > 2000) {
      budget = Math.max(2000, Math.floor(budget / 2))
      historyBudget = Math.max(2000, Math.floor(historyBudget / 2))
      continue
    }

    const flushedTail = splitter.flush()
    if (flushedTail) heldOutput += flushedTail

    const bodyText = splitter.text
    const { calls, text, rejected } = extractToolCalls(bodyText, tools, { requestId })
    const commandLabel = command ? commandLabelOf(command, subCommand) : ""
    const intentionCommand = intentionCommandOf(command)
    const isImageTurn = command === IMAGE_COMMAND || resultType === 4
    const heldLooksBroken = BROKEN_MARKUP_PATTERN.test(heldOutput)
    const needsReminder =
      !error &&
      tools.length > 0 &&
      !isImageTurn &&
      calls.length === 0 &&
      rejected.length === 0 &&
      !reminderUsed &&
      !emitted &&
      !card &&
      !intentionCommand &&
      !reasoning.trim() &&
      (heldOutput === "" || heldLooksBroken || !text.trim())

    if (!error && tools.length > 0 && rejected.length > 0 && !reminderUsed && !emitted && !reasoning.trim()) {
      reminderUsed = true
      reminderText = `上一轮工具调用被拒绝：${escapeToolMarkup(rejected.join("；"))}。请修正参数后只输出一次带 request_id="${requestId}" 的 <tool_call request_id="${requestId}"> 标记。`
      continue
    }

    if (needsReminder) {
      reminderUsed = true
      reminderText = toolCallReminder(requestId)
      continue
    }

    if (
      !error &&
      !card &&
      !intentionCommand &&
      !holdBody &&
      images.length === 0 &&
      !emitted &&
      !text.trim() &&
      calls.length === 0 &&
      rejected.length === 0 &&
      !reasoning.trim() &&
      emptyRetryCount < 1
    ) {
      emptyRetryCount++
      await sleepBeforeEmptyRetry(emptyRetryCount)
      continue
    }

    if (holdsToolOutput && !holdBody) flushHeldOutput()

    let finalError = error
    let cardText = ""
    if (!finalError && rejected.length > 0) {
      finalError = `工具调用被拒绝：${rejected.join("；")}`
    }
    if (!finalError && !text.trim() && calls.length === 0 && images.length === 0) {
      if (holdBody) {
        finalError = `上游返回文生图指令（${commandLabel || IMAGE_COMMAND}），但没有给出可用的提示词`
      } else if (card) {
        cardText = cardMessage(cardCopy, command, subCommand)
      } else if (stripToolMarkers && hasToolMarker(bodyText)) {
        finalError = "tool_choice=none：上游返回了工具调用标记，插件已按 none 移除，没有可显示的正文"
      } else if (reasoning.trim()) {
        finalError = "上游只返回了思考内容，没有回答正文"
      } else {
        finalError = "上游没有返回正文"
      }
    }

    return {
      text: finalError ? text : text.trim() ? text : cardText,
      emitted,
      reasoning,
      toolCalls: finalError ? [] : calls,
      images,
      command,
      subCommand,
      commandLabel,
      intentionCommand,
      resultType,
      model,
      sessionId: resolvedSessionId,
      error: finalError || "",
      code: finalError ? code : "",
      card,
      cardCopy,
      rejected,
      budget,
      historyBudget,
      promptText,
      dialogueText,
    }
  }
}
