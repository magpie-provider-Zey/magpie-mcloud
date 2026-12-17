import { accountCacheKey } from "./account.mjs"

export const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60_000
export const DEFAULT_RISK_COOLDOWN_MS = 10 * 60_000
export const DEFAULT_QUOTA_COOLDOWN_MS = 30 * 60_000
export const MAX_COOLDOWN_MS = 30 * 60_000

const accountCooldowns = new Map()

export function noteAccountCooldown(authorization, cooldownMs, now = Date.now()) {
  const requestedDuration = Number(cooldownMs)
  if (!authorization || !Number.isFinite(requestedDuration) || requestedDuration <= 0) return 0
  const boundedDuration = Math.min(MAX_COOLDOWN_MS, Math.ceil(requestedDuration))
  const cooldownKey = accountCacheKey(authorization)
  const previousUntil = accountCooldowns.get(cooldownKey) || 0
  const untilAt = Math.max(previousUntil, now + boundedDuration)
  accountCooldowns.set(cooldownKey, untilAt)
  return Math.max(0, untilAt - now)
}

export function accountCooldownRemaining(authorization, now = Date.now()) {
  if (!authorization) return 0
  const cooldownKey = accountCacheKey(authorization)
  const untilAt = accountCooldowns.get(cooldownKey)
  if (!untilAt) return 0
  const remainingMs = untilAt - now
  if (remainingMs <= 0) {
    accountCooldowns.delete(cooldownKey)
    return 0
  }
  return remainingMs
}

export function resetAccountCooldowns() {
  accountCooldowns.clear()
}
