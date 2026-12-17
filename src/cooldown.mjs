import { accountCacheKey } from "./account.mjs"
import { envInteger } from "./config.mjs"

export const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60_000
export const DEFAULT_RISK_COOLDOWN_MS = 10 * 60_000
export const DEFAULT_QUOTA_COOLDOWN_MS = 30 * 60_000
export const MAX_COOLDOWN_MS = 30 * 60_000
export const MAX_CONFIGURED_COOLDOWN_MS = 24 * 60 * 60_000
export const COOLDOWN_ESCALATION_WINDOW_MS = 60_000

export function configuredMaxCooldownMs(env = process.env) {
  return envInteger(env, "MCLOUD_MAX_COOLDOWN_MS", MAX_COOLDOWN_MS, {
    min: 1000,
    max: MAX_CONFIGURED_COOLDOWN_MS,
  })
}

const accountCooldowns = new Map()

export function noteAccountCooldown(authorization, cooldownMs, now = Date.now()) {
  const requestedDuration = Number(cooldownMs)
  if (!authorization || !Number.isFinite(requestedDuration) || requestedDuration <= 0) return 0
  const cooldownKey = accountCacheKey(authorization)
  const previousState = accountCooldowns.get(cooldownKey)
  const escalationWindow = Math.max(requestedDuration * 2, COOLDOWN_ESCALATION_WINDOW_MS)
  const previousStreak =
    previousState && now - previousState.lastAt <= escalationWindow ? previousState.streak || 0 : 0
  const nextStreak = previousStreak + 1
  const escalatedDuration = requestedDuration * 2 ** (nextStreak - 1)
  const boundedDuration = Math.min(configuredMaxCooldownMs(), Math.ceil(escalatedDuration))
  const previousUntil = previousState?.untilAt || 0
  const untilAt = Math.max(previousUntil, now + boundedDuration)
  accountCooldowns.set(cooldownKey, { untilAt, streak: nextStreak, lastAt: now })
  return Math.max(0, untilAt - now)
}

export function accountCooldownRemaining(authorization, now = Date.now()) {
  if (!authorization) return 0
  const cooldownKey = accountCacheKey(authorization)
  const cooldownState = accountCooldowns.get(cooldownKey)
  if (!cooldownState) return 0
  const remainingMs = cooldownState.untilAt - now
  if (remainingMs <= 0) {
    accountCooldowns.delete(cooldownKey)
    return 0
  }
  return remainingMs
}

export function resetAccountCooldowns() {
  accountCooldowns.clear()
}
