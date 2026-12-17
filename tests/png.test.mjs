import assert from "node:assert/strict"
import crypto from "node:crypto"
import test from "node:test"
import { deflateSync } from "node:zlib"

import { inspectPng, preparePng, uploadBase64 } from "../src/upload.mjs"

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let byteValue = 0; byteValue < 256; byteValue += 1) {
    let remainder = byteValue
    for (let bitIndex = 0; bitIndex < 8; bitIndex += 1) {
      remainder = remainder & 1 ? 0xedb88320 ^ (remainder >>> 1) : remainder >>> 1
    }
    table[byteValue] = remainder >>> 0
  }
  return table
})()

function crc32Of(buffer) {
  let remainder = 0xffffffff
  for (const byteValue of buffer) remainder = CRC32_TABLE[(remainder ^ byteValue) & 0xff] ^ (remainder >>> 8)
  return (remainder ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, "ascii"), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32Of(body))
  return Buffer.concat([length, body, crc])
}

function rgbPng(size) {
  const rows = []
  for (let rowIndex = 0; rowIndex < size; rowIndex += 1) {
    const row = Buffer.alloc(1 + size * 3)
    for (let columnIndex = 0; columnIndex < size; columnIndex += 1) {
      row[1 + columnIndex * 3] = 255
    }
    rows.push(row)
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8
  header[9] = 2
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ])
}

function palette1Png(size) {
  const rows = []
  for (let rowIndex = 0; rowIndex < size; rowIndex += 1) {
    const row = Buffer.alloc(1 + Math.ceil(size / 8))
    rows.push(row)
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 1
  header[9] = 3
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("PLTE", Buffer.from([255, 0, 0, 0, 0, 0])),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ])
}

function corruptCrc(pngBuffer) {
  const corrupted = Buffer.from(pngBuffer)
  corrupted[29] ^= 0xff
  return corrupted
}

function truncateAt(pngBuffer, keepLength) {
  return pngBuffer.subarray(0, keepLength)
}

test("PNG：校验通过的图片原样返回（不改字节）", () => {
  const validPng = rgbPng(8)
  assert.equal(inspectPng(validPng).ok, true)
  assert.equal(preparePng(validPng), validPng)
})

test("PNG：1 bit 调色板图片原样通过（不强行转 8 bit）", () => {
  const palettePng = palette1Png(16)
  const pngState = inspectPng(palettePng)
  assert.equal(pngState.ok, true)
  assert.equal(preparePng(palettePng), palettePng)
})

test("PNG：CRC 坏掉但块结构完整 → 无损重算 CRC，像素数据不变", () => {
  const validPng = rgbPng(8)
  const corrupted = corruptCrc(validPng)
  assert.equal(inspectPng(corrupted).ok, false)
  const repaired = preparePng(corrupted)
  assert.notEqual(repaired, corrupted)
  assert.equal(inspectPng(repaired).ok, true)
  const idatOffset = repaired.indexOf(Buffer.from("IDAT", "latin1"))
  assert.ok(idatOffset > 0)
  assert.deepEqual(
    repaired.subarray(idatOffset, idatOffset + 40),
    validPng.subarray(validPng.indexOf(Buffer.from("IDAT", "latin1")), validPng.indexOf(Buffer.from("IDAT", "latin1")) + 40),
    "IDAT 数据不能改",
  )
})

test("PNG：结构断裂（截断）→ 400 invalid_request，不上传", () => {
  const truncated = truncateAt(rgbPng(8), 40)
  assert.throws(
    () => preparePng(truncated),
    (caughtError) => caughtError.status === 400 && caughtError.code === "invalid_request" && /PNG/.test(caughtError.message),
  )
})

test("PNG：非 PNG 内容不处理", () => {
  const notPng = Buffer.from("not a png")
  assert.equal(inspectPng(notPng).isPng, false)
  assert.equal(preparePng(notPng), notPng)
})

test("上传：transform 在哈希前执行，contentHash 与修复后字节一致", async () => {
  const validPng = rgbPng(8)
  const corrupted = corruptCrc(validPng)
  const createBodies = []
  const fakeFetch = async (url, init) => {
    const requestUrl = String(url)
    if (requestUrl.includes("/hcy/file/create")) {
      createBodies.push(JSON.parse(init.body))
      return Response.json({
        success: true,
        data: { fileId: "f-png", uploadId: "u-png", partInfos: [{ uploadUrl: "http://upload.test/part" }] },
      })
    }
    if (requestUrl.includes("/hcy/file/complete")) return Response.json({ success: true })
    return new Response("ok", { status: 200 })
  }
  await uploadBase64({
    authorization: "Basic png-transform",
    base64Text: corrupted.toString("base64"),
    originalName: "a.png",
    mime: "image/png",
    transform: preparePng,
    fetchImpl: fakeFetch,
  })
  const expectedHash = crypto.createHash("sha256").update(preparePng(corrupted)).digest("hex")
  assert.equal(createBodies[0].contentHash, expectedHash)
})
