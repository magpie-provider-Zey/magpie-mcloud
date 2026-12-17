import assert from "node:assert/strict"
import test, { after } from "node:test"

import { basicToken, startFakeUpstream } from "./helpers/fake-upstream.mjs"

const TOKEN = basicToken({ phone: "13800138000", secret: "image0001" })
const fakeUpstream = await startFakeUpstream()
after(() => fakeUpstream.close())
process.env.MCLOUD_AI_BASE = fakeUpstream.url
process.env.MCLOUD_USER_BASE = fakeUpstream.url

const { generateImages } = await import("../src/images.mjs")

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
