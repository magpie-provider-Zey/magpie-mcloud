import zlib from "node:zlib"
import {
  AI_BASE,
  UpstreamError,
  configuredFirstPacketTimeoutMs,
  configuredStreamIdleTimeoutMs,
  fetchWithTimeout,
  h5Version,
  localIso,
  postJson,
  requestHeaders,
  sourceChannel,
} from "./api.mjs"
import { errorFromResponse } from "./chat.mjs"
import { envFlag } from "./config.mjs"
import { readSse } from "./protocol.mjs"
import { redactText } from "./redact.mjs"
import { personalBase, readAttachmentSource, uploadToCloud } from "./upload.mjs"

const IMAGE_COMMAND = "002"
export const DEFAULT_WATERMARK_CROP_RATIO = 0.07
export const MIN_WATERMARK_CROP_RATIO = 0.005
export const MAX_WATERMARK_CROP_RATIO = 0.5
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PNG_CHANNEL_COUNT_BY_COLOR_TYPE = Object.freeze({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 })

export function normalizeWatermarkCropRatio(rawRatio) {
  if (rawRatio === undefined || rawRatio === null || String(rawRatio).trim() === "") {
    return DEFAULT_WATERMARK_CROP_RATIO
  }
  const numericRatio = Number(rawRatio)
  if (
    !Number.isFinite(numericRatio) ||
    numericRatio < MIN_WATERMARK_CROP_RATIO ||
    numericRatio > MAX_WATERMARK_CROP_RATIO
  ) {
    return DEFAULT_WATERMARK_CROP_RATIO
  }
  return numericRatio
}

export function configuredWatermarkCrop(env = process.env) {
  return envFlag(env, "MCLOUD_WATERMARK_CROP", false)
}

export function resolveWatermarkCrop(option, env = process.env) {
  if (option === undefined || option === null) return configuredWatermarkCrop(env)
  return option === true
}

export function configuredWatermarkCropRatio(env = process.env) {
  return normalizeWatermarkCropRatio(env?.MCLOUD_WATERMARK_CROP_RATIO)
}

function pngChunksFromBuffer(pngBuffer) {
  if (pngBuffer.length < 8 || !pngBuffer.subarray(0, 8).equals(PNG_SIGNATURE)) return null
  const chunks = []
  let offset = 8
  while (offset + 12 <= pngBuffer.length) {
    const dataLength = pngBuffer.readUInt32BE(offset)
    const chunkType = pngBuffer.subarray(offset + 4, offset + 8).toString("latin1")
    if (!/^[A-Za-z]{4}$/.test(chunkType)) return null
    const dataEnd = offset + 8 + dataLength
    if (dataEnd + 4 > pngBuffer.length) return null
    chunks.push({ type: chunkType, data: pngBuffer.subarray(offset + 8, dataEnd) })
    offset = dataEnd + 4
    if (chunkType === "IEND") break
  }
  return chunks
}

function pngChunkBufferOf(chunkType, chunkData) {
  const typeBuffer = Buffer.from(chunkType, "latin1")
  const lengthBuffer = Buffer.alloc(4)
  lengthBuffer.writeUInt32BE(chunkData.length)
  const crcBuffer = Buffer.alloc(4)
  crcBuffer.writeUInt32BE(zlib.crc32(Buffer.concat([typeBuffer, chunkData])) >>> 0)
  return Buffer.concat([lengthBuffer, typeBuffer, chunkData, crcBuffer])
}

export function cropImageBottom(imageBuffer, ratio = DEFAULT_WATERMARK_CROP_RATIO) {
  if (!imageBuffer?.length) return null
  const chunks = pngChunksFromBuffer(imageBuffer)
  if (!chunks?.length) return null
  const headerChunk = chunks.find((chunk) => chunk.type === "IHDR")
  if (!headerChunk || headerChunk.data.length !== 13) return null
  const imageWidth = headerChunk.data.readUInt32BE(0)
  const imageHeight = headerChunk.data.readUInt32BE(4)
  const bitDepth = headerChunk.data[8]
  const colorType = headerChunk.data[9]
  const compressionMethod = headerChunk.data[10]
  const filterMethod = headerChunk.data[11]
  const interlaceMethod = headerChunk.data[12]
  const channelCount = PNG_CHANNEL_COUNT_BY_COLOR_TYPE[colorType]
  if (!imageWidth || !imageHeight || !channelCount || ![1, 2, 4, 8, 16].includes(bitDepth)) return null
  if (compressionMethod !== 0 || filterMethod !== 0 || interlaceMethod !== 0) return null
  const boundedRatio = normalizeWatermarkCropRatio(ratio)
  const scanlineByteLength = 1 + Math.ceil((imageWidth * channelCount * bitDepth) / 8)
  const compressedIdat = Buffer.concat(
    chunks.filter((chunk) => chunk.type === "IDAT").map((chunk) => chunk.data),
  )
  if (!compressedIdat.length) return null
  let inflatedScanlines
  try {
    inflatedScanlines = zlib.inflateSync(compressedIdat)
  } catch {
    return null
  }
  if (inflatedScanlines.length < imageHeight * scanlineByteLength) return null
  const removedRowCount = Math.min(imageHeight - 1, Math.max(1, Math.round(imageHeight * boundedRatio)))
  if (removedRowCount <= 0) return null
  const croppedHeight = imageHeight - removedRowCount
  let compressedCropped
  try {
    compressedCropped = zlib.deflateSync(inflatedScanlines.subarray(0, croppedHeight * scanlineByteLength))
  } catch {
    return null
  }
  const updatedHeaderData = Buffer.from(headerChunk.data)
  updatedHeaderData.writeUInt32BE(croppedHeight, 4)
  const outputParts = [PNG_SIGNATURE]
  let idatWritten = false
  for (const chunk of chunks) {
    if (chunk.type === "IDAT") {
      if (!idatWritten) {
        outputParts.push(pngChunkBufferOf("IDAT", compressedCropped))
        idatWritten = true
      }
      continue
    }
    if (chunk.type === "IHDR") outputParts.push(pngChunkBufferOf("IHDR", updatedHeaderData))
    else outputParts.push(pngChunkBufferOf(chunk.type, chunk.data))
  }
  if (!idatWritten) return null
  return {
    buffer: Buffer.concat(outputParts),
    mime: "image/png",
    width: imageWidth,
    height: croppedHeight,
    removedRows: removedRowCount,
  }
}

async function requestFileDownloadUrl({ authorization, fileId, fetchImpl = fetch, signal }) {
  const downloadResponse = await postJson(`${personalBase()}/hcy/file/getDownloadUrl`, {
    authorization,
    version: "v1",
    fetchImpl,
    signal,
    body: { fileId },
  })
  const downloadUrl = String(downloadResponse?.data?.url || downloadResponse?.url || "")
  if (!downloadUrl) {
    throw new UpstreamError("取裁剪后图片的下载地址失败：响应里没有 url", {
      status: 502,
      body: JSON.stringify(downloadResponse).slice(0, 500),
    })
  }
  return downloadUrl
}

async function relinkCroppedImage({ authorization, imageItem, watermarkCropRatio, fetchImpl, signal }) {
  try {
    const downloadedSource = await readAttachmentSource(imageItem.url, { fetchImpl, signal })
    if (!downloadedSource?.buffer?.length) return null
    const croppedImage = cropImageBottom(downloadedSource.buffer, watermarkCropRatio)
    if (!croppedImage) return null
    const uploadedFile = await uploadToCloud({
      authorization,
      buffer: croppedImage.buffer,
      originalName: "image.png",
      mime: croppedImage.mime,
      fetchImpl,
      signal,
    })
    const downloadUrl = await requestFileDownloadUrl({
      authorization,
      fileId: uploadedFile.fileId,
      fetchImpl,
      signal,
    })
    return { ...imageItem, url: downloadUrl, buffer: croppedImage.buffer }
  } catch (cropError) {
    if (cropError?.name === "AbortError") throw cropError
    return null
  }
}

function imageRequestBody({ userId, prompt, sessionId }) {
  return {
    userId,
    sessionId: sessionId || "",
    applicationType: "chat",
    applicationId: "",
    sourceChannel: sourceChannel(),
    dialogueInput: {
      dialogue: prompt,
      prompt: "",
      inputTime: localIso(),
      enableForceLlm: false,
      enableForceNetworkSearch: false,
      enableModelThinking: false,
      enableAllNetworkSearch: false,
      enableKnowledgeAndNetworkSearch: false,
      enableRegenerate: false,
      versionInfo: { h5Version: h5Version() },
      extInfo: "{}",
      sortInfo: {},
      command: { command: IMAGE_COMMAND },
      toolSetting: { imageToolSetting: { enableLlmDescribe: true } },
    },
  }
}

export async function generateImages({
  authorization,
  userId,
  prompt,
  sessionId,
  fetchImpl = fetch,
  signal,
  timeoutMs = configuredFirstPacketTimeoutMs(),
  idleTimeoutMs = configuredStreamIdleTimeoutMs(),
  firstPacketTimeoutMs = configuredFirstPacketTimeoutMs(),
  watermarkCrop = resolveWatermarkCrop(undefined),
  watermarkCropRatio = configuredWatermarkCropRatio(),
} = {}) {
  const requestBody = imageRequestBody({ userId, prompt, sessionId })
  const upstreamResponse = await fetchWithTimeout({
    url: `${AI_BASE}/api/outer/assistant/chat/v2/add`,
    init: {
      method: "POST",
      headers: requestHeaders({ authorization, version: "v1", accept: "text/event-stream" }),
      body: JSON.stringify(requestBody),
    },
    fetchImpl,
    signal,
    timeoutMs,
  })
  const contentType = upstreamResponse.headers.get("content-type") || ""
  if (!upstreamResponse.ok || contentType.includes("application/json")) throw await errorFromResponse(upstreamResponse)

  const images = []
  let streamError = null
  let resolvedSessionId = sessionId || ""
  let upstreamModel = ""
  await readSse(
    upstreamResponse.body,
    (payload) => {
      let frame = null
      try {
        frame = JSON.parse(payload)
      } catch {
        return
      }
      const frameData = frame?.data || {}
      if (frameData.sessionId) resolvedSessionId = frameData.sessionId
      if (frame?.success === false) {
        streamError = new UpstreamError(redactText(String(frame.message || frame.msg || "图片生成失败")), {
          code: String(frame.code || ""),
          body: redactText(payload.slice(0, 2000)),
        })
        return true
      }
      const flowResult = frameData.flowResult || {}
      if (typeof flowResult.modelType === "string" && flowResult.modelType.trim()) {
        upstreamModel = flowResult.modelType.trim()
      }
      if (flowResult.errorCode && flowResult.errorCode !== "0000") {
        streamError = new UpstreamError(redactText(String(flowResult.errorMessage || "图片生成失败")), {
          status: 502,
          code: String(flowResult.errorCode),
          body: redactText(payload.slice(0, 2000)),
        })
        return true
      }
      for (const fileItem of Array.isArray(flowResult.fileList) ? flowResult.fileList : []) {
        if (!fileItem?.content || (fileItem.category && fileItem.category !== "image")) continue
        if (images.some((existingImage) => existingImage.url === fileItem.content)) continue
        images.push({ url: fileItem.content, fileId: fileItem.fileId || "", name: fileItem.name || "" })
      }
      const finished =
        flowResult.finishReason === "stop" || frameData.finishReason === "stop" || !!frameData.isTypeWriteEnd
      return finished === true
    },
    { idleTimeoutMs, firstPacketTimeoutMs, signal },
  )
  if (streamError) throw streamError
  if (!images.length) throw new UpstreamError("上游没有返回图片", { status: 502 })
  const finalImages = []
  const cropEnabled = resolveWatermarkCrop(watermarkCrop)
  for (const imageItem of images) {
    if (!cropEnabled) {
      finalImages.push(imageItem)
      continue
    }
    const relinkedImage = await relinkCroppedImage({
      authorization,
      imageItem,
      watermarkCropRatio,
      fetchImpl,
      signal,
    })
    finalImages.push(relinkedImage || imageItem)
  }
  return { created: Math.floor(Date.now() / 1000), data: finalImages, sessionId: resolvedSessionId, model: upstreamModel }
}
