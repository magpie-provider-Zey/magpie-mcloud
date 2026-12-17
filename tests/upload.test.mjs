import assert from "node:assert/strict"
import test, { after } from "node:test"

import { basicToken, frame, startFakeUpstream, stopFrame } from "./helpers/fake-upstream.mjs"

const fakeUpstream = await startFakeUpstream()
after(() => fakeUpstream.close())
process.env.MCLOUD_AI_BASE = fakeUpstream.url
process.env.MCLOUD_USER_BASE = fakeUpstream.url
process.env.MCLOUD_BENEFIT_BASE = fakeUpstream.url
process.env.MCLOUD_PERSONAL_BASE = fakeUpstream.url

const { uploadToCloud, uploadName, base64FromDataUrl, readAttachmentSource } = await import("../src/upload.mjs")
const { LingxiPlugin } = await import("../index.mjs")

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
)

test("文件名带内容哈希（避免上游按同名去重把不同图片合成一张）", () => {
  const pngFileName = uploadName(PNG, "photo.png")
  const jpgFileName = uploadName(PNG, "other.jpg")
  assert.match(pngFileName, /^ai_[0-9a-f]{12}\.png$/)
  assert.notEqual(pngFileName, jpgFileName, "扩展名不同，名字也应不同（同内容不同用途）")
  assert.equal(uploadName(Buffer.from("x")), uploadName(Buffer.from("x"), ""), "没原名也要稳定")
})

test("data: URL 拆得对", () => {
  const decodedImage = base64FromDataUrl("data:image/png;base64," + PNG.toString("base64"))
  assert.equal(decodedImage.mime, "image/png")
  assert.equal(Buffer.from(decodedImage.base64, "base64").length, PNG.length)
  assert.equal(base64FromDataUrl("https://example.com/a.png"), null, "外链不是 data URL")
})

test("三步上传：create → PUT → complete，拿到 fileId", async () => {
  const threeStepToken = basicToken({ secret: "uploadThreeStep" })
  fakeUpstream.setUploadRapid(false)
  const uploadResult = await uploadToCloud({ authorization: threeStepToken, buffer: PNG, mime: "image/png" })
  assert.equal(uploadResult.fileId, "f-test-1")
  assert.equal(uploadResult.rapid, false)

  const callDescriptions = fakeUpstream.uploads().map((requestRecord) => `${requestRecord.method} ${requestRecord.path}`)
  assert.ok(callDescriptions.includes("POST /hcy/file/create"))
  assert.ok(callDescriptions.some((callDescription) => callDescription.startsWith("PUT /put/")), "应该 PUT 内容")
  assert.ok(callDescriptions.includes("POST /hcy/file/complete"))

  const createRequest = fakeUpstream.uploads().find((requestRecord) => requestRecord.path === "/hcy/file/create")
  assert.equal(createRequest.body.contentHashAlgorithm, "sha256")
  assert.equal(createRequest.body.size, PNG.length)
  assert.match(createRequest.body.parentPath, /AI空间/)
  assert.equal(createRequest.body.partInfos.length, 1)
  assert.match(createRequest.body.name, /^ai_[0-9a-f]{12}/)
})

test("同一份内容第二次不再上传（缓存）", async () => {
  const repeatedUploadToken = basicToken({ secret: "uploadRepeated" })
  fakeUpstream.setUploadRapid(false)
  await uploadToCloud({ authorization: repeatedUploadToken, buffer: PNG, mime: "image/png" })
  const uploadCountBefore = fakeUpstream.uploads().length
  const secondUpload = await uploadToCloud({ authorization: repeatedUploadToken, buffer: PNG, mime: "image/png" })
  assert.equal(secondUpload.rapid, true)
  assert.equal(fakeUpstream.uploads().length, uploadCountBefore, "缓存命中就不该再打上传接口")
})

test("不同账号不共用上传缓存", async () => {
  const firstAccountToken = basicToken({ secret: "uploadFirstAccount" })
  fakeUpstream.setUploadRapid(false)
  await uploadToCloud({ authorization: firstAccountToken, buffer: PNG, mime: "image/png" })
  const uploadCountBefore = fakeUpstream.uploads().length
  const secondAccountToken = basicToken({ phone: "13900139000", secret: "uploadSecondAccount" })
  const secondUpload = await uploadToCloud({ authorization: secondAccountToken, buffer: PNG, mime: "image/png" })
  assert.equal(secondUpload.rapid, false, "不同账号必须重新上传")
  assert.ok(fakeUpstream.uploads().length > uploadCountBefore, "缓存键必须含账号")
})

test("秒传：只 create，不 PUT 也不 complete", async () => {
  const rapidUploadToken = basicToken({ secret: "uploadRapid" })
  fakeUpstream.setUploadRapid(true)
  const uploadCountBefore = fakeUpstream.uploads().length
  const uploadResult = await uploadToCloud({ authorization: rapidUploadToken, buffer: Buffer.from("秒传内容"), mime: "text/plain" })
  assert.equal(uploadResult.rapid, true)
  const callDescriptions = fakeUpstream.uploads().slice(uploadCountBefore).map((requestRecord) => `${requestRecord.method} ${requestRecord.path}`)
  assert.deepEqual(callDescriptions, ["POST /hcy/file/create"])
})

test("complete 失败：不静默吞也不写成功缓存，恢复后重新上传成功", async () => {
  const completeFailureToken = basicToken({ secret: "uploadCompleteFail" })
  const completeFailureBuffer = Buffer.from("complete-failure-content")
  fakeUpstream.setUploadRapid(false)
  fakeUpstream.setCompleteDown(true)
  try {
    const uploadCountBefore = fakeUpstream.uploads().length
    await assert.rejects(
      () => uploadToCloud({ authorization: completeFailureToken, buffer: completeFailureBuffer, mime: "text/plain" }),
      /文件上传完成确认失败/,
    )
    const failedCallDescriptions = fakeUpstream
      .uploads()
      .slice(uploadCountBefore)
      .map((requestRecord) => `${requestRecord.method} ${requestRecord.path}`)
    assert.ok(failedCallDescriptions.includes("POST /hcy/file/complete"))

    fakeUpstream.setCompleteDown(false)
    const uploadCountBeforeRetry = fakeUpstream.uploads().length
    const recoveredUpload = await uploadToCloud({
      authorization: completeFailureToken,
      buffer: completeFailureBuffer,
      mime: "text/plain",
    })
    assert.equal(recoveredUpload.fileId, "f-test-1")
    assert.equal(recoveredUpload.rapid, false, "失败没有写缓存，恢复后要重新三步上传")
    const retriedCallDescriptions = fakeUpstream
      .uploads()
      .slice(uploadCountBeforeRetry)
      .map((requestRecord) => `${requestRecord.method} ${requestRecord.path}`)
    assert.ok(retriedCallDescriptions.includes("POST /hcy/file/create"))
    assert.ok(retriedCallDescriptions.includes("POST /hcy/file/complete"))

    const uploadCountAfterRecovery = fakeUpstream.uploads().length
    const cachedUpload = await uploadToCloud({
      authorization: completeFailureToken,
      buffer: completeFailureBuffer,
      mime: "text/plain",
    })
    assert.equal(cachedUpload.rapid, true)
    assert.equal(fakeUpstream.uploads().length, uploadCountAfterRecovery)
  } finally {
    fakeUpstream.setCompleteDown(false)
  }
})

test("端到端：图片消息 → 上传 → 对话请求里挂 attachmentTypeList:[3]", async () => {
  const imageMessageToken = basicToken({ secret: "uploadImageMessage" })
  fakeUpstream.setUploadRapid(false)
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("图上是一个像素点", { finishReason: "stop" }))
    responseObject.end()
  })
  const hooks = await LingxiPlugin({})
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: imageMessageToken }))
  const responseObject = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "huoshan_deepseek_v4_1_flash",
      stream: false,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "这张图是什么" },
            { type: "image_url", image_url: { url: "data:image/png;base64," + PNG.toString("base64") } },
          ],
        },
      ],
    }),
  })
  assert.equal(responseObject.status, 200)
  assert.equal((await responseObject.json()).choices[0].message.content, "图上是一个像素点")

  const chatRequest = fakeUpstream.chats().at(-1).body
  assert.ok(chatRequest.dialogueInput.attachment, "对话请求里要有 attachment")
  assert.deepEqual(chatRequest.dialogueInput.attachment.attachmentTypeList, [3])
  assert.equal(chatRequest.dialogueInput.attachment.fileList[0].fileId, "f-test-1")
  assert.match(chatRequest.dialogueInput.dialogue, /\[图片\]/, "正文里留占位，别把 base64 塞进提示词")
  assert.ok(!chatRequest.dialogueInput.dialogue.includes("base64"), "base64 绝不能进提示词")
})

test("附件上传失败：明确报错，不发对话请求，也不静默丢文件", async () => {
  fakeUpstream.setUploadDown(true)
  try {
    fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
      responseObject.writeHead(200, { "content-type": "text/event-stream" })
      responseObject.write(frame("不该走到这里", { finishReason: "stop" }))
      responseObject.end()
    })
    const hooks = await LingxiPlugin({})
    const loader = await hooks.auth.loader(async () => ({ type: "api", key: basicToken({ secret: "upload0004" }) }))
    const chatCountBefore = fakeUpstream.chats().length
    const responseObject = await loader.fetch(`${loader.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "huoshan_deepseek_v4_1_flash",
        stream: false,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "这张图是什么" },
              { type: "image_url", image_url: { url: "data:image/png;base64," + PNG.toString("base64") } },
            ],
          },
        ],
      }),
    })
    assert.equal(responseObject.status, 500, "上传服务的 5xx 原样返回，不改写成 502")
    const errorBody = await responseObject.json()
    assert.match(errorBody.error.message, /附件上传失败/)
    assert.match(errorBody.error.message, /上传服务暂时不可用/)
    assert.equal(fakeUpstream.chats().length, chatCountBefore, "附件失败时不该继续对话")
  } finally {
    fakeUpstream.setUploadDown(false)
  }
})

test("端到端：文档分片 → attachmentTypeList:[5]", async () => {
  fakeUpstream.setUploadRapid(false)
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("文档里说的是测试", { finishReason: "stop" }))
    responseObject.end()
  })
  const pdfBuffer = Buffer.from("%PDF-1.4 假装是 pdf")
  const hooks = await LingxiPlugin({})
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: basicToken({ secret: "upload0002" }) }))
  await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "huoshan_deepseek_v4_1_flash",
      stream: false,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "总结这份文件" },
            {
              type: "file",
              filename: "a.pdf",
              file: { file_data: "data:application/pdf;base64," + pdfBuffer.toString("base64") },
            },
          ],
        },
      ],
    }),
  })
  const chatRequest = fakeUpstream.chats().at(-1).body
  assert.deepEqual(chatRequest.dialogueInput.attachment.attachmentTypeList, [5])
  assert.match(chatRequest.dialogueInput.attachment.fileList[0].name, /^ai_[0-9a-f]{12}\.pdf$/)
})

test("历史图片与工具结果图片都会收集，同一图片只上传一次", async () => {
  fakeUpstream.setUploadRapid(false)
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream" })
    responseObject.write(frame("好", { finishReason: "stop" }))
    responseObject.end()
  })
  const hooks = await LingxiPlugin({})
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: basicToken({ secret: "upload0003" }) }))
  const imageAttachment = { type: "image_url", image_url: { url: "data:image/png;base64," + PNG.toString("base64") } }
  const uploadCountBefore = fakeUpstream.uploads().length
  await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "huoshan_deepseek_v4_1_flash",
      stream: false,
      messages: [
        { role: "user", content: [{ type: "text", text: "第一张图" }, imageAttachment] },
        { role: "assistant", content: "看到了" },
        {
          role: "tool",
          tool_call_id: "c-img",
          name: "screenshot",
          content: [{ type: "text", text: "工具截图如下" }, imageAttachment],
        },
      ],
    }),
  })
  const chatRequest = fakeUpstream.chats().at(-1).body
  assert.ok(chatRequest.dialogueInput.attachment, "历史/工具结果图片应上传附件")
  assert.deepEqual(chatRequest.dialogueInput.attachment.attachmentTypeList, [3])
  assert.equal(chatRequest.dialogueInput.attachment.fileList.length, 1, "同一张图片只挂一次")
  const createCalls = fakeUpstream.uploads().slice(uploadCountBefore).filter((requestRecord) => requestRecord.path === "/hcy/file/create")
  assert.equal(createCalls.length, 1, "同一张图片只上传一次")
  const dialogue = String(chatRequest.dialogueInput.dialogue)
  const toolResultIndex = dialogue.indexOf("工具截图如下")
  assert.ok(toolResultIndex >= 0)
  assert.match(dialogue.slice(toolResultIndex), /\[图片\]/, "图片要排在工具结果文字之后")
})

test("模型能力：声明了附件能力", async () => {
  const hooks = await LingxiPlugin({})
  const cfg = {}
  hooks.config(cfg)
  const modelEntry = cfg.provider.mcloud.models["huoshan_deepseek_v4_1_flash"]
  assert.equal(modelEntry.capabilities.attachment, true)
  assert.deepEqual(modelEntry.modalities.input, ["text", "image"])
})


test("附件 URL 拒绝内网", async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    return new Response("x")
  }
  await assert.rejects(() => readAttachmentSource("http://192.168.1.10/a.png", { fetchImpl }), /内网|本机/)
  assert.equal(calls, 0)
})

test("附件 URL 拒绝回环、未指定地址与 IPv4 映射地址", async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    return new Response("x")
  }
  for (const blockedUrl of [
    "http://localhost/a.png",
    "http://localhost./a.png",
    "http://127.0.0.1:3425/a.png",
    "http://127.1.2.3/a.png",
    "http://[::1]:3425/a.png",
    "http://0.0.0.0/a.png",
    "http://[::]/a.png",
    "http://[::ffff:127.0.0.1]/a.png",
  ]) {
    await assert.rejects(() => readAttachmentSource(blockedUrl, { fetchImpl }), /内网|本机/, blockedUrl)
  }
  assert.equal(calls, 0)
})

test("附件重定向到内网被拒绝", async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    return new Response(null, { status: 302, headers: { location: "http://10.0.0.1/a.png" } })
  }
  await assert.rejects(() => readAttachmentSource("https://example.com/a.png", { fetchImpl }), /内网|本机/)
  assert.equal(calls, 1)
})

test("附件重定向到回环被拒绝", async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    return new Response(null, { status: 302, headers: { location: "http://127.0.0.1:3425/a.png" } })
  }
  await assert.rejects(() => readAttachmentSource("https://example.com/a.png", { fetchImpl }), /内网|本机/)
  assert.equal(calls, 1)
})

test("附件超过上限被拒绝", async () => {
  const fetchImpl = async () => new Response("x", { headers: { "content-length": String(33 * 1024 * 1024) } })
  await assert.rejects(() => readAttachmentSource("https://example.com/a.png", { fetchImpl }), /上限/)
})

test("上传边界：空内容直接报错，不发请求", async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    return new Response("{}", { status: 200 })
  }
  await assert.rejects(
    () => uploadToCloud({ authorization: "Basic upload-empty-content", buffer: Buffer.alloc(0), fetchImpl }),
    /空的/,
  )
  assert.equal(calls, 0)
})

test("上传边界：create 既非秒传也没给 uploadUrl → 明确报错", async () => {
  const fetchImpl = async () =>
    new Response(JSON.stringify({ success: true, data: { fileId: "f-no-url" } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  await assert.rejects(
    () => uploadToCloud({ authorization: "Basic upload-no-url", buffer: Buffer.from("no-url-content"), fetchImpl }),
    /没给 uploadUrl/,
  )
})

test("上传边界：PUT 成功但始终没有 fileId → 明确报错，不写缓存", async () => {
  let callCount = 0
  const fetchImpl = async (requestUrl, init) => {
    callCount += 1
    if (String(requestUrl).includes("/hcy/file/create")) {
      return new Response(
        JSON.stringify({
          success: true,
          data: { uploadId: "up-missing-file", partInfos: [{ partNumber: 1, uploadUrl: "https://upload.example.test/missing-file" }] },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )
    }
    if (init?.method === "PUT") return new Response("ok", { status: 200 })
    throw new Error(`意外请求：${requestUrl}`)
  }
  await assert.rejects(
    () => uploadToCloud({ authorization: "Basic upload-no-fileid", buffer: Buffer.from("missing-file-id-content"), fetchImpl }),
    /没给 fileId/,
  )
  assert.equal(callCount, 2)
})

test("上传边界：PUT 失败文案带状态码并脱敏，不写成功缓存", async () => {
  const uploadBuffer = Buffer.from("put-failure-content")
  let callCount = 0
  const fetchImpl = async (requestUrl, init) => {
    callCount += 1
    if (String(requestUrl).includes("/hcy/file/create")) {
      return new Response(
        JSON.stringify({
          success: true,
          data: { fileId: "f-put-fail", uploadId: "up-put-fail", partInfos: [{ partNumber: 1, uploadUrl: "https://upload.example.test/put-fail" }] },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )
    }
    if (init?.method === "PUT") {
      return new Response("upload denied Basic YWJjZGVmZ2hpamtsbW5vcA== for 13800138000", { status: 500 })
    }
    throw new Error(`意外请求：${requestUrl}`)
  }
  await assert.rejects(
    () => uploadToCloud({ authorization: "Basic upload-put-fail", buffer: uploadBuffer, fetchImpl }),
    (putFailure) => {
      assert.match(putFailure.message, /文件内容上传失败：HTTP 500/)
      assert.ok(!putFailure.message.includes("YWJjZGVmZ2hpamtsbW5vcA=="), "PUT 失败文案不能带出令牌")
      assert.ok(!putFailure.message.includes("13800138000"), "PUT 失败文案不能带出完整手机号")
      assert.match(putFailure.message, /\[REDACTED\]/)
      return true
    },
  )
  assert.equal(callCount, 2)
})
