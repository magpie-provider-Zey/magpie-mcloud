import crypto from "node:crypto"

import { postJson } from "./api.mjs"
import { redactText } from "./redact.mjs"

export function personalBase() {
  return (process.env.MCLOUD_PERSONAL_BASE || "https://personal-kd-njs.yun.139.com").replace(/\/+$/, "")
}

export const CHAT_FOLDER = "/AI空间/AI助手/对话文件"

export const ATTACH = Object.freeze({ image: 3, document: 5 })

const uploadedFileCache = new Map()
const UPLOAD_CACHE_TTL_MS = 6 * 60 * 60 * 1000
const UPLOAD_CACHE_MAX_ENTRIES = 200

const MIME_BY_EXTENSION = Object.freeze({
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
  heic: "image/heic",
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  json: "application/json",
})

function sha256Hex(value) {
  return crypto.createHash("sha256").update(value).digest("hex")
}

function uploadCacheKeyOf(authorization, contentHash) {
  return `${sha256Hex(String(authorization ?? "")).slice(0, 16)}:${contentHash}`
}

function rememberUploadedFile(cacheKey, uploadRecord) {
  if (uploadedFileCache.size >= UPLOAD_CACHE_MAX_ENTRIES) {
    const oldestEntry = [...uploadedFileCache.entries()].sort(
      (leftEntry, rightEntry) => leftEntry[1].storedAt - rightEntry[1].storedAt,
    )[0]
    if (oldestEntry) uploadedFileCache.delete(oldestEntry[0])
  }
  uploadedFileCache.set(cacheKey, { ...uploadRecord, storedAt: Date.now() })
}

function recallUploadedFile(cacheKey) {
  const cachedUpload = uploadedFileCache.get(cacheKey)
  if (!cachedUpload) return null
  if (Date.now() - cachedUpload.storedAt > UPLOAD_CACHE_TTL_MS) {
    uploadedFileCache.delete(cacheKey)
    return null
  }
  return cachedUpload
}

export function mimeFromName(originalName = "") {
  const extensionMatch = /\.([A-Za-z0-9]{1,8})$/.exec(String(originalName))
  return extensionMatch ? MIME_BY_EXTENSION[extensionMatch[1].toLowerCase()] || "" : ""
}

export function uploadName(fileBuffer, originalName = "") {
  return uploadNameFromHash(sha256Hex(fileBuffer), originalName)
}

function uploadNameFromHash(contentHash, originalName = "") {
  const extensionMatch = /\.([A-Za-z0-9]{1,8})$/.exec(originalName)
  const extension = extensionMatch ? `.${extensionMatch[1].toLowerCase()}` : ""
  return `ai_${contentHash.slice(0, 12)}${extension}`
}

async function uploadBufferToCloud({
  authorization,
  buffer: fileBuffer,
  name,
  originalName = "",
  mime = "application/octet-stream",
  parentPath = CHAT_FOLDER,
  fetchImpl = fetch,
  signal,
  contentHash: knownContentHash,
}) {
  if (!fileBuffer || !fileBuffer.length) throw new Error("要上传的文件是空的")
  const fileSize = fileBuffer.length
  const contentHash = knownContentHash || sha256Hex(fileBuffer)
  const fileName = name || uploadNameFromHash(contentHash, originalName)
  const cacheKey = uploadCacheKeyOf(authorization, contentHash)

  const cachedUpload = recallUploadedFile(cacheKey)
  if (cachedUpload) return { fileId: cachedUpload.fileId, name: cachedUpload.name, size: fileSize, rapid: true }

  const createResponse = await postJson(`${personalBase()}/hcy/file/create`, {
    authorization,
    version: "v1",
    fetchImpl,
    signal,
    body: {
      fileRenameMode: "auto_rename",
      contentType: mime,
      type: "file",
      name: fileName,
      size: fileSize,
      contentHashAlgorithm: "sha256",
      contentHash,
      parallelUpload: false,
      partInfos: [{ parallelHashCtx: { partOffset: 0 }, partNumber: 1, partSize: fileSize }],
      parentPath,
    },
  })
  const createData = createResponse.data || {}
  let fileId = String(createData.fileId || "")
  let uploadId = String(createData.uploadId || "")
  const uploadParts = Array.isArray(createData.partInfos) ? createData.partInfos : []
  const rapidUpload = !!createData.rapidUpload || !!createData.exist

  if (!rapidUpload) {
    const uploadPart = uploadParts.find((candidatePart) => candidatePart && (candidatePart.uploadUrl || candidatePart.url)) || {}
    const uploadUrl = String(uploadPart.uploadUrl || uploadPart.url || "")
    if (!uploadUrl) throw new Error("上传接口没给 uploadUrl（既不是秒传也没有分片地址）")
    if (!uploadId) uploadId = String(uploadPart.uploadId || createData.uploadId || "")
    const putResponse = await fetchImpl(uploadUrl, {
      method: "PUT",
      headers: { "content-type": mime },
      body: fileBuffer,
      signal,
    })
    if (!putResponse.ok) {
      const putErrorText = await putResponse.text().catch(() => "")
      throw new Error(`文件内容上传失败：HTTP ${putResponse.status} ${redactText(putErrorText).slice(0, 120)}`)
    }
    if (!fileId) fileId = String(uploadPart.fileId || "")
  }

  if (!fileId) throw new Error("上传接口没给 fileId")

  if (!rapidUpload) {
    try {
      await postJson(`${personalBase()}/hcy/file/complete`, {
        authorization,
        version: "v1",
        fetchImpl,
        signal,
        body: { fileId, uploadId, contentHash, contentHashAlgorithm: "sha256", size: fileSize },
      })
    } catch (completeFailure) {
      throw new Error(`文件上传完成确认失败：${redactText(String(completeFailure?.message || completeFailure)).slice(0, 300)}`)
    }
  }

  const uploadResult = { fileId, name: fileName, size: fileSize, rapid: rapidUpload }
  rememberUploadedFile(cacheKey, { fileId, name: fileName, size: fileSize })
  return uploadResult
}

export async function uploadToCloud({
  authorization,
  buffer: fileBuffer,
  name,
  originalName = "",
  mime = "application/octet-stream",
  parentPath = CHAT_FOLDER,
  fetchImpl = fetch,
  signal,
} = {}) {
  return uploadBufferToCloud({ authorization, buffer: fileBuffer, name, originalName, mime, parentPath, fetchImpl, signal })
}

export async function uploadBase64({
  authorization,
  base64Text,
  originalName = "",
  mime,
  parentPath = CHAT_FOLDER,
  fetchImpl = fetch,
  signal,
  transform,
} = {}) {
  const encodedText = String(base64Text || "").replace(/\s+/g, "")
  if (!encodedText) throw new Error("要上传的内容是空的")
  let fileBuffer = Buffer.from(encodedText, "base64")
  if (!fileBuffer.length) throw new Error("要上传的内容是空的")
  if (typeof transform === "function") fileBuffer = transform(fileBuffer)
  const contentHash = sha256Hex(fileBuffer)
  return uploadBufferToCloud({
    authorization,
    buffer: fileBuffer,
    contentHash,
    name: uploadNameFromHash(contentHash, originalName),
    mime: mime || mimeFromName(originalName) || "application/octet-stream",
    parentPath,
    fetchImpl,
    signal,
  })
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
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

function crc32Of(fileBuffer) {
  let remainder = 0xffffffff
  for (const byteValue of fileBuffer) remainder = CRC32_TABLE[(remainder ^ byteValue) & 0xff] ^ (remainder >>> 8)
  return (remainder ^ 0xffffffff) >>> 0
}

function pngChunksOf(fileBuffer) {
  const chunks = []
  let offset = 8
  while (offset + 12 <= fileBuffer.length) {
    const length = fileBuffer.readUInt32BE(offset)
    const type = fileBuffer.subarray(offset + 4, offset + 8).toString("latin1")
    if (!/^[A-Za-z]{4}$/.test(type)) return { chunks, brokenReason: `块类型异常（偏移 ${offset}）` }
    const dataEnd = offset + 8 + length
    if (dataEnd + 4 > fileBuffer.length) return { chunks, brokenReason: `${type} 块长度超出文件（偏移 ${offset}）` }
    chunks.push({
      offset,
      dataEnd,
      type,
      storedCrc: fileBuffer.readUInt32BE(dataEnd),
      computedCrc: crc32Of(fileBuffer.subarray(offset + 4, dataEnd)),
    })
    offset = dataEnd + 4
    if (type === "IEND") break
  }
  return { chunks, brokenReason: "" }
}

export function inspectPng(fileBuffer) {
  if (!fileBuffer?.length || fileBuffer.length < 8 || !fileBuffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { isPng: false, ok: false, reason: "" }
  }
  const { chunks, brokenReason } = pngChunksOf(fileBuffer)
  if (brokenReason) return { isPng: true, ok: false, reason: brokenReason, chunks }
  if (!chunks.length || chunks[0].type !== "IHDR") return { isPng: true, ok: false, reason: "缺少 IHDR", chunks }
  if (chunks.at(-1).type !== "IEND") return { isPng: true, ok: false, reason: "缺少 IEND", chunks }
  const badChunks = chunks.filter((chunkEntry) => chunkEntry.storedCrc !== chunkEntry.computedCrc)
  return {
    isPng: true,
    ok: badChunks.length === 0,
    reason: badChunks.length ? `${badChunks.map((chunkEntry) => chunkEntry.type).join("/")} 的 CRC 校验失败` : "",
    chunks,
    badChunks,
  }
}

export function preparePng(fileBuffer) {
  const pngState = inspectPng(fileBuffer)
  if (!pngState.isPng || pngState.ok) return fileBuffer
  if (!pngState.chunks?.length || pngState.chunks.at(-1).type !== "IEND") {
    const pngError = new Error(`图片不是完整的 PNG：${pngState.reason}`)
    pngError.status = 400
    pngError.code = "invalid_request"
    throw pngError
  }
  const repairedParts = [PNG_SIGNATURE]
  for (const chunkEntry of pngState.chunks) {
    const chunkBody = fileBuffer.subarray(chunkEntry.offset + 4, chunkEntry.dataEnd)
    const crcBuffer = Buffer.alloc(4)
    crcBuffer.writeUInt32BE(chunkEntry.computedCrc)
    repairedParts.push(fileBuffer.subarray(chunkEntry.offset, chunkEntry.offset + 4), chunkBody, crcBuffer)
  }
  return Buffer.concat(repairedParts)
}

export function base64FromDataUrl(url) {
  const urlText = String(url || "")
  const dataUrlMatch = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(urlText)
  if (!dataUrlMatch) return null
  const mime = dataUrlMatch[1] || "application/octet-stream"
  const encodedText = dataUrlMatch[2]
    ? dataUrlMatch[3].replace(/\s+/g, "")
    : Buffer.from(decodeURIComponent(dataUrlMatch[3]), "utf8").toString("base64")
  if (!encodedText) return null
  return { base64: encodedText, mime }
}

export function imageUrlOf(messagePart) {
  if (!messagePart) return ""
  if (typeof messagePart.image_url === "string") return messagePart.image_url
  if (messagePart.image_url && typeof messagePart.image_url.url === "string") return messagePart.image_url.url
  if (typeof messagePart.url === "string") return messagePart.url
  if (messagePart.source?.type === "base64" && messagePart.source?.data) {
    return `data:${messagePart.source.media_type || "image/png"};base64,${messagePart.source.data}`
  }
  return ""
}

export function fileSourceOf(messagePart) {
  if (!messagePart) return ""
  for (const candidate of [
    messagePart.file?.file_data,
    messagePart.file_data,
    messagePart.data,
    messagePart.file?.data,
    messagePart.source?.type === "base64" ? `data:${messagePart.source.media_type || "application/octet-stream"};base64,${messagePart.source.data}` : "",
  ]) {
    if (typeof candidate === "string" && candidate) return candidate
  }
  return ""
}

const ATTACHMENT_USER_AGENT =
  "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36"
const ATTACHMENT_MAX_BYTES = 32 * 1024 * 1024
const ATTACHMENT_TIMEOUT_MS = 30_000
const ATTACHMENT_MAX_REDIRECTS = 3

function isPrivateAttachmentHost(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "")
  if (!host) return true
  if (host === "localhost" || host === "::" || host === "::1") return true
  if (/^127\./.test(host) || host.startsWith("::ffff:")) return true
  if (/\.(local|internal|lan|home)$/.test(host)) return true
  if (/^(fc|fd|fe80):/i.test(host)) return true
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!ipv4) return false
  const [first, second] = [Number(ipv4[1]), Number(ipv4[2])]
  return first === 0 || first === 10 || first === 127 || (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168)
}

function attachmentUrlOf(value) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error(`附件 URL 不合法：${String(value).slice(0, 160)}`)
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`附件只支持 http/https：${url.protocol}`)
  }
  if (isPrivateAttachmentHost(url.hostname)) {
    throw new Error(`附件 URL 指向本机或内网，已拒绝：${url.hostname}`)
  }
  return url
}

async function downloadAttachment(urlValue, { fetchImpl, signal }) {
  let current = attachmentUrlOf(urlValue)
  for (let redirects = 0; ; redirects += 1) {
    const timeout = AbortSignal.timeout(ATTACHMENT_TIMEOUT_MS)
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
    const response = await fetchImpl(current, {
      headers: { "user-agent": ATTACHMENT_USER_AGENT },
      redirect: "manual",
      signal: requestSignal,
    })
    if (response.status >= 300 && response.status < 400) {
      if (redirects >= ATTACHMENT_MAX_REDIRECTS) throw new Error(`附件重定向次数过多：${urlValue.slice(0, 160)}`)
      const location = response.headers.get("location")
      if (!location) throw new Error(`附件重定向没有 Location：${urlValue.slice(0, 160)}`)
      current = attachmentUrlOf(new URL(location, current).href)
      continue
    }
    if (!response.ok) throw new Error(`附件下载失败：HTTP ${response.status} ${String(urlValue).slice(0, 160)}`)
    const declaredLength = Number(response.headers.get("content-length"))
    if (declaredLength > ATTACHMENT_MAX_BYTES) throw new Error(`附件超过 ${ATTACHMENT_MAX_BYTES / 1024 / 1024} MiB 上限`)
    const reader = response.body?.getReader()
    if (!reader) return { buffer: Buffer.alloc(0), contentType: response.headers.get("content-type"), finalUrl: current }
    const chunks = []
    let total = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > ATTACHMENT_MAX_BYTES) {
        await reader.cancel().catch(() => {})
        throw new Error(`附件超过 ${ATTACHMENT_MAX_BYTES / 1024 / 1024} MiB 上限`)
      }
      chunks.push(Buffer.from(value))
    }
    return { buffer: Buffer.concat(chunks), contentType: response.headers.get("content-type"), finalUrl: current }
  }
}

export async function readAttachmentSource(source, { originalName = "", fetchImpl = fetch, signal } = {}) {
  const sourceText = String(source || "")
  if (!sourceText) return null
  const encodedImage = base64FromDataUrl(sourceText)
  if (encodedImage) return { base64: encodedImage.base64, mime: encodedImage.mime }
  if (/^https?:\/\//i.test(sourceText)) {
    const downloaded = await downloadAttachment(sourceText, { fetchImpl, signal })
    if (!downloaded.buffer.length) return null
    const contentType = String(downloaded.contentType || "").split(";")[0].trim()
    return {
      buffer: downloaded.buffer,
      mime: contentType || mimeFromName(originalName) || mimeFromName(downloaded.finalUrl.pathname) || "application/octet-stream",
    }
  }
  return null
}
