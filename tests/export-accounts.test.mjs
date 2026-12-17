import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { LingxiPlugin } from "../index.mjs"
import {
  EXPORT_ACTION,
  accountsPayloadOf,
  exportAccountsMessage,
  exportAccountsToFile,
  readProviderStore,
  redactAccountsPayload,
  resolveIncludeCredentials,
} from "../src/export-accounts.mjs"

const SAMPLE = {
  mcloud: {
    type: "api",
    access: "fake-authorization-primary",
    refresh: "fake-refresh-primary",
    expires: 1796786333000,
    accountId: "13800138000",
    uid: "user-1",
    metadata: { source: "browser", phone: "13800138000", authorization: "Basic ZmFrZQ==" },
  },
  "mcloud#abc123": {
    type: "api",
    access: "fake-authorization-second",
    refresh: "",
    expires: 1796786333000,
    accountId: "13900139000",
    uid: "user-2",
    metadata: { source: "desktop", authorization: "Basic c2Vjb25k" },
  },
  qoder: { type: "oauth", access: "other-provider" },
}

function sandbox(store = SAMPLE) {
  const home = mkdtempSync(join(tmpdir(), "magpie-export-"))
  const configHome = join(home, ".config")
  mkdirSync(join(configHome, "magpie"), { recursive: true })
  writeFileSync(join(configHome, "magpie", "plugin-auth.json"), JSON.stringify(store))
  return {
    home,
    env: { XDG_CONFIG_HOME: configHome },
    cleanup: () => rmSync(home, { recursive: true, force: true }),
  }
}

function fakeStatFor(directoryMode = 0o755, fileMode = 0o600) {
  return (targetPath) => ({ mode: String(targetPath).endsWith("Downloads") ? directoryMode : fileMode })
}

test("导出动作的 id、label 与脱敏确认文案，usage 每个返回都带动作", async () => {
  assert.equal(EXPORT_ACTION.id, "export-accounts")
  assert.equal(EXPORT_ACTION.label, "导出账号")
  assert.match(EXPORT_ACTION.confirm, /脱敏/)
  assert.match(EXPORT_ACTION.confirm, /不含令牌/)
  const plugin = await LingxiPlugin({}, {})
  const usage = await plugin.auth.usage(async () => ({}))
  assert.equal(usage.actions[0].id, "export-accounts")
  assert.equal(usage.actions[0].label, "导出账号")
  const fullPlugin = await LingxiPlugin({}, { exportCredentials: true })
  const fullUsage = await fullPlugin.auth.usage(async () => ({}))
  assert.equal(fullUsage.actions[0].label, "导出账号（含完整凭据）")
  assert.match(fullUsage.actions[0].confirm, /有效登录凭据/)
})

test("整渠道导出：只取 mcloud 与 mcloud#*，字段原样不裁剪", () => {
  const box = sandbox()
  try {
    const { entries } = readProviderStore({ providers: ["mcloud"], home: box.home, env: box.env })
    assert.equal(entries.length, 2)
    const payload = accountsPayloadOf(entries, ["mcloud"])
    assert.deepEqual(Object.keys(payload), ["mcloud"])
    assert.deepEqual(Object.keys(payload.mcloud).sort(), ["13800138000", "13900139000"])
    assert.deepEqual(payload.mcloud["13800138000"], SAMPLE.mcloud)
    assert.equal(payload.mcloud["13900139000"].metadata.authorization, "Basic c2Vjb25k")
  } finally {
    box.cleanup()
  }
})

test("脱敏：默认脱敏结果不含令牌与完整手机号，标记 credentialsRedacted", () => {
  const payload = accountsPayloadOf(Object.entries(SAMPLE), ["mcloud", "qoder"])
  const redacted = redactAccountsPayload(payload)
  assert.deepEqual(Object.keys(redacted).sort(), ["mcloud", "qoder"])
  assert.deepEqual(Object.keys(redacted.mcloud).sort(), ["138****8000", "139****9000"])
  const primaryRecord = redacted.mcloud["138****8000"]
  assert.equal(primaryRecord.access, "[REDACTED]")
  assert.equal(primaryRecord.refresh, "[REDACTED]")
  assert.equal(primaryRecord.credentialsRedacted, true)
  assert.equal(primaryRecord.uid, "user-1")
  assert.equal(primaryRecord.expires, 1796786333000)
  assert.equal(primaryRecord.metadata.authorization, "[REDACTED]")
  assert.equal(primaryRecord.metadata.phone, "138****8000")
  assert.equal(redacted.qoder.qoder.access, "[REDACTED]")
  const serialized = JSON.stringify(redacted)
  assert.ok(!serialized.includes("fake-authorization-primary"))
  assert.ok(!serialized.includes("fake-refresh-primary"))
  assert.ok(!serialized.includes("13800138000"))
  assert.ok(!serialized.includes("other-provider"))
})

test("多 provider 合并导出到 multi 文件（默认脱敏）", () => {
  const box = sandbox()
  try {
    const { entries } = readProviderStore({ home: box.home, env: box.env, providerIds: ["mcloud", "qoder"] })
    const now = () => new Date(2026, 11, 9, 14, 5, 6).getTime()
    const result = exportAccountsToFile({ entries, providerIds: ["mcloud", "qoder"], home: box.home, now, platform: "linux" })
    assert.equal(result.count, 3)
    assert.equal(result.redacted, true)
    assert.equal(result.includeCredentials, false)
    assert.match(result.file, /magpie-multi-accounts-20261209-140506\.json$/)
    const content = JSON.parse(readFileSync(result.file, "utf8"))
    assert.deepEqual(Object.keys(content).sort(), ["mcloud", "qoder"])
    assert.ok(!JSON.stringify(content).includes("fake-authorization-primary"))
    assert.ok(!JSON.stringify(content).includes("other-provider"))
  } finally {
    box.cleanup()
  }
})

test("默认导出文件：文件名、权限、内容已脱敏", () => {
  const box = sandbox()
  try {
    const { entries } = readProviderStore({ providers: ["mcloud"], home: box.home, env: box.env })
    const now = () => new Date(2026, 11, 9, 14, 5, 6).getTime()
    const result = exportAccountsToFile({ entries, providers: ["mcloud"], home: box.home, now, platform: "linux" })
    assert.equal(result.count, 2)
    assert.equal(result.redacted, true)
    assert.match(result.file, /magpie-mcloud-accounts-20261209-140506\.json$/)
    const content = JSON.parse(readFileSync(result.file, "utf8"))
    assert.equal(Object.keys(content.mcloud).sort().join(","), "138****8000,139****9000")
    assert.equal(content.mcloud["138****8000"].access, "[REDACTED]")
    assert.equal(content.mcloud["138****8000"].credentialsRedacted, true)
    assert.ok(!readFileSync(result.file, "utf8").includes("fake-authorization-primary"))
    if (process.platform !== "win32") assert.equal(statSync(result.file).mode & 0o777, 0o600)
  } finally {
    box.cleanup()
  }
})

test("显式 includeCredentials：写凭据文件，文件名区分，权限校验 0600 通过", () => {
  const box = sandbox()
  try {
    const { entries } = readProviderStore({ providers: ["mcloud"], home: box.home, env: box.env })
    const now = () => new Date(2026, 11, 9, 14, 5, 6).getTime()
    const chmodCalls = []
    const result = exportAccountsToFile({
      entries,
      providers: ["mcloud"],
      home: box.home,
      now,
      platform: "linux",
      includeCredentials: true,
      statFile: fakeStatFor(0o755, 0o600),
      chmod: (filePath, mode) => chmodCalls.push([filePath, mode]),
    })
    assert.equal(result.count, 2)
    assert.equal(result.includeCredentials, true)
    assert.equal(result.redacted, false)
    assert.match(result.file, /magpie-mcloud-credentials-20261209-140506\.json$/)
    const content = JSON.parse(readFileSync(result.file, "utf8"))
    assert.equal(content.mcloud["13800138000"].access, "fake-authorization-primary")
    assert.equal(content.mcloud["13800138000"].credentialsRedacted, undefined)
    assert.deepEqual(chmodCalls, [[result.file, 0o600]])
    if (process.platform !== "win32") assert.equal(statSync(result.file).mode & 0o777, 0o600)
  } finally {
    box.cleanup()
  }
})

test("完整凭据导出权限校验：目录可写或文件权限过宽都拒绝，不落盘", () => {
  const box = sandbox()
  try {
    const { entries } = readProviderStore({ providers: ["mcloud"], home: box.home, env: box.env })
    let writeCount = 0
    const writer = () => {
      writeCount += 1
    }
    assert.throws(
      () =>
        exportAccountsToFile({
          entries,
          providers: ["mcloud"],
          home: box.home,
          platform: "linux",
          includeCredentials: true,
          statFile: fakeStatFor(0o777, 0o600),
          writeFile: writer,
        }),
      /目标目录可被其他用户写入/,
    )
    assert.equal(writeCount, 0)
    assert.throws(
      () =>
        exportAccountsToFile({
          entries,
          providers: ["mcloud"],
          home: box.home,
          platform: "linux",
          includeCredentials: true,
          statFile: fakeStatFor(0o755, 0o644),
          writeFile: writer,
          chmod: () => {},
        }),
      /权限过宽/,
    )
  } finally {
    box.cleanup()
  }
})

test("导出开关解析：显式值优先，其次插件选项，最后环境变量", () => {
  assert.equal(resolveIncludeCredentials({ env: {} }), false)
  assert.equal(resolveIncludeCredentials({ env: { MCLOUD_EXPORT_CREDENTIALS: "1" } }), true)
  assert.equal(resolveIncludeCredentials({ env: { MCLOUD_EXPORT_CREDENTIALS: "off" } }), false)
  assert.equal(resolveIncludeCredentials({ env: {}, options: { exportCredentials: true } }), true)
  assert.equal(
    resolveIncludeCredentials({ env: { MCLOUD_EXPORT_CREDENTIALS: "1" }, includeCredentials: false }),
    false,
  )
})

test("没有账号时返回提示，不写文件", () => {
  const box = sandbox({ qoder: { type: "oauth", access: "other" } })
  try {
    const message = exportAccountsMessage({ providers: ["mcloud"], home: box.home, env: box.env })
    assert.equal(message.message, "没有可导出的账号")
    assert.equal(existsSync(join(box.home, "Downloads")), false)
  } finally {
    box.cleanup()
  }
})

test("写失败时抛错，action 返回明确错误", async () => {
  const box = sandbox()
  try {
    const { entries } = readProviderStore({ providers: ["mcloud"], home: box.home, env: box.env })
    assert.throws(
      () =>
        exportAccountsToFile({
          entries,
          providers: ["mcloud"],
          home: box.home,
          writeFile: () => {
            throw new Error("EACCES: permission denied")
          },
        }),
      /permission denied/,
    )
    const blocked = sandbox()
    try {
      writeFileSync(join(blocked.home, "Downloads"), "not a directory")
      const plugin = await LingxiPlugin({}, { homeDirectory: blocked.home })
      const result = await plugin.auth.action(async () => ({}), {}, { id: "export-accounts" })
      assert.match(result.message, /导出失败/)
    } finally {
      blocked.cleanup()
    }
  } finally {
    box.cleanup()
  }
})

test("action 默认脱敏导出并返回消息，未知动作返回明确提示", async () => {
  const box = sandbox()
  try {
    const plugin = await LingxiPlugin({}, { homeDirectory: box.home })
    const result = await plugin.auth.action(async () => ({}), {}, { id: "export-accounts" })
    assert.match(result.message, /^已导出 2 个账号到 .+magpie-mcloud-accounts-\d{8}-\d{6}\.json/)
    assert.match(result.message, /已脱敏/)
    assert.match(result.message, /MCLOUD_EXPORT_CREDENTIALS/)
    assert.ok(result.message.length <= 300)
    const exportedText = readFileSync(join(box.home, "Downloads", result.message.match(/(magpie-mcloud-accounts-\d{8}-\d{6}\.json)/)[1]), "utf8")
    assert.ok(!exportedText.includes("fake-authorization-primary"))
    const unknown = await plugin.auth.action(async () => ({}), {}, { id: "nope" })
    assert.match(unknown.message, /未知动作/)
  } finally {
    box.cleanup()
  }
})

test("action 在插件选项或环境变量开启时导出完整凭据", async () => {
  const box = sandbox()
  try {
    const optionPlugin = await LingxiPlugin({}, { homeDirectory: box.home, exportCredentials: true })
    const optionResult = await optionPlugin.auth.action(async () => ({}), {}, { id: "export-accounts" })
    assert.match(optionResult.message, /^已导出 2 个账号到 .+magpie-mcloud-credentials-\d{8}-\d{6}\.json/)
    assert.match(optionResult.message, /含有效登录凭据/)
    assert.ok(optionResult.message.length <= 300)
    const credentialFile = optionResult.message.match(/(magpie-mcloud-credentials-\d{8}-\d{6}\.json)/)[1]
    assert.ok(readFileSync(join(box.home, "Downloads", credentialFile), "utf8").includes("fake-authorization-primary"))

    const savedFlag = process.env.MCLOUD_EXPORT_CREDENTIALS
    process.env.MCLOUD_EXPORT_CREDENTIALS = "1"
    try {
      const envPlugin = await LingxiPlugin({}, { homeDirectory: box.home })
      const envResult = await envPlugin.auth.action(async () => ({}), {}, { id: "export-accounts" })
      assert.match(envResult.message, /含有效登录凭据/)
      assert.match(envResult.message, /magpie-mcloud-credentials-/)
    } finally {
      if (savedFlag === undefined) delete process.env.MCLOUD_EXPORT_CREDENTIALS
      else process.env.MCLOUD_EXPORT_CREDENTIALS = savedFlag
    }
  } finally {
    box.cleanup()
  }
})
