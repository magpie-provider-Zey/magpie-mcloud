const REDACT_RULES = [
  [
    /("?(?:authorization|access[_-]?token|refresh[_-]?token|accessToken|refreshToken|token|password|secret|api[_-]?key|apikey)"?\s*[:=]\s*"?)(?:(?:Bearer|Basic)\s+)?[^"\s,;}]+/gi,
    "$1[REDACTED]",
  ],
  [/\b(Basic\s+)[A-Za-z0-9+/=]{8,}/gi, "$1[REDACTED]"],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, "$1[REDACTED]"],
  [/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g, "[REDACTED]"],
  [/\b(?:sk|key|cpa|cpk|tok)[-_][A-Za-z0-9_-]{8,}\b/gi, "[REDACTED]"],
  [/((?:mobile|pc):)[^\s:,;"'}]+:[^\s,;"'}]+/gi, "$1[REDACTED]:[REDACTED]"],
  [/(1[3-9]\d)\d{4}(\d{4})/g, "$1****$2"],
]

const SECRET_HEADER_NAME = /authorization|token|openid|cookie|secret|password|apikey|api-key/i

function headerEntriesOf(headers) {
  if (!headers) return []
  if (typeof headers.forEach === "function" && !Array.isArray(headers)) {
    const collectedEntries = []
    headers.forEach((headerValue, headerName) => collectedEntries.push([headerName, headerValue]))
    return collectedEntries
  }
  if (Array.isArray(headers)) return headers.map((entry) => [entry[0], entry[1]])
  return Object.keys(headers).map((headerName) => [headerName, headers[headerName]])
}

export function redactText(value) {
  let outputText = typeof value === "string" ? value : String(value ?? "")
  for (const [pattern, replacement] of REDACT_RULES) outputText = outputText.replace(pattern, replacement)
  return outputText
}

export function redactSummary(value, maxLength = 300) {
  const cleanedText = redactText(value).replace(/\s+/g, " ").trim()
  const limitLength = Number(maxLength) > 0 ? Number(maxLength) : 300
  return cleanedText.length > limitLength ? `${cleanedText.slice(0, limitLength)}…` : cleanedText
}

export function redactHeaders(headers = {}) {
  const redactedHeaders = {}
  for (const [headerName, headerValue] of headerEntriesOf(headers)) {
    const nameText = String(headerName)
    redactedHeaders[nameText] = SECRET_HEADER_NAME.test(nameText) ? "[REDACTED]" : redactText(headerValue)
  }
  return redactedHeaders
}
