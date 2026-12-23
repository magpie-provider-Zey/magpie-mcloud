import assert from "node:assert/strict"
import test, { after } from "node:test"
import zlib from "node:zlib"

import { basicToken, startFakeUpstream } from "./helpers/fake-upstream.mjs"

const TOKEN = basicToken({ phone: "13800138000", secret: "image0001" })
const fakeUpstream = await startFakeUpstream()
after(() => fakeUpstream.close())
process.env.MCLOUD_AI_BASE = fakeUpstream.url
process.env.MCLOUD_USER_BASE = fakeUpstream.url
process.env.MCLOUD_PERSONAL_BASE = fakeUpstream.url
delete process.env.MCLOUD_WATERMARK_CROP
delete process.env.MCLOUD_WATERMARK_CROP_RATIO
const realFetch = globalThis.fetch
const testAssetBuffers = new Map()
const assetRequestLog = []

globalThis.fetch = (requestInput, init = {}) => {
  const requestUrl =
    typeof requestInput === "string"
      ? requestInput
      : requestInput instanceof URL
        ? requestInput.href
        : (requestInput?.url ?? "")
  if (requestUrl.startsWith("https://assets.example.test/")) {
    assetRequestLog.push(requestUrl)
    if (testAssetBuffers.has(requestUrl)) {
      return Promise.resolve(
        new Response(testAssetBuffers.get(requestUrl), {
          status: 200,
          headers: { "content-type": "image/png" },
        }),
      )
    }
    return Promise.resolve(new Response("not found", { status: 404 }))
  }
  if (requestUrl.includes("/hcy/file/getDownloadUrl")) {
    const parsedBody = JSON.parse(String(init.body || "{}"))
    const relinkedUrl = `https://assets.example.test/img/relinked-${parsedBody.fileId}.png`
    testAssetBuffers.set(relinkedUrl, Buffer.from("relinked-image-bytes"))
    return Promise.resolve(
      Response.json({
        success: true,
        data: { fileId: parsedBody.fileId, url: relinkedUrl, expiration: Date.now() + 900000 },
      }),
    )
  }
  return realFetch(requestInput, init)
}

const {
  DEFAULT_WATERMARK_CROP_RATIO,
  generateImages,
  cropImageBottom,
  configuredWatermarkCrop,
  configuredWatermarkCropRatio,
  resolveWatermarkCrop,
} = await import("../src/images.mjs")
const { inspectPng } = await import("../src/upload.mjs")
const { LingxiPlugin } = await import("../index.mjs")

function buildPngChunk(chunkType, chunkData) {
  const typeBuffer = Buffer.from(chunkType, "latin1")
  const lengthBuffer = Buffer.alloc(4)
  lengthBuffer.writeUInt32BE(chunkData.length)
  const crcBuffer = Buffer.alloc(4)
  crcBuffer.writeUInt32BE(zlib.crc32(Buffer.concat([typeBuffer, chunkData])) >>> 0)
  return Buffer.concat([lengthBuffer, typeBuffer, chunkData, crcBuffer])
}

function buildTestPng(imageWidth, imageHeight) {
  const rows = []
  for (let rowIndex = 0; rowIndex < imageHeight; rowIndex += 1) {
    const rowBuffer = Buffer.alloc(1 + imageWidth * 3)
    for (let columnIndex = 0; columnIndex < imageWidth; columnIndex += 1) {
      rowBuffer[1 + columnIndex * 3] = (rowIndex * 24) % 256
      rowBuffer[2 + columnIndex * 3] = (columnIndex * 32) % 256
      rowBuffer[3 + columnIndex * 3] = 200
    }
    rows.push(rowBuffer)
  }
  const headerBuffer = Buffer.alloc(13)
  headerBuffer.writeUInt32BE(imageWidth, 0)
  headerBuffer.writeUInt32BE(imageHeight, 4)
  headerBuffer[8] = 8
  headerBuffer[9] = 2
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    buildPngChunk("IHDR", headerBuffer),
    buildPngChunk("IDAT", zlib.deflateSync(Buffer.concat(rows))),
    buildPngChunk("IEND", Buffer.alloc(0)),
  ])
}

function pngScanlineStateOf(pngBuffer) {
  const chunks = []
  let offset = 8
  while (offset + 12 <= pngBuffer.length) {
    const dataLength = pngBuffer.readUInt32BE(offset)
    const chunkType = pngBuffer.subarray(offset + 4, offset + 8).toString("latin1")
    const dataEnd = offset + 8 + dataLength
    chunks.push({ type: chunkType, data: pngBuffer.subarray(offset + 8, dataEnd) })
    offset = dataEnd + 4
    if (chunkType === "IEND") break
  }
  const compressedIdat = Buffer.concat(
    chunks.filter((chunk) => chunk.type === "IDAT").map((chunk) => chunk.data),
  )
  return {
    width: pngBuffer.readUInt32BE(16),
    height: pngBuffer.readUInt32BE(20),
    scanlines: zlib.inflateSync(compressedIdat),
  }
}

function createCropRecorder() {
  return {
    assetDownloads: 0,
    downloadUrlFetches: 0,
    createBodies: [],
    uploadedBuffers: [],
    downloadUrlBodies: [],
  }
}

function createCroppingFetch({ sourceBuffer, assetUrl, downloadUrl, recorder }) {
  return async (requestInput, init = {}) => {
    const requestUrl =
      typeof requestInput === "string"
        ? requestInput
        : requestInput instanceof URL
          ? requestInput.href
          : (requestInput?.url ?? "")
    if (requestUrl === assetUrl) {
      recorder.assetDownloads += 1
      return new Response(sourceBuffer, { status: 200, headers: { "content-type": "image/png" } })
    }
    if (requestUrl === downloadUrl) {
      recorder.downloadUrlFetches += 1
      return new Response(sourceBuffer, { status: 200, headers: { "content-type": "image/png" } })
    }
    if (requestUrl.includes("/hcy/file/create")) {
      recorder.createBodies.push(JSON.parse(String(init.body || "{}")))
      return Response.json({
        success: true,
        data: {
          fileId: "f-cropped",
          uploadId: "upload-cropped",
          partInfos: [{ partNumber: 1, uploadUrl: "http://upload.example.test/part/f-cropped" }],
        },
      })
    }
    if (requestUrl.startsWith("http://upload.example.test/")) {
      recorder.uploadedBuffers.push(Buffer.from(init.body))
      return new Response("ok", { status: 200 })
    }
    if (requestUrl.includes("/hcy/file/complete")) {
      return Response.json({ success: true, data: { fileId: "f-cropped" } })
    }
    if (requestUrl.includes("/hcy/file/getDownloadUrl")) {
      recorder.downloadUrlBodies.push(JSON.parse(String(init.body || "{}")))
      return Response.json({
        success: true,
        data: { fileId: "f-cropped", url: downloadUrl, expiration: Date.now() + 900000 },
      })
    }
    return realFetch(requestInput, init)
  }
}

function setImageGenerationHandler(imageUrl, fileName = "watermark.png") {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
    responseObject.write(
      `data: ${JSON.stringify({
        success: true,
        data: {
          sessionId: "s-watermark",
          flowResult: {
            finishReason: "stop",
            fileList: [{ fileId: "f-watermark", name: fileName, category: "image", content: imageUrl }],
          },
        },
      })}\n\n`,
    )
    responseObject.end()
  })
}

test("图片生成：command 002 的 fileList 转成图片结果，上游没报 model 时不自称模型", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
    responseObject.write(
      `data: ${JSON.stringify({
        success: true,
        data: {
          sessionId: "s-image-1",
          flowResult: {
            fileList: [
              { fileId: "f-image-1", name: "cat.jpg", category: "image", content: "https://example.test/cat.jpg" },
            ],
          },
        },
      })}\n\n`,
    )
    responseObject.end()
  })
  const result = await generateImages({ authorization: TOKEN, userId: "u-test-1", prompt: "画一只猫" })
  assert.equal(result.sessionId, "s-image-1")
  assert.equal(result.data.length, 1)
  assert.equal(result.data[0].url, "https://example.test/cat.jpg")
  assert.equal(result.model, "", "上游没给 modelType 时不能编一个模型名")
  const imageRequest = fakeUpstream.chats().at(-1)
  assert.equal(imageRequest.body.dialogueInput.command.command, "002")
  assert.equal(imageRequest.body.dialogueInput.dialogue, "画一只猫")
})

test("图片生成：如实带回上游 flowResult.modelType", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
    responseObject.write(
      `data: ${JSON.stringify({
        success: true,
        data: {
          sessionId: "s-image-2",
          flowResult: {
            modelType: "Seedream-5.0-flash",
            finishReason: "stop",
            fileList: [{ fileId: "f2", category: "image", content: "https://example.test/dog.jpg" }],
          },
        },
      })}\n\n`,
    )
    responseObject.end()
  })
  const result = await generateImages({ authorization: TOKEN, userId: "u-test-1", prompt: "画一只狗" })
  assert.equal(result.model, "Seedream-5.0-flash")
  assert.equal(result.data[0].url, "https://example.test/dog.jpg")
})

test("图片生成：上游挂起时超时中止", async () => {
  const hangingFetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      if (init.signal.aborted) return reject(init.signal.reason)
      init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true })
    })
  await assert.rejects(
    () => generateImages({ authorization: TOKEN, userId: "u-test-1", prompt: "画一只猫", fetchImpl: hangingFetch, timeoutMs: 30 }),
    (caughtError) => caughtError?.name === "TimeoutError",
  )
})

test("图片生成：流空闲超时 → TimeoutError 504 并取消 reader", async () => {
  const textEncoder = new TextEncoder()
  let cancelCalled = false
  const stalledStreamFetch = () =>
    Promise.resolve(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              textEncoder.encode(
                `data: ${JSON.stringify({
                  success: true,
                  data: { flowResult: { fileList: [{ category: "image", content: "https://example.test/x.png" }] } },
                })}\n\n`,
              ),
            )
          },
          cancel() {
            cancelCalled = true
          },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    )
  const caughtError = await generateImages({
    authorization: TOKEN,
    userId: "u-test-1",
    prompt: "画一只猫",
    fetchImpl: stalledStreamFetch,
    idleTimeoutMs: 30,
    firstPacketTimeoutMs: 500,
  }).then(
    () => null,
    (error) => error,
  )
  assert.equal(caughtError?.name, "TimeoutError")
  assert.equal(caughtError?.status, 504)
  assert.match(caughtError?.message, /没有新数据/)
  assert.equal(cancelCalled, true)
})

test("图片生成：收到 finishReason stop 就收尾并取消 reader，不等连接关闭", async () => {
  const textEncoder = new TextEncoder()
  let cancelCalled = false
  const openStreamFetch = () =>
    Promise.resolve(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              textEncoder.encode(
                `data: ${JSON.stringify({
                  success: true,
                  data: {
                    flowResult: {
                      modelType: "Seedream-5.0-flash",
                      finishReason: "stop",
                      fileList: [{ category: "image", content: "https://example.test/y.png" }],
                    },
                  },
                })}\n\n`,
              ),
            )
          },
          cancel() {
            cancelCalled = true
          },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    )
  const startAt = Date.now()
  const result = await generateImages({
    authorization: TOKEN,
    userId: "u-test-1",
    prompt: "画一只猫",
    fetchImpl: openStreamFetch,
    idleTimeoutMs: 5_000,
  })
  assert.ok(Date.now() - startAt < 500, "stop 帧后应立即收尾")
  assert.equal(result.data[0].url, "https://example.test/y.png")
  assert.equal(result.model, "Seedream-5.0-flash")
  assert.equal(cancelCalled, true)
})

test("水印裁剪：默认关闭，比例默认 0.07，环境变量越界或非法回落默认", () => {
  assert.equal(configuredWatermarkCrop({}), false)
  assert.equal(configuredWatermarkCrop({ MCLOUD_WATERMARK_CROP: "1" }), true)
  assert.equal(configuredWatermarkCrop({ MCLOUD_WATERMARK_CROP: "off" }), false)
  assert.equal(resolveWatermarkCrop(undefined, {}), false)
  assert.equal(resolveWatermarkCrop(true, {}), true)
  assert.equal(resolveWatermarkCrop(false, { MCLOUD_WATERMARK_CROP: "1" }), false)
  assert.equal(resolveWatermarkCrop("false", { MCLOUD_WATERMARK_CROP: "1" }), false)
  assert.equal(resolveWatermarkCrop("0", { MCLOUD_WATERMARK_CROP: "1" }), false)
  assert.equal(resolveWatermarkCrop("true", {}), false)
  assert.equal(resolveWatermarkCrop(undefined, { MCLOUD_WATERMARK_CROP: "1" }), true)
  assert.equal(DEFAULT_WATERMARK_CROP_RATIO, 0.07)
  assert.equal(configuredWatermarkCropRatio({}), DEFAULT_WATERMARK_CROP_RATIO)
  assert.equal(configuredWatermarkCropRatio({ MCLOUD_WATERMARK_CROP_RATIO: "0.12" }), 0.12)
  assert.equal(configuredWatermarkCropRatio({ MCLOUD_WATERMARK_CROP_RATIO: "0" }), DEFAULT_WATERMARK_CROP_RATIO)
  assert.equal(configuredWatermarkCropRatio({ MCLOUD_WATERMARK_CROP_RATIO: "0.9" }), DEFAULT_WATERMARK_CROP_RATIO)
  assert.equal(configuredWatermarkCropRatio({ MCLOUD_WATERMARK_CROP_RATIO: "abc" }), DEFAULT_WATERMARK_CROP_RATIO)
})

test("水印裁剪：generateImages 收到非布尔 watermarkCrop 时按关处理", async () => {
  const savedCrop = process.env.MCLOUD_WATERMARK_CROP
  delete process.env.MCLOUD_WATERMARK_CROP
  try {
    for (const value of ["false", "0", "no", 1]) {
      const sourceUrl = "https://assets.example.test/img/truthy-not-bool.png"
      setImageGenerationHandler(sourceUrl, "truthy.png")
      const requestCountBefore = assetRequestLog.length
      const result = await generateImages({
        authorization: basicToken({ phone: "13800138000", secret: "truthyCrop0001" }),
        userId: "u-test-1",
        prompt: "画一只猫",
        watermarkCrop: value,
      })
      assert.equal(result.data[0].url, sourceUrl)
      assert.equal(result.data[0].buffer, undefined)
      assert.equal(assetRequestLog.length, requestCountBefore)
    }
  } finally {
    if (savedCrop === undefined) delete process.env.MCLOUD_WATERMARK_CROP
    else process.env.MCLOUD_WATERMARK_CROP = savedCrop
  }
})

test("水印裁剪：按高度比例裁掉底部行，PNG 块结构与像素内容不变", () => {
  const sourcePng = buildTestPng(20, 40)
  const cropped = cropImageBottom(sourcePng, 0.25)
  assert.ok(cropped)
  assert.equal(cropped.width, 20)
  assert.equal(cropped.height, 30)
  assert.equal(cropped.removedRows, 10)
  assert.equal(cropped.mime, "image/png")
  assert.equal(inspectPng(cropped.buffer).ok, true)
  const sourceState = pngScanlineStateOf(sourcePng)
  const croppedState = pngScanlineStateOf(cropped.buffer)
  assert.equal(croppedState.width, 20)
  assert.equal(croppedState.height, 30)
  const scanlineLength = 1 + 20 * 3
  assert.deepEqual(croppedState.scanlines, sourceState.scanlines.subarray(0, 30 * scanlineLength))
  assert.equal(cropImageBottom(Buffer.from("not-a-png")), null)
})

test("水印裁剪：默认关闭时不下载、不上传、不改图片链接", async () => {
  const sourceUrl = "https://assets.example.test/img/plain-default.png"
  setImageGenerationHandler(sourceUrl, "plain.png")
  const requestCountBefore = assetRequestLog.length
  const result = await generateImages({ authorization: TOKEN, userId: "u-test-1", prompt: "画一只猫" })
  assert.equal(result.data[0].url, sourceUrl)
  assert.equal(result.data[0].buffer, undefined)
  assert.equal(assetRequestLog.length, requestCountBefore)
})

test("水印裁剪：开启后下载原图、裁剪底部并重传换链", async () => {
  const sourceBuffer = buildTestPng(24, 40)
  const sourceUrl = "https://assets.example.test/img/watermark-source.png"
  const relinkedUrl = "https://assets.example.test/img/watermark-relinked.png"
  setImageGenerationHandler(sourceUrl, "watermark.png")
  const recorder = createCropRecorder()
  const croppingFetch = createCroppingFetch({
    sourceBuffer,
    assetUrl: sourceUrl,
    downloadUrl: relinkedUrl,
    recorder,
  })
  const result = await generateImages({
    authorization: basicToken({ phone: "13800138000", secret: "wmCropDirect001" }),
    userId: "u-test-1",
    prompt: "画一只猫",
    fetchImpl: croppingFetch,
    watermarkCrop: true,
    watermarkCropRatio: 0.25,
  })
  assert.equal(result.data[0].url, relinkedUrl)
  assert.ok(result.data[0].buffer)
  const expectedCropped = cropImageBottom(sourceBuffer, 0.25)
  assert.deepEqual(result.data[0].buffer, expectedCropped.buffer)
  assert.equal(result.data[0].buffer.readUInt32BE(20), 30)
  assert.equal(inspectPng(result.data[0].buffer).ok, true)
  assert.equal(recorder.assetDownloads, 1)
  assert.equal(recorder.downloadUrlFetches, 0)
  assert.equal(recorder.createBodies.length, 1)
  assert.equal(recorder.createBodies[0].contentType, "image/png")
  assert.equal(recorder.createBodies[0].size, result.data[0].buffer.length)
  assert.match(recorder.createBodies[0].name, /^ai_[0-9a-f]{12}\.png$/)
  assert.equal(recorder.uploadedBuffers.length, 1)
  assert.deepEqual(recorder.uploadedBuffers[0], result.data[0].buffer)
  assert.deepEqual(recorder.downloadUrlBodies, [{ fileId: "f-cropped" }])
})

test("水印裁剪：开启但图片不是可裁剪 PNG 时保留原链接不报错", async () => {
  const sourceUrl = "https://assets.example.test/img/watermark-jpeg.png"
  const jpegBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9])
  setImageGenerationHandler(sourceUrl, "watermark.jpg")
  const recorder = createCropRecorder()
  const croppingFetch = createCroppingFetch({
    sourceBuffer: jpegBuffer,
    assetUrl: sourceUrl,
    downloadUrl: "https://assets.example.test/img/never.png",
    recorder,
  })
  const result = await generateImages({
    authorization: basicToken({ phone: "13800138000", secret: "wmCropFallback1" }),
    userId: "u-test-1",
    prompt: "画一只猫",
    fetchImpl: croppingFetch,
    watermarkCrop: true,
    watermarkCropRatio: 0.1,
  })
  assert.equal(result.data[0].url, sourceUrl)
  assert.equal(result.data[0].buffer, undefined)
  assert.equal(recorder.createBodies.length, 0)
})

test("水印裁剪：环境变量开启并设置比例后直接调用 generateImages 生效", async () => {
  const savedCrop = process.env.MCLOUD_WATERMARK_CROP
  const savedRatio = process.env.MCLOUD_WATERMARK_CROP_RATIO
  process.env.MCLOUD_WATERMARK_CROP = "1"
  process.env.MCLOUD_WATERMARK_CROP_RATIO = "0.2"
  try {
    const sourceBuffer = buildTestPng(16, 20)
    const sourceUrl = "https://assets.example.test/img/env-watermark.png"
    const relinkedUrl = "https://assets.example.test/img/env-watermark-relinked.png"
    setImageGenerationHandler(sourceUrl, "env-watermark.png")
    const recorder = createCropRecorder()
    const croppingFetch = createCroppingFetch({
      sourceBuffer,
      assetUrl: sourceUrl,
      downloadUrl: relinkedUrl,
      recorder,
    })
    const result = await generateImages({
      authorization: basicToken({ phone: "13800138000", secret: "wmCropEnv00001" }),
      userId: "u-test-1",
      prompt: "画一只猫",
      fetchImpl: croppingFetch,
    })
    assert.equal(result.data[0].url, relinkedUrl)
    assert.equal(result.data[0].buffer.readUInt32BE(20), 16)
  } finally {
    if (savedCrop === undefined) delete process.env.MCLOUD_WATERMARK_CROP
    else process.env.MCLOUD_WATERMARK_CROP = savedCrop
    if (savedRatio === undefined) delete process.env.MCLOUD_WATERMARK_CROP_RATIO
    else process.env.MCLOUD_WATERMARK_CROP_RATIO = savedRatio
  }
})

test("水印裁剪：/v1/images/generations 默认返回原图，插件选项开启后返回裁剪图 b64_json", async () => {
  const sourceBuffer = buildTestPng(16, 20)
  const sourceUrl = "https://assets.example.test/img/loader-watermark.png"
  setImageGenerationHandler(sourceUrl, "loader-watermark.png")
  testAssetBuffers.set(sourceUrl, sourceBuffer)

  const defaultPlugin = await LingxiPlugin({})
  const defaultLoader = await defaultPlugin.auth.loader(async () => ({
    type: "api",
    key: basicToken({ phone: "13800138000", secret: "wmCropLoader001" }),
  }))
  const defaultResponse = await defaultLoader.fetch(`${defaultLoader.baseURL}/images/generations`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "画一只猫", n: 1 }),
  })
  assert.equal(defaultResponse.status, 200)
  const defaultBody = await defaultResponse.json()
  assert.deepEqual(Buffer.from(defaultBody.data[0].b64_json, "base64"), sourceBuffer)

  const cropPlugin = await LingxiPlugin({}, { watermarkCrop: true, watermarkCropRatio: 0.25 })
  const cropLoader = await cropPlugin.auth.loader(async () => ({
    type: "api",
    key: basicToken({ phone: "13800138000", secret: "wmCropLoader002" }),
  }))
  const cropResponse = await cropLoader.fetch(`${cropLoader.baseURL}/images/generations`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "画一只猫", n: 1 }),
  })
  assert.equal(cropResponse.status, 200)
  const cropBody = await cropResponse.json()
  const croppedBuffer = Buffer.from(cropBody.data[0].b64_json, "base64")
  assert.equal(croppedBuffer.readUInt32BE(20), 15)
  assert.equal(inspectPng(croppedBuffer).ok, true)
})
