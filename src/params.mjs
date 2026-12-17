const UNSUPPORTED_RESPONSE_FORMATS = new Set(["json_object", "json_schema"])
const IGNORED_IMAGE_PARAM_NAMES = Object.freeze(["size", "quality", "style", "background", "output_format"])

function parameterFailure(message) {
  return { ok: false, message }
}

function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0
}

export function validateChatParameters(body = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: true, ignoredParams: [] }
  const ignoredParams = []

  if (body.response_format !== undefined && body.response_format !== null) {
    const formatValue = body.response_format
    if (typeof formatValue !== "object" || Array.isArray(formatValue)) {
      return parameterFailure("response_format 必须是对象，例如 {\"type\":\"text\"}")
    }
    const formatType = String(formatValue.type ?? "").trim()
    if (!formatType) return parameterFailure("response_format 缺少 type")
    if (UNSUPPORTED_RESPONSE_FORMATS.has(formatType)) {
      return parameterFailure(
        `上游灵犀不支持 response_format（${formatType}）：插件不会伪造 JSON 约束，请在提示词里要求 JSON 并自行校验输出`,
      )
    }
    if (formatType !== "text") {
      return parameterFailure(`不支持的 response_format.type：${formatType}；只接受默认文本输出`)
    }
  }

  if (body.max_tokens !== undefined && body.max_tokens !== null) {
    if (!isPositiveInteger(body.max_tokens)) return parameterFailure("max_tokens 必须是正整数")
    ignoredParams.push("max_tokens")
  }
  if (body.max_completion_tokens !== undefined && body.max_completion_tokens !== null) {
    if (!isPositiveInteger(body.max_completion_tokens)) return parameterFailure("max_completion_tokens 必须是正整数")
    ignoredParams.push("max_completion_tokens")
  }
  if (body.temperature !== undefined && body.temperature !== null) {
    if (typeof body.temperature !== "number" || !Number.isFinite(body.temperature) || body.temperature < 0 || body.temperature > 2) {
      return parameterFailure("temperature 必须是 0 到 2 之间的数字")
    }
    ignoredParams.push("temperature")
  }
  if (body.top_p !== undefined && body.top_p !== null) {
    if (typeof body.top_p !== "number" || !Number.isFinite(body.top_p) || body.top_p < 0 || body.top_p > 1) {
      return parameterFailure("top_p 必须是 0 到 1 之间的数字")
    }
    ignoredParams.push("top_p")
  }
  if (body.stop !== undefined && body.stop !== null) {
    const stopValue = body.stop
    const validStopSequences =
      typeof stopValue === "string"
        ? stopValue.length > 0
        : Array.isArray(stopValue) &&
          stopValue.length > 0 &&
          stopValue.length <= 4 &&
          stopValue.every((stopEntry) => typeof stopEntry === "string" && stopEntry.length > 0)
    if (!validStopSequences) return parameterFailure("stop 必须是字符串或 1 到 4 个非空字符串的数组")
    ignoredParams.push("stop")
  }

  return { ok: true, ignoredParams }
}

export function validateImageParameters(body = {}) {
  const rawFormat = body?.response_format
  const responseFormat = rawFormat === undefined || rawFormat === null ? "b64_json" : String(rawFormat)
  if (responseFormat !== "b64_json" && responseFormat !== "url") {
    return parameterFailure('response_format 只支持 "b64_json" 或 "url"')
  }
  const ignoredParams = IGNORED_IMAGE_PARAM_NAMES.filter(
    (paramName) => body?.[paramName] !== undefined && body?.[paramName] !== null,
  )
  return { ok: true, responseFormat, ignoredParams }
}
