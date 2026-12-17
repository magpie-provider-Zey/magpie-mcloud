import { randomUUID } from "node:crypto"

export function randomRequestId() {
  return randomUUID().replaceAll("-", "")
}

export function toolCallReminder(requestId) {
  const expectedRequestId = String(requestId || "")
  return `上一轮没有给出可执行的工具调用。请只输出 <tool_call request_id="${expectedRequestId}">{"name":"工具名","arguments":{}}</tool_call> 这一种标记。不要使用 DSML 或其他标签。`
}

export const MARKER_OPEN = "<tool_call>"
export const MARKER_CLOSE = "</tool_call>"
const WRAPPER_RE = /<\/?tool_calls\s*>/gi
const TOOL_TAG_PATTERN = /<(\/?)(tool_call|tool_calls|invoke|parameter|arg_value)\b/gi

export function escapeToolMarkup(text) {
  return String(text ?? "").replace(TOOL_TAG_PATTERN, "&lt;$1$2")
}

export function hasToolMarker(text) {
  return /<tool_call\b|<invoke\b|<\/tool_calls>/i.test(String(text ?? ""))
}

export function selectToolsForChoice(tools, toolChoice) {
  const declaredTools = Array.isArray(tools) ? tools : []
  if (toolChoice === "none" || declaredTools.length === 0) return { tools: [], required: false }
  if (toolChoice && typeof toolChoice === "object") {
    const chosenName = String(toolChoice.function?.name || toolChoice.name || "")
    const chosenTools = chosenName
      ? declaredTools.filter((toolDefinition) => (toolDefinition?.function || toolDefinition || {}).name === chosenName)
      : []
    return { tools: chosenTools.length ? chosenTools : declaredTools, required: true }
  }
  return { tools: declaredTools, required: toolChoice === "required" }
}

function stripToolMarkup(text) {
  return String(text ?? "")
    .replace(/<tool_call(\s[^>]*)?>\s*([\s\S]*?)\s*<\/tool_call>/g, "")
    .replace(/<invoke(\s[^>]*)?>\s*([\s\S]*?)\s*<\/invoke>/g, "")
    .replace(WRAPPER_RE, "")
    .replace(/<\/?(?:arg_value|parameter)\b[^>]*>/gi, "")
    .replace(/```[a-zA-Z0-9_-]*[\s]*```/g, "")
    .replace(/(^|\n)[ \t]*```[a-zA-Z0-9_-]*[ \t]*$/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

export function renderToolManual(tools, { required = false, requestId = "" } = {}) {
  if (!Array.isArray(tools) || !tools.length) return ""
  const expectedRequestId = String(requestId || randomRequestId())
  const lines = tools.map((toolDefinition) => {
    const toolFunction = toolDefinition?.function || toolDefinition || {}
    const parameterSchemaJson = toolFunction.parameters
      ? JSON.stringify(toolFunction.parameters)
      : '{"type":"object","properties":{}}'
    return `- ${toolFunction.name}：${String(toolFunction.description || "（无描述）").replace(/\s+/g, " ")}\n  参数 schema：${parameterSchemaJson}`
  })
  return [
    "## 工具调用",
    "",
    `本次请求的 request_id="${expectedRequestId}"，每个工具调用标记都必须带匹配的 request_id 属性。**需要调用时**，直接输出（可连续多行、每行一个）：`,
    `<tool_call request_id="${expectedRequestId}">{"name":"工具名","arguments":{参数对象}}</tool_call>`,
    "",
    "可用的工具：",
    ...lines,
    "",
    "规则：",
    "1. `arguments` 必须是合法 JSON 对象，字段名严格按上面的 schema，必填项不能缺；",
    "2. 标记必须原样写出，request_id 属性必须与本次请求的 request_id 完全一致，缺失或不匹配的标记不会被解析；不要放进代码块、不要转义、不要在标记前后加解释性的话；",
    "3. 一次可以调用多个工具（每行一个标记）；",
    "4. 不需要动手、只需要回答时，**不要**输出标记；",
    "5. 你会拿到形如 `【工具结果 id=… name=…】` 的回灌内容，据此继续；不要假装自己已经执行过。",
    "6. 只使用上面这一种标记。不要使用 DSML、invoke、parameter、arg_value 等标签。",
    ...(required ? ["7. 本轮必须调用工具：先输出带匹配 request_id 的工具调用标记，不要只回答文字。"] : []),
  ].join("\n")
}

export function createMarkerSplitter({ enabled = true } = {}) {
  let fullText = ""
  let emittedLength = 0
  let markerIndex = -1

  const isMarkerPrefix = (tailText) =>
    MARKER_OPEN.startsWith(tailText) ||
    "<tool_call".startsWith(tailText) ||
    "<tool_calls>".startsWith(tailText) ||
    "<invoke".startsWith(tailText) ||
    "<｜".startsWith(tailText)

  return {
    push(accumulatedText) {
      fullText = String(accumulatedText ?? "")
      if (!enabled) {
        if (fullText.length <= emittedLength) return ""
        const deltaText = fullText.slice(emittedLength)
        emittedLength = fullText.length
        return deltaText
      }
      if (markerIndex < 0) {
        const markerCandidates = [MARKER_OPEN, "<tool_call", "<tool_calls>", "<invoke"]
          .map((markerText) => fullText.indexOf(markerText))
          .filter((candidateIndex) => candidateIndex >= 0)
        if (markerCandidates.length > 0) markerIndex = Math.min(...markerCandidates)
      }
      let safeEnd = markerIndex >= 0 ? markerIndex : fullText.length
      if (markerIndex < 0) {
        for (let prefixLength = 1; prefixLength <= Math.min(MARKER_OPEN.length - 1, safeEnd); prefixLength++) {
          if (isMarkerPrefix(fullText.slice(safeEnd - prefixLength))) {
            safeEnd -= prefixLength
            break
          }
        }
      }
      if (safeEnd <= emittedLength) return ""
      const deltaText = fullText.slice(emittedLength, safeEnd)
      emittedLength = safeEnd
      return deltaText
    },
    flush() {
      const safeEnd = enabled && markerIndex >= 0 ? markerIndex : fullText.length
      if (safeEnd <= emittedLength) return ""
      const deltaText = fullText.slice(emittedLength, safeEnd)
      emittedLength = safeEnd
      return deltaText
    },
    get text() {
      return fullText
    },
  }
}

function attributeOf(attributes, name) {
  if (!attributes) return ""
  const pattern = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i")
  const match = pattern.exec(attributes)
  return match ? (match[1] ?? match[2] ?? "") : ""
}

function parsedJsonObject(text) {
  const sourceText = String(text || "").trim()
  try {
    const parsedValue = JSON.parse(sourceText)
    return parsedValue && typeof parsedValue === "object" && !Array.isArray(parsedValue) ? parsedValue : null
  } catch {
    const innerJson = sourceText.match(/\{[\s\S]*\}/)
    if (!innerJson) return null
    try {
      const parsedValue = JSON.parse(innerJson[0])
      return parsedValue && typeof parsedValue === "object" && !Array.isArray(parsedValue) ? parsedValue : null
    } catch {
      return null
    }
  }
}

function splitLeadingJson(text) {
  const sourceText = String(text ?? "").trimStart()
  if (!sourceText.startsWith("{")) return null
  let depth = 0
  let insideString = false
  let escaped = false
  for (let index = 0; index < sourceText.length; index += 1) {
    const char = sourceText[index]
    if (insideString) {
      if (escaped) escaped = false
      else if (char === "\\") escaped = true
      else if (char === '"') insideString = false
      continue
    }
    if (char === '"') {
      insideString = true
      continue
    }
    if (char === "{") depth += 1
    else if (char === "}") {
      depth -= 1
      if (depth === 0) return { jsonText: sourceText.slice(0, index + 1), rest: sourceText.slice(index + 1) }
    }
  }
  return null
}

function parameterValue(text) {
  const sourceText = String(text ?? "").trim()
  if (!sourceText) return ""
  if (/^(?:\{|\[|true$|false$|null$|-?\d)/.test(sourceText)) {
    try {
      return JSON.parse(sourceText)
    } catch {}
  }
  return sourceText
}

export function extractToolCalls(text, tools, options = {}) {
  const sourceText = String(text ?? "")
  const expectedRequestId = String(
    typeof options === "string" ? options : (options?.requestId ?? options?.request_id ?? ""),
  ).trim()
  const availableToolNames = new Set(
    (tools || []).map((toolDefinition) => (toolDefinition?.function || toolDefinition || {}).name).filter(Boolean),
  )
  if (!availableToolNames.size || (!sourceText.includes("<tool_call") && !sourceText.includes("<invoke")))
    return { calls: [], text: stripToolMarkup(sourceText), rejected: [] }

  const calls = []
  const rejected = []

  const requestIdErrorOf = (requestId, label) => {
    if (!expectedRequestId) return `${label || "(无名)"}：缺少期望的 request_id，拒绝解析工具调用`
    if (!requestId) return `${label || "(无名)"}：工具调用标记缺少 request_id`
    if (requestId !== expectedRequestId) return `${label || "(无名)"}：工具调用标记的 request_id 不匹配`
    return ""
  }

  const addCall = (toolName, argumentValue) => {
    const resolvedName = String(toolName || "").trim()
    if (!availableToolNames.has(resolvedName)) {
      rejected.push(`${resolvedName || "(无名)"} 不在客户端声明的工具里`)
      return
    }
    const argumentsJson = typeof argumentValue === "string" ? argumentValue : JSON.stringify(argumentValue ?? {})
    const argumentError = validateArguments(argumentsJson)
    if (argumentError) {
      rejected.push(`${resolvedName}：${argumentError}：${String(argumentsJson ?? "").trim().slice(0, 160)}`)
      return
    }
    calls.push({
      id: `call_${calls.length + 1}_${Math.random().toString(36).slice(2, 8)}`,
      name: resolvedName,
      arguments: argumentsJson,
    })
  }

  const parseInvoke = (attributes, body, fallbackName = "") => {
    const toolName = attributeOf(attributes, "name") || fallbackName
    const argumentsObject = {}
    let parameterCount = 0
    const parameterPattern = /<parameter(\s[^>]*)?>\s*([\s\S]*?)\s*<\/parameter>/g
    let parameterMatch
    while ((parameterMatch = parameterPattern.exec(body))) {
      const parameterName = attributeOf(parameterMatch[1], "name")
      if (!parameterName) continue
      argumentsObject[parameterName] = parameterValue(parameterMatch[2])
      parameterCount++
    }
    if (parameterCount > 0) {
      addCall(toolName, argumentsObject)
      return
    }
    const parsedValue = parsedJsonObject(body)
    if (parsedValue) {
      const argumentValue = parsedValue.arguments ?? parsedValue.args ?? parsedValue.parameters ?? parsedValue
      addCall(toolName || parsedValue.name || parsedValue.tool, argumentValue)
      return
    }
    rejected.push(`${toolName || "(无名)"}：工具调用内容无法解析`)
  }

  let remainingText = sourceText.replace(WRAPPER_RE, "")
  remainingText = remainingText.replace(/<tool_call(\s[^>]*)?>\s*([\s\S]*?)\s*<\/tool_call>/g, (_fullMatch, attributes, body) => {
    const attributeName = attributeOf(attributes, "name")
    const hasInvoke = /<invoke\b/i.test(body)
    const parsedValue = hasInvoke ? null : parsedJsonObject(body)
    const invokeTag = hasInvoke ? /<invoke(\s[^>]*)?>/i.exec(body) : null
    const blockRequestId =
      attributeOf(attributes, "request_id") ||
      attributeOf(invokeTag?.[1], "request_id") ||
      parsedValue?.request_id ||
      parsedValue?.requestId ||
      ""
    const requestIdError = requestIdErrorOf(blockRequestId, attributeName || parsedValue?.name || parsedValue?.tool)
    if (requestIdError) {
      rejected.push(requestIdError)
      return ""
    }
    if (hasInvoke) {
      const invokePattern = /<invoke(\s[^>]*)?>\s*([\s\S]*?)\s*<\/invoke>/g
      let invokeMatch
      while ((invokeMatch = invokePattern.exec(body))) {
        parseInvoke(invokeMatch[1], invokeMatch[2], attributeName)
      }
      return ""
    }
    if (!parsedValue) {
      rejected.push(
        `${attributeName || "(无名)"}：工具调用内容不是合法 JSON（应为 {"name":"工具名","arguments":{…}}）：${String(body || "").trim().slice(0, 160)}`,
      )
      return ""
    }
    const toolName = parsedValue.name || parsedValue.tool || parsedValue.function?.name || attributeName
    const argumentValue =
      parsedValue.arguments ?? parsedValue.args ?? parsedValue.parameters ?? parsedValue.function?.arguments ?? parsedValue
    addCall(toolName, argumentValue)
    return ""
  })

  remainingText = remainingText.replace(/<invoke(\s[^>]*)?>\s*([\s\S]*?)\s*<\/invoke>/g, (_fullMatch, attributes, body) => {
    const parsedValue = parsedJsonObject(body)
    const blockRequestId =
      attributeOf(attributes, "request_id") || parsedValue?.request_id || parsedValue?.requestId || ""
    const requestIdError = requestIdErrorOf(blockRequestId, attributeOf(attributes, "name") || parsedValue?.name)
    if (requestIdError) {
      rejected.push(requestIdError)
      return ""
    }
    parseInvoke(attributes, body)
    return ""
  })

  while (true) {
    const openMatch = /<tool_call(\s[^>]*)?>/i.exec(remainingText)
    if (!openMatch) break
    const bodyStart = openMatch.index + openMatch[0].length
    const split = splitLeadingJson(remainingText.slice(bodyStart))
    if (!split) break
    const parsedValue = parsedJsonObject(split.jsonText)
    if (!parsedValue) break
    const attributeName = attributeOf(openMatch[1], "name")
    const blockRequestId =
      attributeOf(openMatch[1], "request_id") || parsedValue.request_id || parsedValue.requestId || ""
    const requestIdError = requestIdErrorOf(blockRequestId, attributeName || parsedValue.name || parsedValue.tool)
    if (requestIdError) {
      rejected.push(requestIdError)
      remainingText = remainingText.slice(0, openMatch.index) + split.rest
      continue
    }
    const toolName = parsedValue.name || parsedValue.tool || parsedValue.function?.name || attributeName
    const argumentValue =
      parsedValue.arguments ?? parsedValue.args ?? parsedValue.parameters ?? parsedValue.function?.arguments ?? parsedValue
    addCall(toolName, argumentValue)
    remainingText = remainingText.slice(0, openMatch.index) + split.rest
  }

  return {
    calls,
    text: stripToolMarkup(remainingText),
    rejected,
  }
}

export function validateArguments(argsJson) {
  let argumentObject
  try {
    argumentObject = typeof argsJson === "string" ? JSON.parse(argsJson) : argsJson
  } catch {
    return "参数不是合法 JSON 对象"
  }
  if (!argumentObject || typeof argumentObject !== "object" || Array.isArray(argumentObject))
    return "参数必须是 JSON 对象"
  return ""
}
