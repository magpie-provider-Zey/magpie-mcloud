import assert from "node:assert/strict"
import test from "node:test"

import { _internal as chatInternals } from "../src/chat.mjs"
import { IMAGE_COMMAND, parseFrame } from "../src/protocol.mjs"
import { extractToolCalls, hasToolMarker, selectToolsForChoice } from "../src/tools.mjs"
import { uploadBase64 } from "../src/upload.mjs"

function seededRandom(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = state
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

function randomWord(random, alphabet, maxLength = 10) {
  const length = 1 + Math.floor(random() * maxLength)
  let word = ""
  for (let index = 0; index < length; index++) word += alphabet[Math.floor(random() * alphabet.length)]
  return word
}

const NAME_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789_-"

test("不变量：tool_choice 选出的工具永远是声明工具的子集（600 例）", () => {
  const random = seededRandom(20261213)
  const choices = ["auto", "required", "none", undefined]
  for (let round = 0; round < 600; round++) {
    const declaredTools = Array.from({ length: Math.floor(random() * 5) }, () => {
      const name = randomWord(random, NAME_ALPHABET, 6)
      return { type: "function", function: { name } }
    })
    const uniqueNames = new Set(declaredTools.map((toolDefinition) => toolDefinition.function.name))
    const declaredNames = new Set([...uniqueNames])
    let toolChoice = choices[Math.floor(random() * choices.length)]
    let chosenName = ""
    if (random() < 0.3) {
      chosenName = randomWord(random, NAME_ALPHABET, 6)
      toolChoice = { type: "function", function: { name: chosenName } }
    }
    const selected = selectToolsForChoice(declaredTools, toolChoice)
    for (const toolDefinition of selected.tools) {
      assert.ok(declaredNames.has(toolDefinition.function.name), "选出的工具必须被声明过")
    }
    if (toolChoice === "none" || declaredTools.length === 0) {
      assert.deepEqual(selected.tools, [])
      assert.equal(selected.required, false)
    }
    if (chosenName && declaredNames.has(chosenName)) {
      assert.deepEqual(selected.tools.map((toolDefinition) => toolDefinition.function.name), [chosenName])
    }
    if (toolChoice === "required" && declaredTools.length > 0) assert.equal(selected.required, true)
  }
})

test("不变量：解析后的正文永远不含工具标记（600 例）", () => {
  const random = seededRandom(987654)
  const declaredTools = [{ type: "function", function: { name: "read" } }]
  const bodies = [
    '{"name":"read","arguments":{"path":"a"}}',
    '{"name":"read","arguments":{}}',
    '{"name":"rm_rf","arguments":{}}',
    '{"name":"read","arguments":"{bad"',
    "not json at all",
    '<invoke name="read"><parameter name="path">a</parameter></invoke>',
  ]
  const requestId = "invariant-req-id"
  const wrappers = [
    `<tool_call request_id="${requestId}">`,
    `<tool_call name="read" request_id="${requestId}">`,
    `<invoke name="read" request_id="${requestId}">`,
  ]
  for (let round = 0; round < 600; round++) {
    const body = bodies[Math.floor(random() * bodies.length)]
    const wrapper = wrappers[Math.floor(random() * wrappers.length)]
    const closing = wrapper.startsWith("<invoke") ? "</invoke>" : "</tool_call>"
    const before = randomWord(random, "abc中文 ，。\n", 12)
    const after = randomWord(random, "abc中文 ，。\n", 12)
    const sourceText = `${before}${wrapper}${body}${closing}${after}`
    const parsed = extractToolCalls(sourceText, declaredTools, { requestId })
    assert.ok(!hasToolMarker(parsed.text), `正文里残留标记：${parsed.text}`)
    if (!parsed.calls.length && !parsed.rejected.length) {
      assert.ok(!hasToolMarker(sourceText))
    }
  }
})

test("不变量：文生图帧永远不算卡片，图片只来自 fileList（600 例）", () => {
  const random = seededRandom(424242)
  for (let round = 0; round < 600; round++) {
    const fileList = Array.from({ length: Math.floor(random() * 4) }, () => {
      const url = random() < 0.2 ? "" : `https://example.test/${randomWord(random, "abc012", 8)}.png`
      return {
        fileId: randomWord(random, NAME_ALPHABET, 6),
        category: random() < 0.5 ? "image" : random() < 0.5 ? "document" : undefined,
        content: url,
      }
    })
    const framePayload = JSON.stringify({
      success: true,
      data: {
        flowResult: {
          outContent: random() < 0.5 ? "" : randomWord(random, "abc中文", 12),
          reasoningContent: random() < 0.5 ? "想" : "",
          resultType: random() < 0.5 ? 4 : 1,
          finishReason: "stop",
          fileList,
        },
        outputCommand: random() < 0.5 ? { command: IMAGE_COMMAND } : { command: "000" },
      },
    })
    const frame = parseFrame(framePayload)
    assert.equal(frame.card, false, "文生图指令不能被当成功能推荐卡片")
    const expectedImageCount = fileList.filter(
      (fileItem) => fileItem.content && (!fileItem.category || fileItem.category === "image"),
    ).length
    assert.equal(frame.images.length, expectedImageCount)
    for (const imageEntry of frame.images) assert.ok(imageEntry.url.startsWith("https://"))
  }
})

test("不变量：卡片正文永远带指令码与上游文案（600 例）", () => {
  const random = seededRandom(13579)
  const commands = ["021", "036", "040", "043", "045"]
  const subCommands = ["", "036001", "036006", "043002"]
  for (let round = 0; round < 600; round++) {
    const command = commands[Math.floor(random() * commands.length)]
    const subCommand = subCommands[Math.floor(random() * subCommands.length)]
    const copy = random() < 0.5 ? randomWord(random, "abc中文", 14) : ""
    const message = chatInternals.cardMessage(copy, command, subCommand)
    assert.match(message, /^【云盘卡片/)
    assert.ok(message.includes(command), "卡片正文必须带指令码")
    if (copy) assert.ok(message.includes(copy), "有卡片文案就要带出来")
    if (!copy) assert.match(message, /没有卡片文案/)
  }
})

test("不变量：同一段图片内容只上传一次（400 例）", async () => {
  const random = seededRandom(31337)
  let networkCalls = 0
  const fakeFetch = async (url) => {
    networkCalls++
    const requestUrl = String(url)
    if (requestUrl.includes("/hcy/file/create")) {
      return Response.json({
        success: true,
        data: { fileId: "f-1", uploadId: "u-1", partInfos: [{ uploadUrl: "http://upload.test/part" }] },
      })
    }
    if (requestUrl.includes("/hcy/file/complete")) return Response.json({ success: true })
    return new Response("ok", { status: 200 })
  }
  for (let round = 0; round < 400; round++) {
    const payloadText = Buffer.from(randomWord(random, "abcdefgh", 20)).toString("base64")
    const authorization = `Basic token-${round}`
    const firstUpload = await uploadBase64({ authorization, base64Text: payloadText, originalName: "a.png", mime: "image/png", fetchImpl: fakeFetch })
    const callsAfterFirst = networkCalls
    const secondUpload = await uploadBase64({ authorization, base64Text: payloadText, originalName: "a.png", mime: "image/png", fetchImpl: fakeFetch })
    assert.equal(secondUpload.fileId, firstUpload.fileId)
    assert.equal(secondUpload.rapid, true)
    assert.equal(networkCalls, callsAfterFirst, "相同内容第二次不能再打上传接口")
  }
})
