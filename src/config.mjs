export function envInteger(env, name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const rawValue = env?.[name]
  if (rawValue === undefined || rawValue === null || String(rawValue).trim() === "") return fallback
  const numericValue = Number(rawValue)
  if (!Number.isFinite(numericValue)) return fallback
  const integerValue = Math.floor(numericValue)
  if (integerValue < min || integerValue > max) return fallback
  return integerValue
}

export function envFlag(env, name, fallback = false) {
  const rawValue = env?.[name]
  if (rawValue === undefined || rawValue === null || String(rawValue).trim() === "") return fallback
  const normalizedValue = String(rawValue).trim().toLowerCase()
  if (["1", "true", "yes", "on"].includes(normalizedValue)) return true
  if (["0", "false", "no", "off"].includes(normalizedValue)) return false
  return fallback
}
