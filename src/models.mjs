import { AI_BASE } from "./api.mjs"

const SDK_PACKAGE = "@ai-sdk/openai-compatible"

export const PROVIDER = "mcloud"
export const PROVIDER_NAME = "移动云盘灵犀"

export const CHAT_OUTPUT_LIMIT = 32768

const FALLBACK_MODELS = [
  { id: "blian_qwen38_max", name: "Qwen3.8-Max", context: 800000, thinking: true },
  {
    id: "deepseek-v4.1-flash-1017",
    apiId: "huoshan_deepseek_v4_1_flash",
    name: "DeepSeek V4.1 Flash 1017",
    context: 40000,
    thinking: false,
  },
  { id: "glm-5.3", apiId: "huoshan_glm_5_3", name: "GLM-5.3", context: 40000, thinking: false },
  { id: "blian_qwen38_flash", name: "Qwen3.8-Flash", context: 800000, thinking: true },
  { id: "blian_deepseek_v4_pro", name: "DeepSeek-V4-Pro", context: 40000, thinking: true },
  { id: "blian_deepseek_v4_flash", name: "DeepSeek-V4-Flash", context: 40000, thinking: true },
  { id: "blian_qwen37_plus", name: "Qwen3.7-Plus", context: 800000, thinking: true },
  { id: "blian_qwen36_plus", name: "Qwen3.6-Plus", context: 800000, thinking: true },
  { id: "blian_qwen35_plus", name: "Qwen3.5-Plus", context: 800000, thinking: true },
  { id: "vlm_huoshan_2_0_lite_thinking_vision", name: "豆包-2.0-Lite", context: 40000, thinking: true },
  { id: "vlm_huoshan_2_0_mini_thinking_vision", name: "豆包-2.0-Mini", context: 40000, thinking: true },
  { id: "moma_glm_5_2", name: "GLM-5.2", context: 40000, thinking: true },
  { id: "jiutian", name: "九天大模型", context: 9000, thinking: false },
  { id: "Seedream-5.0-flash", name: "Seedream-5.0-flash", kind: "image" },
  { id: "Wan2.7-Image", name: "Wan2.7-Image", kind: "image" },
]
const TOOLCALL_MODEL_IDS = new Set([
  "blian_qwen38_max",
  "deepseek-v4.1-flash-1017",
  "blian_qwen38_flash",
  "blian_deepseek_v4_pro",
  "blian_deepseek_v4_flash",
  "blian_qwen37_plus",
  "blian_qwen36_plus",
  "blian_qwen35_plus",
  "vlm_huoshan_2_0_lite_thinking_vision",
  "vlm_huoshan_2_0_mini_thinking_vision",
  "moma_glm_5_2",
])

export const PUBLIC_MODEL_IDENTITIES = Object.freeze({
  huoshan_deepseek_v4_1_flash: Object.freeze({
    id: "deepseek-v4.1-flash-1017",
    name: "DeepSeek V4.1 Flash 1017",
    aliases: Object.freeze(["huoshan_deepseek_v4_1_flash"]),
  }),
  huoshan_glm_5_3: Object.freeze({
    id: "glm-5.3",
    name: "GLM-5.3",
    aliases: Object.freeze(["huoshan_glm_5_3"]),
  }),
})

function publicIdentityOf(value) {
  const rawValue = String(value ?? "").trim()
  if (!rawValue) return null
  for (const [upstreamCode, identity] of Object.entries(PUBLIC_MODEL_IDENTITIES)) {
    if (upstreamCode === rawValue || identity.id === rawValue) return { upstreamCode, ...identity }
  }
  return null
}

export function normalizeModelId(modelId) {
  return String(modelId ?? "").trim().replace(/^mcloud\//, "")
}

export function publicModelIdOf(modelCode) {
  const identity = publicIdentityOf(modelCode)
  return identity ? identity.id : String(modelCode ?? "").trim()
}

export function publicModelNameOf(modelCode, fallbackName) {
  const identity = publicIdentityOf(modelCode)
  if (identity) return identity.name
  const fallbackText = String(fallbackName ?? "").trim()
  return fallbackText || String(modelCode ?? "").trim()
}

const FALLBACK_CONTEXT_BY_ID = new Map(FALLBACK_MODELS.map((model) => [model.id, model.context]))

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

export const VERIFIED_IMAGE_MODEL_IDS = Object.freeze(["Seedream-5.0-flash"])

export function isVerifiedImageModel(modelId) {
  const normalizedModelId = String(modelId ?? "").trim().replace(/^mcloud\//, "")
  return VERIFIED_IMAGE_MODEL_IDS.includes(normalizedModelId)
}

export function apiModelIdOf(modelId, catalog = {}) {
  const raw = normalizeModelId(modelId)
  if (!raw) return ""
  const match = Object.values(catalog || {}).find(
    (entry) => entry?.id === raw || entry?.api?.id === raw || entry?.apiId === raw || entry?.name === raw,
  )
  if (match) return match.api?.id || match.apiId || match.id
  const identity = publicIdentityOf(raw)
  return identity ? identity.upstreamCode : raw
}

export function modelRequestMatches(modelItem, requestedModelId) {
  const requested = normalizeModelId(requestedModelId)
  if (!requested || !modelItem) return false
  const kind = modelItem.kind || "chat"
  const rawCode = String(modelItem.code ?? modelItem.apiId ?? modelItem.api?.id ?? "").trim()
  const identity = publicIdentityOf(rawCode) || publicIdentityOf(modelItem.id)
  const catalogId = String(modelItem.id ?? "").trim() || catalogIdOf(identity ? identity.id : rawCode, kind)
  const candidateSet = new Set()
  const addCandidate = (candidateValue) => {
    const candidateText = String(candidateValue ?? "").trim()
    if (candidateText) candidateSet.add(candidateText)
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
  return candidateSet.has(requested)
}

export function echoedModelOf({ requestedModel, modelCode, displayName, upstreamModel } = {}) {
  const requestedRaw = normalizeModelId(requestedModel)
  const requestedText = publicModelIdOf(requestedRaw)
  const upstreamText = String(upstreamModel ?? "").trim()
  if (!upstreamText) return requestedText
  if (!requestedRaw) return upstreamText
  const identity =
    publicIdentityOf(modelCode) || publicIdentityOf(requestedRaw) || publicIdentityOf(requestedText)
  const equivalentValues = new Set()
  const addEquivalent = (candidateValue) => {
    const normalizedCandidate = String(candidateValue ?? "").trim()
    if (normalizedCandidate) equivalentValues.add(normalizedCandidate)
    const prefixlessCandidate = normalizeModelId(normalizedCandidate)
    if (prefixlessCandidate) equivalentValues.add(prefixlessCandidate)
  }
  for (const candidateValue of [
    requestedRaw,
    requestedText,
    modelCode,
    displayName,
    modelCode ? catalogIdOf(modelCode, "chat") : "",
    requestedRaw ? catalogIdOf(requestedRaw, "chat") : "",
    requestedText ? catalogIdOf(requestedText, "chat") : "",
  ]) {
    addEquivalent(candidateValue)
  }
  if (identity) {
    addEquivalent(identity.upstreamCode)
    addEquivalent(identity.id)
    addEquivalent(identity.name)
    for (const aliasValue of identity.aliases) addEquivalent(aliasValue)
  }
  const upstreamMatches = equivalentValues.has(upstreamText) || equivalentValues.has(normalizeModelId(upstreamText))
  return upstreamMatches ? requestedText : upstreamText
}

export function modelEntry({ id, name, apiId, supportsThinking = true, kind = "chat", rate, context, output }) {
  const isChat = kind === "chat"
  const multiplier = rateOf(rate)
  const identity = publicIdentityOf(id)
  const resolvedApiId = apiId || (identity ? identity.upstreamCode : id)
  const toolcall = isChat && (TOOLCALL_MODEL_IDS.has(id) || (identity ? TOOLCALL_MODEL_IDS.has(identity.id) : false))
  return {
    id,
    name: name || id,
    apiId: resolvedApiId,
    api: { id: resolvedApiId, url: AI_BASE, npm: SDK_PACKAGE },
    ...(multiplier ? { rate: multiplier } : {}),
    ...(isChat
      ? {
          limit: {
            context: Number(context) || FALLBACK_CONTEXT_BY_ID.get(id) || 0,
            output: Number(output) || CHAT_OUTPUT_LIMIT,
          },
        }
      : {}),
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
    const catalogId = catalogIdOf(fallbackModel.id, kind)
    catalog[catalogId] = modelEntry({
      id: catalogId,
      name: fallbackModel.name,
      apiId: fallbackModel.apiId || fallbackModel.id,
      kind,
      context: fallbackModel.context,
      supportsThinking: fallbackModel.thinking,
    })
  }
  return catalog
}

export function fromAccountConfig(accountConfig) {
  const catalog = {}
  for (const modelItem of accountConfig?.models || []) {
    const modelCode = String(modelItem.code || "").trim()
    const kind = modelItem.kind || "chat"
    if (!modelCode) continue
    const identity = kind === "chat" ? publicIdentityOf(modelCode) : null
    const apiCode = identity ? identity.upstreamCode : modelCode
    const publicCode = identity ? identity.id : modelCode
    const catalogId = catalogIdOf(publicCode, kind)
    if (catalog[catalogId]) continue
    catalog[catalogId] = modelEntry({
      id: catalogId,
      name: identity ? identity.name : String(modelItem.name || "").trim() || modelCode,
      apiId: apiCode,
      supportsThinking: modelItem.thinking !== false,
      kind,
      rate: modelItem.rate,
      context: modelItem.context,
    })
  }
  return catalog
}
