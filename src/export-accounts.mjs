import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { envFlag } from "./config.mjs"
import { maskPhone } from "./credential.mjs"
import { redactText } from "./redact.mjs"

export const EXPORT_ACTION_ID = "export-accounts"

export const EXPORT_ACTION = Object.freeze({
  id: EXPORT_ACTION_ID,
  label: "导出账号",
  confirm: "导出账号清单到 Downloads（默认已脱敏，不含令牌），确认导出？",
})

const FULL_EXPORT_ACTION = Object.freeze({
  id: EXPORT_ACTION_ID,
  label: "导出账号（含完整凭据）",
  confirm: "导出包含有效登录凭据（明文），确认导出？",
})

const MESSAGE_LIMIT = 300
const CREDENTIAL_HINT = "（含有效登录凭据，请妥善保管）"
const REDACTED_HINT = "（已脱敏，不含令牌）"
const REDACTED_FULL_HINT = "；需要完整凭据请设 MCLOUD_EXPORT_CREDENTIALS=1 或选项 exportCredentials 后重试"
const WINDOWS_ACL_HINT = "；Windows 下文件权限取决于 Downloads 目录 ACL"
const NOTHING_TO_EXPORT = "没有可导出的账号"
const STORE_FILE_NAME = "plugin-auth.json"
const SECRET_FIELD_NAME = /^(?:access|refresh|key|token|authorization|secret|password|api[_-]?key|cookie)$/i
const SECRET_NESTED_NAME = /authorization|access|refresh|token|secret|password|api[_-]?key|cookie/i
const MAX_REDACT_DEPTH = 8

function providerIdsOf({ providers, providerIds, provider } = {}) {
  const list = providers ?? providerIds ?? (provider ? [provider] : [])
  return [...new Set([list].flat().map((candidate) => String(candidate ?? "").trim()).filter(Boolean))]
}

function storeFilesOf({ home, env }) {
  const files = [
    path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "magpie", STORE_FILE_NAME),
    path.join(home, ".config", "magpie", STORE_FILE_NAME),
  ]
  if (env.APPDATA) files.push(path.join(env.APPDATA, "magpie", STORE_FILE_NAME))
  return [...new Set(files)]
}

function providerOfKey(providerIds, key) {
  return providerIds
    .filter((providerId) => key === providerId || key.startsWith(`${providerId}#`))
    .sort((left, right) => right.length - left.length)[0] ?? ""
}

export function readProviderStore({
  providers,
  providerIds,
  provider,
  home = os.homedir(),
  env = process.env,
} = {}) {
  const wanted = providerIdsOf({ providers, providerIds, provider })
  const files = storeFilesOf({ home, env })
  const errors = []
  for (const file of files) {
    let store
    try {
      store = JSON.parse(fs.readFileSync(file, "utf8"))
    } catch (error) {
      if (error?.code !== "ENOENT") errors.push(`${file}：${error?.message ?? error}`)
      continue
    }
    const entries = Object.entries(store).filter(([key]) => providerOfKey(wanted, key))
    if (entries.length > 0) return { file, entries }
  }
  if (errors.length > 0) throw new Error(`读取账号库失败：${errors[0]}`)
  return { file: files[0] ?? "", entries: [] }
}

export function accountsPayloadOf(entries, providers) {
  const wanted = providerIdsOf({ providers })
  const payload = {}
  for (const [key, value] of entries) {
    if (!value || typeof value !== "object") continue
    const providerId = providerOfKey(wanted, key)
    if (!providerId) continue
    payload[providerId] ??= {}
    payload[providerId][String(value.accountId || key)] = value
  }
  return payload
}

function redactedValueOf(value, depth = 0) {
  if (value === null || value === undefined) return value
  if (typeof value === "string") return redactText(value)
  if (typeof value !== "object") return value
  if (depth >= MAX_REDACT_DEPTH) return "[REDACTED]"
  if (Array.isArray(value)) return value.map((item) => redactedValueOf(item, depth + 1))
  const redactedObject = {}
  for (const [fieldName, fieldValue] of Object.entries(value)) {
    if (SECRET_FIELD_NAME.test(fieldName) || SECRET_NESTED_NAME.test(fieldName)) {
      redactedObject[fieldName] = "[REDACTED]"
    } else {
      redactedObject[fieldName] = redactedValueOf(fieldValue, depth + 1)
    }
  }
  return redactedObject
}

export function redactAccountsPayload(payload) {
  const redactedPayload = {}
  for (const [providerId, accounts] of Object.entries(payload || {})) {
    redactedPayload[providerId] = {}
    for (const [accountKey, accountRecord] of Object.entries(accounts || {})) {
      const redactedKey = maskPhone(accountKey) || redactText(accountKey)
      const redactedRecord = redactedValueOf(accountRecord)
      redactedPayload[providerId][redactedKey] = {
        ...(redactedRecord && typeof redactedRecord === "object" ? redactedRecord : { value: redactedRecord }),
        credentialsRedacted: true,
      }
    }
  }
  return redactedPayload
}

export function resolveIncludeCredentials({
  includeCredentials,
  options = {},
  env = process.env,
} = {}) {
  if (includeCredentials === true) return true
  if (includeCredentials === false) return false
  if (options?.exportCredentials === true) return true
  return envFlag(env, "MCLOUD_EXPORT_CREDENTIALS", false)
}

function timestampOf(now) {
  const date = new Date(now())
  const pad = (value) => String(value).padStart(2, "0")
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    "-",
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join("")
}

function truncatePath(value, max) {
  const text = String(value)
  return text.length <= max ? text : `…${text.slice(text.length - (max - 1))}`
}

function accountCountOf(payload) {
  return Object.values(payload).reduce((total, accounts) => total + Object.keys(accounts).length, 0)
}

function assertCredentialTargetSafe(targetPath, { platform, statFile, expectDirectory }) {
  if (platform === "win32") return
  let targetStats
  try {
    targetStats = statFile(targetPath)
  } catch (statError) {
    throw new Error(`无法校验导出目标权限：${redactText(String(statError?.message || statError)).slice(0, 120)}`)
  }
  const targetMode = Number(targetStats?.mode) || 0
  if (expectDirectory) {
    if (targetMode & 0o002) throw new Error("完整凭据导出已拒绝：目标目录可被其他用户写入，请先收紧目录权限")
    return
  }
  if (targetMode & 0o077) throw new Error("完整凭据导出校验失败：导出文件权限过宽（需要仅本人可读写 0600）")
}

export function exportAccountsToFile({
  entries = [],
  providers,
  providerIds,
  provider,
  home = os.homedir(),
  now = Date.now,
  platform = process.platform,
  includeCredentials = false,
  writeFile = (file, content, options) => fs.writeFileSync(file, content, options),
  ensureDir = (dir) => fs.mkdirSync(dir, { recursive: true }),
  chmod = (file, mode) => fs.chmodSync(file, mode),
  statFile = (file) => fs.statSync(file),
} = {}) {
  const payload = accountsPayloadOf(entries, providerIdsOf({ providers, providerIds, provider }))
  const count = accountCountOf(payload)
  const fullExport = !!includeCredentials
  if (count === 0) {
    return { count: 0, file: "", platform, includeCredentials: fullExport, redacted: !fullExport }
  }
  const exportedIds = Object.keys(payload)
  const label = exportedIds.length === 1 ? exportedIds[0] : "multi"
  const downloadDir = path.join(home, "Downloads")
  ensureDir(downloadDir)
  const fileKind = fullExport ? "credentials" : "accounts"
  const file = path.join(downloadDir, `magpie-${label}-${fileKind}-${timestampOf(now)}.json`)
  if (fullExport) {
    assertCredentialTargetSafe(downloadDir, { platform, statFile, expectDirectory: true })
  }
  const exportPayload = fullExport ? payload : redactAccountsPayload(payload)
  writeFile(file, `${JSON.stringify(exportPayload, null, 2)}\n`, { mode: 0o600 })
  chmod(file, 0o600)
  if (fullExport) {
    assertCredentialTargetSafe(file, { platform, statFile, expectDirectory: false })
  }
  return { count, file, platform, includeCredentials: fullExport, redacted: !fullExport }
}

export function exportAccountsMessage(options = {}) {
  const providers = providerIdsOf(options)
  const { entries } = readProviderStore({ ...options, providers })
  if (entries.length === 0) return { message: NOTHING_TO_EXPORT }
  const includeCredentials = resolveIncludeCredentials({
    includeCredentials: options.includeCredentials ?? options.fileOptions?.includeCredentials,
    options: options.options,
    env: options.env,
  })
  const result = exportAccountsToFile({ ...options, providers, entries, ...options.fileOptions, includeCredentials })
  if (result.count === 0) return { message: NOTHING_TO_EXPORT }
  const prefix = `已导出 ${result.count} 个账号到 `
  const suffix = result.includeCredentials
    ? `${CREDENTIAL_HINT}${result.platform === "win32" ? WINDOWS_ACL_HINT : ""}`
    : `${REDACTED_HINT}${REDACTED_FULL_HINT}`
  const budget = Math.max(20, MESSAGE_LIMIT - prefix.length - suffix.length)
  return { message: `${prefix}${truncatePath(result.file, budget)}${suffix}` }
}

export function exportAccountsAction(options = {}) {
  if (options.id !== EXPORT_ACTION_ID) return { message: `未知动作：${String(options.id ?? "")}` }
  const failurePrefix = "导出失败："
  try {
    return exportAccountsMessage(options)
  } catch (error) {
    return { message: `${failurePrefix}${String(error?.message ?? error).slice(0, MESSAGE_LIMIT - failurePrefix.length)}` }
  }
}

export function withExportAction(result, { includeCredentials = false } = {}) {
  return { ...result, actions: [includeCredentials ? FULL_EXPORT_ACTION : EXPORT_ACTION] }
}
