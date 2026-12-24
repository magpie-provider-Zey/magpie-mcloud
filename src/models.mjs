import { AI_BASE } from "./api.mjs"

const SDK_PACKAGE = "@ai-sdk/openai-compatible"

export const PROVIDER = "mcloud"
export const PROVIDER_NAME = "移动云盘灵犀"

export const CHAT_OUTPUT_LIMIT = 32768
export const CONTEXT_MILLION = 1_000_000
export const MODEL_TAG_MAX_LENGTH = 16

export const PUBLIC_MODEL_IDENTITIES = Object.freeze({
  blian_qwen38_max: Object.freeze({
    id: "qwen3.8-max",
    name: "Qwen3.8-Max",
    aliases: Object.freeze(["blian_qwen38_max"]),
  }),
  blian_qwen38_flash: Object.freeze({
    id: "qwen3.8-flash",
    name: "Qwen3.8-Flash",
    aliases: Object.freeze(["blian_qwen38_flash"]),
  }),
  blian_qwen37_plus: Object.freeze({
    id: "qwen3.7-plus",
    name: "Qwen3.7-Plus",
    aliases: Object.freeze(["blian_qwen37_plus"]),
  }),
  blian_qwen36_plus: Object.freeze({
    id: "qwen3.6-plus",
    name: "Qwen3.6-Plus",
    aliases: Object.freeze(["blian_qwen36_plus"]),
  }),
  blian_qwen35_plus: Object.freeze({
    id: "qwen3.5-plus",
    name: "Qwen3.5-Plus",
    aliases: Object.freeze(["blian_qwen35_plus"]),
  }),
  huoshan_deepseek_v4_1_flash: Object.freeze({
    id: "deepseek-v4.1-flash-1017",
    name: "DeepSeek V4.1 Flash 1017",
    aliases: Object.freeze(["huoshan_deepseek_v4_1_flash", "DeepSeek-V4.1-Flash"]),
  }),
  huoshan_glm_5_3: Object.freeze({
    id: "glm-5.3",
    name: "GLM-5.3",
    aliases: Object.freeze(["huoshan_glm_5_3"]),
  }),
  blian_deepseek_v4_pro: Object.freeze({
    id: "deepseek-v4-pro",
    name: "DeepSeek-V4-Pro",
    aliases: Object.freeze(["blian_deepseek_v4_pro"]),
  }),
  blian_deepseek_v4_flash: Object.freeze({
    id: "deepseek-v4-flash",
    name: "DeepSeek-V4-Flash",
    aliases: Object.freeze(["blian_deepseek_v4_flash"]),
  }),
  vlm_huoshan_2_0_lite_thinking_vision: Object.freeze({
    id: "doubao-2.0-lite",
    name: "豆包 Doubao-2.0-Lite",
    aliases: Object.freeze(["vlm_huoshan_2_0_lite_thinking_vision", "豆包-2.0-Lite"]),
  }),
  vlm_huoshan_2_0_mini_thinking_vision: Object.freeze({
    id: "doubao-2.0-mini",
    name: "豆包 Doubao-2.0-Mini",
    aliases: Object.freeze(["vlm_huoshan_2_0_mini_thinking_vision", "豆包-2.0-Mini"]),
  }),
  moma_glm_5_2: Object.freeze({
    id: "glm-5.2",
    name: "GLM-5.2",
    aliases: Object.freeze(["moma_glm_5_2"]),
  }),
  jiutian: Object.freeze({
    id: "jiutian",
    name: "Jiutian 九天大模型",
    aliases: Object.freeze(["jiutian", "九天大模型"]),
  }),
  "Seedream-5.0-flash": Object.freeze({
    id: "Seedream-5.0-flash-image",
    name: "Seedream-5.0-flash Image",
    aliases: Object.freeze(["Seedream-5.0-flash"]),
  }),
})

const FALLBACK_MODELS = [
  { upstreamCode: "blian_qwen38_max", context: 800000, thinking: true },
  { upstreamCode: "huoshan_deepseek_v4_1_flash", context: 40000, thinking: false },
  { upstreamCode: "huoshan_glm_5_3", context: 40000, thinking: false },
  { upstreamCode: "blian_qwen38_flash", context: 800000, thinking: true },
  { upstreamCode: "blian_deepseek_v4_pro", context: 40000, thinking: true },
  { upstreamCode: "blian_deepseek_v4_flash", context: 40000, thinking: true },
  { upstreamCode: "blian_qwen37_plus", context: 800000, thinking: true },
  { upstreamCode: "blian_qwen36_plus", context: 800000, thinking: true },
  { upstreamCode: "blian_qwen35_plus", context: 800000, thinking: true },
  { upstreamCode: "vlm_huoshan_2_0_lite_thinking_vision", context: 40000, thinking: true },
  { upstreamCode: "vlm_huoshan_2_0_mini_thinking_vision", context: 40000, thinking: true },
  { upstreamCode: "moma_glm_5_2", context: 40000, thinking: true },
  { upstreamCode: "jiutian", context: 9000, thinking: false },
  { upstreamCode: "Seedream-5.0-flash", kind: "image" },
]

const TOOLCALL_MODEL_IDS = new Set([
  "qwen3.8-max",
  "deepseek-v4.1-flash-1017",
  "qwen3.8-flash",
  "deepseek-v4-pro",
  "deepseek-v4-flash",
  "qwen3.7-plus",
  "qwen3.6-plus",
  "qwen3.5-plus",
  "doubao-2.0-lite",
  "doubao-2.0-mini",
  "glm-5.2",
  "glm-5.3",
])

export const VERIFIED_IMAGE_MODEL_IDS = Object.freeze(["Seedream-5.0-flash"])
export const UNVERIFIED_IMAGE_MODEL_IDS = Object.freeze(["Wan2.7-Image"])

export function normalizeModelId(modelId) {
  return String(modelId ?? "").trim().replace(/^mcloud\//, "")
}

export function publicIdentityOf(value) {
  const rawValue = normalizeModelId(value).toLowerCase()
  if (!rawValue) return null
  for (const [upstreamCode, identity] of Object.entries(PUBLIC_MODEL_IDENTITIES)) {
    const identityKeys = [upstreamCode, identity.id, identity.name, ...identity.aliases]
    for (const identityKey of identityKeys) {
      if (String(identityKey).toLowerCase() === rawValue) return { upstreamCode, ...identity }
    }
  }
  const compactValue = rawValue.replace(/[^a-z0-9]/g, "")
  if (!compactValue) return null
  for (const [upstreamCode, identity] of Object.entries(PUBLIC_MODEL_IDENTITIES)) {
    const identityKeys = [upstreamCode, identity.id, identity.name, ...identity.aliases]
    for (const identityKey of identityKeys) {
      const compactKey = String(identityKey).toLowerCase().replace(/[^a-z0-9]/g, "")
      if (compactKey && compactKey === compactValue) return { upstreamCode, ...identity }
    }
  }
  return null
}

export function publicModelIdOf(modelCode) {
  const identity = publicIdentityOf(modelCode)
  return identity ? identity.id : normalizeModelId(modelCode)
}

export function knownPublicModelIdOf(modelCode) {
  const identity = publicIdentityOf(modelCode)
  return identity ? identity.id : ""
}

export function publicModelNameOf(modelCode, fallbackName) {
  const identity = publicIdentityOf(modelCode)
  if (identity) return identity.name
  const fallbackText = String(fallbackName ?? "").trim()
  return fallbackText || normalizeModelId(modelCode)
}

function rateOf(tokenRatio) {
  const text = String(tokenRatio ?? "").replace(/[~≈～〜∼]/g, "").replace(/\s+/g, "").toLowerCase()
  const match = /^x?([0-9]*\.?[0-9]+)x?$/.exec(text)
  const value = match ? Number(match[1]) : NaN
  return Number.isFinite(value) && value > 0 ? value : undefined
}

export function catalogIdOf(id, kind = "chat") {
  const code = String(id ?? "").trim()
  return kind === "image" && code && !code.toLowerCase().includes("image") ? `${code}-image` : code
}

export function isVerifiedImageModel(modelId) {
  const normalizedModelId = normalizeModelId(modelId).toLowerCase()
  return VERIFIED_IMAGE_MODEL_IDS.some((verifiedId) => verifiedId.toLowerCase() === normalizedModelId)
}

export function isUnverifiedImageModel(modelId) {
  const normalizedModelId = normalizeModelId(modelId).toLowerCase()
  return UNVERIFIED_IMAGE_MODEL_IDS.some((unverifiedId) => unverifiedId.toLowerCase() === normalizedModelId)
}

function booleanValueOf(rawValue) {
  if (typeof rawValue === "boolean") return rawValue
  if (typeof rawValue === "number") {
    if (rawValue === 1) return true
    if (rawValue === 0) return false
    return undefined
  }
  if (typeof rawValue !== "string") return undefined
  const normalizedValue = rawValue.trim().toLowerCase()
  if (["true", "1", "yes", "on"].includes(normalizedValue)) return true
  if (["false", "0", "no", "off"].includes(normalizedValue)) return false
  return undefined
}

export function booleanFieldOf(modelItem, fieldName) {
  if (!modelItem || typeof modelItem !== "object") return undefined
  const wantedName = String(fieldName ?? "").trim().toLowerCase()
  if (!wantedName) return undefined
  for (const [fieldKey, fieldValue] of Object.entries(modelItem)) {
    if (fieldKey.trim().toLowerCase() !== wantedName) continue
    const parsedValue = booleanValueOf(fieldValue)
    if (parsedValue !== undefined) return parsedValue
  }
  return undefined
}

export function isModelExplicitlyDisabled(modelItem) {
  if (!modelItem || typeof modelItem !== "object") return false
  if (booleanFieldOf(modelItem, "enabled") === false) return true
  if (booleanFieldOf(modelItem, "enable") === false) return true
  if (booleanFieldOf(modelItem, "disabled") === true) return true
  if (booleanFieldOf(modelItem, "available") === false) return true
  if (booleanFieldOf(modelItem, "unavailable") === true) return true
  return false
}

function clipModelTag(tagValue, maxLength = MODEL_TAG_MAX_LENGTH) {
  const tagText = String(tagValue ?? "").trim()
  if (!(maxLength > 0)) return ""
  if (tagText.length <= maxLength) return tagText
  const ellipsis = "…"
  let clippedTag = ""
  for (const tagChar of tagText) {
    if (clippedTag.length + tagChar.length + ellipsis.length > maxLength) break
    clippedTag += tagChar
  }
  return clippedTag ? `${clippedTag}${ellipsis}` : ""
}

export function contextTagOf(rawContext, existingTag = "") {
  const numericContext = Number(rawContext) > 0 ? Number(rawContext) : 0
  const originalTag = clipModelTag(existingTag)
  if (!(numericContext > 0) || numericContext >= CONTEXT_MILLION) return originalTag || undefined
  const contextTag = `${Math.round(numericContext / 1000)}K`
  if (!originalTag || originalTag === contextTag) return contextTag
  const spacedTag = `${contextTag} · ${originalTag}`
  if (spacedTag.length <= MODEL_TAG_MAX_LENGTH) return spacedTag
  const compactTag = `${contextTag}·${originalTag}`
  if (compactTag.length <= MODEL_TAG_MAX_LENGTH) return compactTag
  const remainingLength = MODEL_TAG_MAX_LENGTH - contextTag.length - 1
  if (remainingLength <= 1) return clipModelTag(contextTag)
  return `${contextTag}·${clipModelTag(originalTag, remainingLength)}`
}

export function apiModelIdOf(modelId, catalog = {}) {
  const raw = normalizeModelId(modelId)
  if (!raw) return ""
  const rawLower = raw.toLowerCase()
  const match = Object.values(catalog || {}).find((entry) => {
    const candidateValues = [entry?.id, entry?.api?.id, entry?.apiId, entry?.name]
    return candidateValues.some((candidateValue) => String(candidateValue ?? "").trim().toLowerCase() === rawLower)
  })
  if (match) return match.api?.id || match.apiId || match.id
  const identity = publicIdentityOf(raw)
  return identity ? identity.upstreamCode : raw
}

export function modelRequestMatches(modelItem, requestedModelId) {
  const requested = normalizeModelId(requestedModelId).toLowerCase()
  if (!requested || !modelItem) return false
  const kind = modelItem.kind || "chat"
  const rawCode = String(modelItem.code ?? modelItem.apiId ?? modelItem.api?.id ?? "").trim()
  const identity = publicIdentityOf(rawCode) || publicIdentityOf(modelItem.id)
  const catalogId = String(modelItem.id ?? "").trim() || catalogIdOf(identity ? identity.id : rawCode, kind)
  const candidateSet = new Set()
  const addCandidate = (candidateValue) => {
    const candidateText = String(candidateValue ?? "").trim().toLowerCase()
    if (!candidateText) return
    candidateSet.add(candidateText)
    const prefixlessCandidate = normalizeModelId(candidateText).toLowerCase()
    if (prefixlessCandidate) candidateSet.add(prefixlessCandidate)
    const compactCandidate = prefixlessCandidate.replace(/[^a-z0-9]/g, "")
    if (compactCandidate) candidateSet.add(`compact:${compactCandidate}`)
  }
  addCandidate(rawCode)
  addCandidate(modelItem.code)
  addCandidate(modelItem.apiId)
  addCandidate(modelItem.api?.id)
  addCandidate(modelItem.name)
  addCandidate(modelItem.id)
  addCandidate(catalogId)
  if (rawCode) addCandidate(catalogIdOf(rawCode, kind))
  if (identity) {
    addCandidate(identity.upstreamCode)
    addCandidate(identity.id)
    addCandidate(identity.name)
    addCandidate(catalogIdOf(identity.id, kind))
    for (const aliasValue of identity.aliases) addCandidate(aliasValue)
  }
  const requestedPrefixless = normalizeModelId(requested).toLowerCase()
  if (candidateSet.has(requested) || candidateSet.has(requestedPrefixless)) return true
  const requestedCompact = requestedPrefixless.replace(/[^a-z0-9]/g, "")
  return Boolean(requestedCompact) && candidateSet.has(`compact:${requestedCompact}`)
}

export function echoedModelOf({ requestedModel, modelCode, displayName, upstreamModel, currentModel } = {}) {
  const requestedText = normalizeModelId(requestedModel)
  if (requestedText) {
    const requestedIdentity = publicIdentityOf(requestedText)
    return requestedIdentity ? requestedIdentity.id : requestedText
  }
  for (const candidateValue of [modelCode, currentModel]) {
    const identity = publicIdentityOf(normalizeModelId(candidateValue))
    if (identity) return identity.id
  }
  const displayIdentity = publicIdentityOf(displayName)
  if (displayIdentity) return displayIdentity.id
  const upstreamIdentity = publicIdentityOf(normalizeModelId(upstreamModel))
  if (upstreamIdentity) return upstreamIdentity.id
  for (const candidateValue of [modelCode, currentModel]) {
    const candidateText = normalizeModelId(candidateValue)
    if (candidateText) return candidateText
  }
  return ""
}

export function modelEntry({ id, name, apiId, supportsThinking = true, kind = "chat", rate, context, output, tag, free }) {
  const isChat = kind === "chat"
  const multiplier = rateOf(rate)
  const identity = publicIdentityOf(id) || publicIdentityOf(apiId)
  const resolvedApiId = apiId || (identity ? identity.upstreamCode : id)
  const toolcall = isChat && (TOOLCALL_MODEL_IDS.has(id) || (identity ? TOOLCALL_MODEL_IDS.has(identity.id) : false))
  const numericContext = Number(context) > 0 ? Number(context) : 0
  const normalizedContext = numericContext >= CONTEXT_MILLION ? CONTEXT_MILLION : numericContext
  const existingTag = typeof tag === "string" ? tag.trim() : ""
  const resolvedTag = isChat ? contextTagOf(numericContext, existingTag) : clipModelTag(existingTag) || undefined
  const explicitOutput = Number(output) > 0 ? Number(output) : 0
  let resolvedOutput = explicitOutput
  if (!resolvedOutput && normalizedContext >= CHAT_OUTPUT_LIMIT) resolvedOutput = CHAT_OUTPUT_LIMIT
  const limit = isChat
    ? {
        ...(normalizedContext > 0 ? { context: normalizedContext } : {}),
        ...(resolvedOutput > 0 ? { output: resolvedOutput } : {}),
      }
    : {}
  const hasLimit = isChat && Object.keys(limit).length > 0
  return {
    id,
    name: name || id,
    apiId: resolvedApiId,
    api: { id: resolvedApiId, url: AI_BASE, npm: SDK_PACKAGE },
    ...(multiplier ? { rate: multiplier } : {}),
    ...(free === true ? { free: true } : {}),
    ...(resolvedTag ? { tag: resolvedTag } : {}),
    ...(hasLimit ? { limit } : {}),
    modalities: isChat ? { input: ["text", "image"], output: ["text"] } : { input: ["text"], output: [kind] },
    tool_call: toolcall,
    capabilities: {
      temperature: false,
      reasoning: isChat && supportsThinking,
      toolcall,
      attachment: isChat,
      input: { text: true, image: isChat, audio: false, video: false, pdf: false },
      output: { text: isChat, image: kind === "image", audio: false, video: false, pdf: false },
    },
  }
}

export function fallbackModels() {
  const catalog = {}
  for (const fallbackModel of FALLBACK_MODELS) {
    const kind = fallbackModel.kind || "chat"
    const identity = publicIdentityOf(fallbackModel.upstreamCode)
    const publicCode = identity ? identity.id : fallbackModel.upstreamCode
    const catalogId = catalogIdOf(publicCode, kind)
    catalog[catalogId] = modelEntry({
      id: catalogId,
      name: identity ? identity.name : fallbackModel.name || catalogId,
      apiId: fallbackModel.upstreamCode,
      kind,
      context: fallbackModel.context,
      supportsThinking: fallbackModel.thinking,
    })
  }
  return catalog
}

function disabledCodeSetOf(accountConfig) {
  const disabledCodes = new Set()
  for (const sourceValue of [accountConfig, accountConfig?.models]) {
    if (!sourceValue) continue
    for (const fieldName of ["disabledModels", "disabledImageModels"]) {
      const disabledValues = sourceValue[fieldName]
      if (!Array.isArray(disabledValues)) continue
      for (const disabledValue of disabledValues) {
        const normalizedValue = String(disabledValue ?? "").trim().toLowerCase()
        if (normalizedValue) disabledCodes.add(normalizedValue)
      }
    }
  }
  return disabledCodes
}

function isDisabledCodeMatch(disabledCodeSet, modelCode) {
  if (!disabledCodeSet?.size || !modelCode) return false
  if (disabledCodeSet.has(String(modelCode).trim().toLowerCase())) return true
  for (const disabledCode of disabledCodeSet) {
    if (modelRequestMatches({ code: modelCode }, disabledCode)) return true
  }
  return false
}

export function fromAccountConfig(accountConfig) {
  const catalog = {}
  const disabledCodes = disabledCodeSetOf(accountConfig)
  for (const modelItem of accountConfig?.models || []) {
    if (isModelExplicitlyDisabled(modelItem)) continue
    const modelCode = String(modelItem.code || "").trim()
    const kind = modelItem.kind || "chat"
    if (!modelCode) continue
    if (isDisabledCodeMatch(disabledCodes, modelCode)) continue
    const identity = publicIdentityOf(modelCode)
    const apiCode = identity ? identity.upstreamCode : modelCode
    if (kind === "image" && !isVerifiedImageModel(apiCode)) continue
    const publicCode = identity ? identity.id : modelCode
    const catalogId = catalogIdOf(publicCode, kind)
    if (catalog[catalogId]) continue
    const paidValue = booleanFieldOf(modelItem, "paid")
    catalog[catalogId] = modelEntry({
      id: catalogId,
      name: identity ? identity.name : String(modelItem.name || "").trim() || modelCode,
      apiId: apiCode,
      supportsThinking: modelItem.thinking !== false,
      kind,
      rate: modelItem.rate,
      context: modelItem.context,
      output: modelItem.output,
      tag: modelItem.tag,
      ...(paidValue === undefined ? {} : { free: paidValue === false }),
    })
  }
  return catalog
}
