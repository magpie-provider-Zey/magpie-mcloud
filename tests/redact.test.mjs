import assert from "node:assert/strict"
import test from "node:test"

import { errorFromResponse } from "../src/chat.mjs"
import { redactHeaders, redactSummary, redactText } from "../src/redact.mjs"

test("redactText：Bearer、Basic、JWT、各类 Key 都抹掉", () => {
  const bearerHeaderText = redactText("Authorization: Bearer abcdef1234567890")
  assert.equal(bearerHeaderText, "Authorization: [REDACTED]")
  assert.ok(!bearerHeaderText.includes("abcdef1234567890"))

  const bearerOnlyText = redactText("请带 Bearer abcdef1234567890 重试")
  assert.equal(bearerOnlyText, "请带 Bearer [REDACTED] 重试")

  const basicText = redactText("Basic YWJjZGVmZ2hpamtsbW5vcA==")
  assert.equal(basicText, "Basic [REDACTED]")
  assert.ok(!basicText.includes("YWJjZGVmZ2hpamtsbW5vcA=="))

  const jwtToken = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"
  const jwtText = redactText(`令牌 ${jwtToken} 已泄露`)
  assert.ok(!jwtText.includes(jwtToken))
  assert.match(jwtText, /\[REDACTED\]/)

  for (const keyText of ["sk-proj-1234567890abcdef", "key-abcdef1234567890", "cpa_abcdef1234567890", "cpk_abcdef1234567890"]) {
    const redactedKeyText = redactText(`key=${keyText}`)
    assert.ok(!redactedKeyText.includes(keyText), keyText)
    assert.match(redactedKeyText, /\[REDACTED\]/)
  }
})

test("redactText：手机号保留前三位后四位，中间打码", () => {
  const maskedPhoneText = redactText("账号 13800138000 已登录，备用 13912345678")
  assert.ok(!maskedPhoneText.includes("13800138000"))
  assert.ok(!maskedPhoneText.includes("13912345678"))
  assert.match(maskedPhoneText, /138\*\*\*\*8000/)
  assert.match(maskedPhoneText, /139\*\*\*\*5678/)
})

test("redactText：mobile:手机号:令牌 组合与 token/authorization 字段整段打码", () => {
  const compositeText = redactText("mobile:13800138000:secret-token-value-123456")
  assert.ok(!compositeText.includes("13800138000"))
  assert.ok(!compositeText.includes("secret-token-value-123456"))
  assert.match(compositeText, /\[REDACTED\]/)

  const fieldText = redactText('{"authorization":"Basic abcdefgh","access_token":"tok123456789"}')
  assert.ok(!fieldText.includes("Basic abcdefgh"))
  assert.ok(!fieldText.includes("tok123456789"))
  assert.match(fieldText, /\[REDACTED\]/)
})

test("redactSummary：合并空白并按长度截断", () => {
  const summaryText = redactSummary("第一行\n\n第二行   Bearer abcdef1234567890", 20)
  assert.ok(summaryText.length <= 21)
  assert.ok(summaryText.endsWith("…"))
  assert.ok(!summaryText.includes("abcdef1234567890"))
})

test("redactHeaders：敏感头整值打码，其余头脱敏文本后保留", () => {
  const sourceHeaders = new Headers({
    Authorization: "Bearer secret-abcdef123456",
    Cookie: "token=abcdef123456",
    "X-Request-Id": "req-13800138000",
  })
  const redacted = redactHeaders(sourceHeaders)
  assert.equal(redacted.authorization, "[REDACTED]")
  assert.equal(redacted.cookie, "[REDACTED]")
  assert.ok(!redacted["x-request-id"].includes("13800138000"))
  assert.match(redacted["x-request-id"], /138\*\*\*\*8000/)
})

test("上游错误响应：errorFromResponse 对文案和 body 脱敏并保留响应头", async () => {
  const rawSecret = "Bearer abcdef1234567890"
  const upstreamResponse = new Response(
    JSON.stringify({ message: `拒绝 ${rawSecret} 13800138000`, code: "403001" }),
    {
      status: 400,
      headers: { "content-type": "application/json", "retry-after": "3" },
    },
  )
  const caughtError = await errorFromResponse(upstreamResponse)
  assert.ok(!caughtError.message.includes("abcdef1234567890"))
  assert.ok(!caughtError.message.includes("13800138000"))
  assert.ok(!String(caughtError.body).includes("abcdef1234567890"))
  assert.equal(caughtError.headers.get("retry-after"), "3")
  assert.equal(caughtError.status, 400)
  assert.equal(caughtError.code, "403001")
})
