import { AI_BASE } from "./api.mjs"

const SDK_PACKAGE = "@ai-sdk/openai-compatible"

export const PROVIDER = "mcloud"
export const PROVIDER_NAME = "移动云盘灵犀"

export const CHAT_OUTPUT_LIMIT = 32768

const FALLBACK_MODELS = [
  { id: "blian_qwen38_max", name: "Qwen3.8-Max", context: 800000, thinking: true },
  { id: "huoshan_deepseek_v4_1_flash", name: "DeepSeek-V4.1-Flash", context: 40000, thinking: false },
  { id: "huoshan_glm_5_3", name: "GLM-5.3", context: 40000, thinking: false },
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
  "huoshan_deepseek_v4_1_flash",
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
  const raw = String(modelId ?? "").trim().replace(/^mcloud\//, "")
  if (!raw) return ""
  const match = Object.values(catalog || {}).find(
    (entry) => entry?.id === raw || entry?.api?.id === raw || entry?.apiId === raw || entry?.name === raw,
  )
  return match ? (match.api?.id || match.apiId || match.id) : raw
}

export function echoedModelOf({ requestedModel, modelCode, displayName, upstreamModel } = {}) {
  const requestedText = String(requestedModel ?? "").trim().replace(/^mcloud\//, "")
  const upstreamText = String(upstreamModel ?? "").trim()
  if (!upstreamText) return requestedText
  if (!requestedText) return upstreamText
  const equivalentValues = new Set()
  for (const candidateValue of [requestedText, modelCode, displayName, modelCode ? catalogIdOf(modelCode, "chat") : ""]) {
    const normalizedCandidate = String(candidateValue ?? "").trim()
    if (normalizedCandidate) equivalentValues.add(normalizedCandidate)
  }
  return equivalentValues.has(upstreamText) ? requestedText : upstreamText
}

export function modelEntry({ id, name, apiId, supportsThinking = true, kind = "chat", rate, context, output }) {
  const isChat = kind === "chat"
  const multiplier = rateOf(rate)
  const toolcall = isChat && TOOLCALL_MODEL_IDS.has(id)
  return {
    id,
    name: name || id,
    apiId: apiId || id,
    api: { id: apiId || id, url: AI_BASE, npm: SDK_PACKAGE },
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
      temperature: isChat,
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
      apiId: fallbackModel.id,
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
    const catalogId = catalogIdOf(modelCode, kind)
    if (!modelCode || catalog[catalogId]) continue
    catalog[catalogId] = modelEntry({
      id: catalogId,
      name: modelItem.name || modelCode,
      apiId: modelCode,
      supportsThinking: modelItem.thinking !== false,
      kind,
      rate: modelItem.rate,
      context: modelItem.context,
    })
  }
  return catalog
}
