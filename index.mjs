import { readFileSync } from "node:fs"
import {
  accountModels,
  ensureUserId,
  isCredentialFailure,
  resolveModelType,
  runWithAccountModel,
} from "./src/account.mjs"
import { AI_BASE, fetchUserId } from "./src/api.mjs"
import { findBrowser, LOGIN_PAGE, startLoginWindow } from "./src/cdp-login.mjs"
import { estimateTokens, runTurn } from "./src/chat.mjs"
import { accountCooldownRemaining } from "./src/cooldown.mjs"
import { generateImages, resolveWatermarkCrop } from "./src/images.mjs"
import { accountLabel, isExpired, maskPhone, normalizeCredential } from "./src/credential.mjs"
import { CODES, errorResponse, jsonError, notImplemented, signInRequired } from "./src/errors.mjs"
import { ICON } from "./src/icon.mjs"
import {
  EXPORT_ACTION_ID,
  exportAccountsMessage,
  resolveIncludeCredentials,
  withExportAction,
} from "./src/export-accounts.mjs"
import { waitForAccountRequestSlot } from "./src/pacing.mjs"
import { validateChatParameters, validateImageParameters } from "./src/params.mjs"
import { IMAGE_COMMAND } from "./src/protocol.mjs"
import {
  PROVIDER,
  PROVIDER_NAME,
  VERIFIED_IMAGE_MODEL_IDS,
  echoedModelOf,
  fallbackModels,
  fromAccountConfig,
  isUnverifiedImageModel,
  isVerifiedImageModel,
  knownPublicModelIdOf,
  modelRequestMatches,
  publicModelIdOf,
  publicModelNameOf,
} from "./src/models.mjs"
import { DEFAULT_BUDGET, DEFAULT_HISTORY_BUDGET } from "./src/prompt.mjs"
import { redactText } from "./src/redact.mjs"
import { selectToolsForChoice } from "./src/tools.mjs"
import { readMemberPlan, readTokenBenefit, tokenWindowFromBenefit } from "./src/usage.mjs"
import {
  ATTACH,
  imageUrlOf,
  fileSourceOf,
  preparePng,
  readAttachmentSource,
  uploadBase64,
  uploadToCloud,
} from "./src/upload.mjs"

const PROVIDER_SDK = "@ai-sdk/openai-compatible"

const LOGIN_HELP =
  "在任意一台装了浏览器的电脑打开 " +
  LOGIN_PAGE +
  " 并登录，然后在浏览器按 F12 → Console，运行 MCloudVM.$store.state.auth.token，复制输出的令牌；" +
  "把结果拼成 mobile:手机号:令牌，或者整条 Basic 令牌，粘到这里的输入框。"

const BROWSER_MISSING_TEXT = `本机没有可用的 Chromium 内核浏览器，登录窗口开不了。${LOGIN_HELP}`
const BROWSER_DISABLED_TEXT = `浏览器登录被环境变量 MCLOUD_DISABLE_CDP 关掉了。${LOGIN_HELP}`

const PASTE_TOKEN_TEXT = `粘贴云盘登录令牌：整条 Basic 令牌，或者 mobile:手机号:令牌。取法：${LOGIN_HELP}`

function pasteBackFlow(instructionsText, client) {
  return {
    url: LOGIN_PAGE,
    opened: true,
    method: "code",
    instructions: instructionsText,
    async callback(code) {
      return loginWithToken(code, client)
    },
  }
}

async function collectAttachment({ authorization, messages, signal, fetchImpl = fetch }) {
  const messageList = Array.isArray(messages) ? messages : []
  const lastUser = [...messageList]
    .reverse()
    .find((messageEntry) => messageEntry?.role === "user" && !messageEntry.synthetic) ||
    [...messageList].reverse().find((messageEntry) => messageEntry?.role === "user")
  if (!messageList.length) return null

  const fileList = []
  const attachmentTypes = new Set()
  const seenImageSources = new Set()

  const addFileEntry = (fileId, fileName) => {
    if (!fileId) return
    if (fileList.some((existingFile) => existingFile.fileId === fileId)) return
    fileList.push({ fileId, name: fileName })
  }

  const uploadLoadedSource = async (loadedSource, originalName, attachmentKind) => {
    const isPng = String(loadedSource.mime || "").toLowerCase() === "image/png"
    const uploadedFile = loadedSource.base64
      ? await uploadBase64({
          authorization,
          base64Text: loadedSource.base64,
          originalName,
          mime: loadedSource.mime,
          signal,
          fetchImpl,
          ...(isPng ? { transform: preparePng } : {}),
        })
      : await uploadToCloud({
          authorization,
          buffer: isPng ? preparePng(loadedSource.buffer) : loadedSource.buffer,
          originalName,
          mime: loadedSource.mime,
          signal,
          fetchImpl,
        })
    addFileEntry(uploadedFile.fileId, uploadedFile.name)
    attachmentTypes.add(attachmentKind)
  }

  for (const messageEntry of messageList) {
    if (!Array.isArray(messageEntry?.content)) continue
    const isLastUser = messageEntry === lastUser
    for (const contentPart of messageEntry.content) {
      if (contentPart?.type === "image_url" || contentPart?.type === "image") {
        const imageSource = imageUrlOf(contentPart)
        if (!imageSource || seenImageSources.has(imageSource)) continue
        seenImageSources.add(imageSource)
        const loadedSource = await readAttachmentSource(imageSource, { fetchImpl, signal })
        if (!loadedSource) continue
        await uploadLoadedSource(loadedSource, `图片.${mimeExtension(loadedSource.mime)}`, ATTACH.image)
        continue
      }
      if (!isLastUser) continue
      if (contentPart?.type === "file" || contentPart?.type === "input_file") {
        const documentName = contentPart.filename || contentPart.file?.filename || contentPart.name || "file"
        const loadedSource = await readAttachmentSource(fileSourceOf(contentPart), {
          originalName: documentName,
          fetchImpl,
          signal,
        })
        if (!loadedSource) continue
        await uploadLoadedSource(loadedSource, documentName, ATTACH.document)
      }
    }
  }

  if (!fileList.length) return null
  return { attachmentTypeList: [...attachmentTypes], fileList }
}

function mimeExtension(mime) {
  const extensionByMime = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/bmp": "bmp",
    "application/pdf": "pdf",
  }
  return extensionByMime[String(mime || "").toLowerCase()] || "bin"
}

function readRawCredential(auth) {
  if (!auth) return ""
  if (typeof auth === "string") return auth
  for (const field of ["key", "access", "refresh"]) if (typeof auth[field] === "string" && auth[field]) return auth[field]
  return ""
}

function credentialOf(auth) {
  const rawToken = readRawCredential(auth)
  if (!rawToken) {
    return {
      ok: false,
      response: signInRequired("还没有登录：给「移动云盘灵犀」添加账号，用浏览器登录一次"),
    }
  }
  const normalizedCredential = normalizeCredential(rawToken)
  if (!normalizedCredential.ok) return { ok: false, response: signInRequired(normalizedCredential.message) }
  if (isExpired(normalizedCredential.credential)) {
    return {
      ok: false,
      response: jsonError(
        401,
        `令牌已在 ${normalizedCredential.credential.expiresAt} 过期：重新登录云盘、粘一条新的 Basic 令牌即可（不用重启）`,
        CODES.sessionExpired,
        "authentication_error",
      ),
    }
  }
  return { ok: true, credential: normalizedCredential.credential }
}

function cooldownBlockedResponse(authorization) {
  const remainingMs = accountCooldownRemaining(authorization)
  if (remainingMs <= 0) return null
  const retryAfterSeconds = Math.max(1, Math.ceil(remainingMs / 1000))
  return jsonError(
    429,
    `该账号处于上游限流冷却中，请约 ${retryAfterSeconds} 秒后再试（本次未发往上游）`,
    CODES.accountCooldown,
    "rate_limited",
    { "retry-after": String(retryAfterSeconds) },
  )
}

function findImageModelEntry(modelId, catalog) {
  const rawModelId = String(modelId ?? "").trim().replace(/^mcloud\//, "")
  if (!rawModelId) return null
  return Object.values(catalog || {}).find((modelRecord) => modelRequestMatches(modelRecord, rawModelId)) || null
}

async function verifyCredential(authorization) {
  const userId = await fetchUserId({ authorization })
  return { ok: true, userId }
}

function successFrom(loginResult) {
  return {
    type: "success",
    access: loginResult.authorization,
    refresh: "",
    accountId: maskPhone(loginResult.account) || loginResult.account || "云盘账号",
    ...(loginResult.userId ? { uid: loginResult.userId } : {}),
    ...(loginResult.expiresAt ? { expires: loginResult.expiresAt } : {}),
  }
}

async function persistAccount(client, successResult) {
  if (!client?.auth?.set) return { ok: true }
  try {
    await client.auth.set({
      path: { id: PROVIDER },
      body: {
        type: "oauth",
        access: successResult.access,
        refresh: "",
        expires: successResult.expires || 0,
        accountId: successResult.accountId,
        ...(successResult.uid ? { uid: successResult.uid } : {}),
      },
    })
    return { ok: true }
  } catch (persistError) {
    return {
      ok: false,
      warning: `令牌校验通过，但没写入 magpie 账号库：${redactText(String(persistError?.message || persistError)).slice(0, 160)}。请重试登录；若反复失败，检查 magpie 账号存储是否可写`,
    }
  }
}

async function loginWithToken(rawTokenText, client) {
  const normalizedCredential = normalizeCredential(rawTokenText)
  if (!normalizedCredential.ok) return { type: "failed", error: normalizedCredential.message }
  const credential = normalizedCredential.credential
  const verification = await verifyCredential(credential.authorization).catch((verifyError) => ({
    ok: false,
    reason: String(verifyError?.message || verifyError),
  }))
  if (!verification.ok) {
    return { type: "failed", error: `令牌没通过校验：${redactText(String(verification.reason || "未知原因")).slice(0, 300)}` }
  }
  const success = successFrom({
    authorization: credential.authorization,
    account: credential.account,
    userId: verification.userId,
    expiresAt: credential.expiresAt,
  })
  const persisted = await persistAccount(client, success)
  if (!persisted.ok) return { type: "failed", error: persisted.warning }
  return success
}

async function modelSettings({ authorization, modelType, signal }) {
  if (!modelType) return { thinking: true, context: 0 }
  const catalog = await accountModels({ authorization, signal }).catch(() => [])
  const matchingModel = catalog.find((modelEntry) => modelEntry.code === modelType)
  return {
    thinking: matchingModel ? matchingModel.thinking !== false : true,
    context: Number(matchingModel?.context) || 0,
  }
}

function dialogueBudgetFor(contextLimit) {
  if (!Number.isFinite(contextLimit) || contextLimit <= 0) return DEFAULT_BUDGET
  return Math.max(5000, Math.min(60000, Math.floor(contextLimit * 0.7)))
}

function usageOf(turnResult) {
  const promptTokens = estimateTokens(turnResult.dialogueText) + estimateTokens(turnResult.promptText)
  const completionTokens = estimateTokens(turnResult.text) + estimateTokens(turnResult.reasoning)
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
  }
}

function turnFailure(turnResult) {
  if (!turnResult.error) return null
  const intentionError = turnResult.error.startsWith("上游返回文生图指令")
  return {
    message: turnResult.error,
    code: intentionError ? CODES.upstreamIntention : turnResult.code || CODES.upstreamError,
    status: intentionError ? 400 : 502,
  }
}

function attachmentFailure(attachmentError) {
  const failureText = String(attachmentError?.message || attachmentError)
  const downloadFailed = failureText.includes("附件下载失败")
  const failureStatus = Number(attachmentError?.status) || (downloadFailed ? 400 : 502)
  return jsonError(
    failureStatus,
    `附件上传失败：${failureText}`,
    failureStatus === 400 ? CODES.invalidRequest : CODES.upstreamError,
  )
}

function imageMarkdownOf(images) {
  return images.map((imageEntry) => `![图片](${imageEntry.url})`).join("\n")
}

export const LingxiPlugin = async (input = {}, options = {}) => {
  return {
    async config(providerConfig) {
      providerConfig.provider ??= {}
      const providerWebsite = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).magpie
        .providers.mcloud.website
      providerConfig.provider[PROVIDER] ??= {
        name: PROVIDER_NAME,
        npm: PROVIDER_SDK,
        api: AI_BASE,
        models: fallbackModels(),
      }
      providerConfig.provider[PROVIDER].website ??= providerWebsite
    },

    auth: {
      provider: PROVIDER,
      icon: ICON,
      maxConcurrency: 20,

      methods: [
        {
          type: "oauth",
          label: "浏览器登录",
          async authorize() {
            if (process.env.MCLOUD_DISABLE_CDP === "1") return pasteBackFlow(BROWSER_DISABLED_TEXT, input?.client)
            if (!findBrowser(process.env)) return pasteBackFlow(BROWSER_MISSING_TEXT, input?.client)
            let loginSession
            try {
              loginSession = await startLoginWindow()
            } catch (launchError) {
              const launchMessage = String(launchError?.message || launchError)
              return pasteBackFlow(`登录窗口没打开。${launchMessage}${LOGIN_HELP}`, input?.client)
            }

            return {
              url: LOGIN_PAGE,
              opened: true,
              method: "auto",
              instructions:
                "已经打开一个专门的登录窗口：在里面用**扫码**（最快）或短信登录云盘，" +
                "登录成功后回到这里点「继续」。这个窗口是临时的，取完令牌会自动关掉。",
              async callback() {
                try {
                  const captured = await loginSession.waitForLogin({ verify: verifyCredential })
                  if (!captured.ok) {
                    return { type: "failed", error: `${captured.reason}。请重新点登录，在窗口里再扫码一次。` }
                  }
                  const success = successFrom({
                    authorization: captured.authorization,
                    account: captured.account,
                    userId: captured.userId,
                    expiresAt: normalizeCredential(captured.authorization).credential?.expiresAt || null,
                  })
                  const persisted = await persistAccount(input?.client, success)
                  if (!persisted.ok) return { type: "failed", error: persisted.warning }
                  return success
                } finally {
                  loginSession.stop()
                }
              },
            }
          },
        },
        {
          type: "oauth",
          label: "粘贴令牌",
          async authorize() {
            return {
              url: LOGIN_PAGE,
              opened: false,
              method: "code",
              instructions: PASTE_TOKEN_TEXT,
              async callback(code) {
                return loginWithToken(code, input?.client)
              },
            }
          },
        },
      ],

      async loader(getAuth) {
        return {
          baseURL: `${AI_BASE}/v1`,
          apiKey: "",
          async fetch(reqInput, init) {
            const url =
              typeof reqInput === "string"
                ? reqInput
                : reqInput instanceof URL
                  ? reqInput.toString()
                  : (reqInput?.url ?? "")
            const pathname = (() => {
              try {
                return new URL(url, AI_BASE).pathname
              } catch {
                return ""
              }
            })()

            const credentialState = credentialOf(await getAuth())
            if (!credentialState.ok) return credentialState.response
            const credential = credentialState.credential

            if (/\/models$/.test(pathname)) {
              try {
                const models = await accountModels({ authorization: credential.authorization })
                const catalog = fromAccountConfig({ models })
                return Response.json({
                  object: "list",
                  data: Object.values(catalog).map((modelRecord) => ({
                    id: modelRecord.id,
                    object: "model",
                    owned_by: PROVIDER_NAME,
                    ...(modelRecord.api?.id && modelRecord.api.id !== modelRecord.id ? { api_id: modelRecord.api.id } : {}),
                  })),
                })
              } catch (errorObject) {
                return errorResponse(errorObject, { authorization: credential.authorization })
              }
            }

            if (/\/images\/generations$/.test(pathname)) {
              if (init?.method && String(init.method).toUpperCase() !== "POST") {
                return jsonError(405, "图片生成只支持 POST", CODES.invalidRequest)
              }
              let imageBodyText = init?.body
              if (imageBodyText == null && reqInput instanceof Request) imageBodyText = await reqInput.text()
              if (imageBodyText instanceof Uint8Array) imageBodyText = new TextDecoder().decode(imageBodyText)
              let imageBody = {}
              try {
                imageBody = typeof imageBodyText === "string" && imageBodyText.trim() ? JSON.parse(imageBodyText) : {}
              } catch {
                return jsonError(400, "请求体不是合法 JSON", CODES.invalidRequest)
              }
              const prompt = String(imageBody.prompt || "").trim()
              if (!prompt) return jsonError(400, "images/generations 需要非空的 prompt", CODES.invalidRequest)
              const imageParameters = validateImageParameters(imageBody)
              if (!imageParameters.ok) return jsonError(400, imageParameters.message, CODES.invalidRequest)
              const imageIgnoredParams = imageParameters.ignoredParams
              const imageIgnoredHeaders = imageIgnoredParams.length
                ? { "x-magpie-ignored-params": imageIgnoredParams.join(",") }
                : {}
              const blockedByCooldown = cooldownBlockedResponse(credential.authorization)
              if (blockedByCooldown) return blockedByCooldown
              const requestedImageCount = Math.max(1, Math.min(4, Number(imageBody.n) || 1))
              const requestedImageModel = String(imageBody.model || "").trim()
              let resolvedImageModelId = ""
              if (requestedImageModel) {
                let liveCatalog = {}
                let disabledImageModels = []
                try {
                  const accountModelList = await accountModels({ authorization: credential.authorization })
                  if (Array.isArray(accountModelList?.disabledImageModels)) {
                    disabledImageModels = accountModelList.disabledImageModels
                  }
                  liveCatalog = fromAccountConfig({ models: accountModelList })
                } catch (accountFailure) {
                  if (Array.isArray(accountFailure?.disabledImageModels)) {
                    disabledImageModels = accountFailure.disabledImageModels
                  }
                }
                const requestedImageDisabled = disabledImageModels.some((disabledImageModel) =>
                  modelRequestMatches({ code: disabledImageModel, kind: "image" }, requestedImageModel),
                )
                if (requestedImageDisabled) {
                  return jsonError(400, `图片模型 ${requestedImageModel} 在当前账号已禁用或不可用`, CODES.invalidRequest)
                }
                const mergedCatalog = { ...fallbackModels(), ...liveCatalog }
                const requestedEntry = findImageModelEntry(requestedImageModel, mergedCatalog)
                if (!requestedEntry) {
                  if (isUnverifiedImageModel(requestedImageModel)) {
                    return jsonError(
                      501,
                      `暂不支持指定图片模型 ${requestedImageModel}：当前只实测可路由账号默认生图模型（${VERIFIED_IMAGE_MODEL_IDS.join("、")}）；未验证可路由的图片模型不会转发，以免模型归属失真`,
                      CODES.notImplemented,
                      "not_implemented",
                    )
                  }
                  return jsonError(400, `未知图片模型：${requestedImageModel}`, CODES.invalidRequest)
                }
                if (requestedEntry.capabilities?.output?.text) {
                  return jsonError(400, `${requestedImageModel} 是聊天模型，不能用于图片生成`, CODES.invalidRequest)
                }
                const upstreamImageCode = requestedEntry.api?.id || requestedEntry.apiId || requestedEntry.id
                if (!isVerifiedImageModel(upstreamImageCode)) {
                  return jsonError(
                    501,
                    `暂不支持指定图片模型 ${requestedImageModel}：当前只实测可路由账号默认生图模型（${VERIFIED_IMAGE_MODEL_IDS.join("、")}）；未验证可路由的图片模型不会转发，以免模型归属失真`,
                    CODES.notImplemented,
                    "not_implemented",
                  )
                }
                resolvedImageModelId = requestedEntry.id
              }
              try {
                const userId = await ensureUserId({ authorization: credential.authorization })
                await waitForAccountRequestSlot(credential.authorization, { signal: init?.signal })
                const generated = await generateImages({
                  authorization: credential.authorization,
                  userId,
                  prompt,
                  sessionId: String(imageBody.session_id || ""),
                  signal: init?.signal,
                  watermarkCrop: resolveWatermarkCrop(options?.watermarkCrop),
                  watermarkCropRatio: options?.watermarkCropRatio,
                })
                const imageData = []
                for (const imageItem of generated.data.slice(0, requestedImageCount)) {
                  if (imageParameters.responseFormat === "url") {
                    imageData.push({ url: imageItem.url, revised_prompt: prompt })
                    continue
                  }
                  let b64Json = ""
                  try {
                    if (imageItem.buffer?.length) b64Json = imageItem.buffer.toString("base64")
                    else {
                      const downloaded = await readAttachmentSource(imageItem.url, { signal: init?.signal })
                      if (downloaded?.buffer?.length) b64Json = downloaded.buffer.toString("base64")
                    }
                  } catch {}
                  imageData.push(
                    b64Json
                      ? { b64_json: b64Json, revised_prompt: prompt }
                      : { url: imageItem.url, revised_prompt: prompt },
                  )
                }
                const responseModel = requestedImageModel
                  ? resolvedImageModelId || publicModelIdOf(requestedImageModel)
                  : knownPublicModelIdOf(generated.model)
                return Response.json(
                  {
                    created: generated.created,
                    ...(responseModel ? { model: responseModel } : {}),
                    data: imageData,
                  },
                  { headers: imageIgnoredHeaders },
                )
              } catch (errorObject) {
                return errorResponse(errorObject, { authorization: credential.authorization })
              }
            }

            if (!/\/chat\/completions$/.test(pathname)) return notImplemented(pathname || url)

            let bodyText = init?.body
            if (bodyText == null && reqInput instanceof Request) bodyText = await reqInput.text()
            if (bodyText instanceof Uint8Array) bodyText = new TextDecoder().decode(bodyText)
            if (typeof bodyText !== "string" || !bodyText.trim()) {
              return jsonError(400, "请求体为空或不是 JSON 字符串", CODES.invalidRequest)
            }
            let parsedBody
            try {
              parsedBody = JSON.parse(bodyText)
            } catch {
              return jsonError(400, "请求体不是合法 JSON", CODES.invalidRequest)
            }

            const wantsStream = parsedBody.stream !== false
            const modelId = String(parsedBody.model ?? "").trim().replace(/^mcloud\//, "")
            if (!Array.isArray(parsedBody.messages) || parsedBody.messages.length === 0) {
              return jsonError(400, "messages 不能为空", CODES.invalidRequest)
            }
            const parameterCheck = validateChatParameters(parsedBody)
            if (!parameterCheck.ok) return jsonError(400, parameterCheck.message, CODES.invalidRequest)
            const ignoredChatParams = parameterCheck.ignoredParams
            const ignoredChatHeaders = ignoredChatParams.length
              ? { "x-magpie-ignored-params": ignoredChatParams.join(",") }
              : {}
            const { tools, required: toolsRequired } = selectToolsForChoice(parsedBody.tools, parsedBody.tool_choice)
            const blockedByCooldown = cooldownBlockedResponse(credential.authorization)
            if (blockedByCooldown) return blockedByCooldown

            const abortController = new AbortController()
            const outerSignal = init?.signal ?? (reqInput instanceof Request ? reqInput.signal : undefined)
            if (outerSignal) {
              if (outerSignal.aborted) abortController.abort()
              else outerSignal.addEventListener("abort", () => abortController.abort(), { once: true })
            }

            let userId
            let resolvedModelType = ""
            let requestedModelName = ""
            let servedModelId = ""
            let accountCatalog = null
            try {
              userId = await ensureUserId({ authorization: credential.authorization, signal: abortController.signal })
              accountCatalog = await accountModels({
                authorization: credential.authorization,
                signal: abortController.signal,
              }).catch(() => null)
              if (modelId) {
                resolvedModelType = await resolveModelType({
                  authorization: credential.authorization,
                  modelId,
                  signal: abortController.signal,
                })
                if (resolvedModelType) {
                  const matchingModel = accountCatalog?.find(
                    (modelItem) => modelItem.kind === "chat" && modelItem.code === resolvedModelType,
                  )
                  requestedModelName = publicModelNameOf(resolvedModelType, matchingModel?.name || "")
                }
                servedModelId = resolvedModelType ? publicModelIdOf(resolvedModelType) : publicModelIdOf(modelId)
              } else if (accountCatalog) {
                const currentModel =
                  accountCatalog.find((modelItem) => modelItem.kind === "chat" && modelItem.current) ||
                  accountCatalog.find((modelItem) => modelItem.kind === "chat")
                servedModelId = currentModel ? publicModelIdOf(currentModel.code) : ""
              }
            } catch (errorObject) {
              return errorResponse(errorObject, { authorization: credential.authorization })
            }

            if (modelId && !resolvedModelType) {
              if (accountCatalog) {
                const mediaModel = accountCatalog.find((modelItem) => modelRequestMatches(modelItem, modelId))
                if (mediaModel && mediaModel.kind !== "chat") {
                  return jsonError(
                    400,
                    `${modelId} 是图片生成模型，不走 /chat/completions；请使用 /v1/images/generations`,
                    CODES.invalidRequest,
                  )
                }
                if (!mediaModel) {
                  return jsonError(404, `未知模型：${modelId}`, CODES.modelNotFound)
                }
              }
            }

            let attachment = null
            try {
              attachment = await collectAttachment({
                authorization: credential.authorization,
                messages: parsedBody.messages || [],
                signal: abortController.signal,
              })
            } catch (attachmentError) {
              return attachmentFailure(attachmentError)
            }

            const executeTurn = async (hooks) => {
              const settings = await modelSettings({
                authorization: credential.authorization,
                modelType: resolvedModelType,
                signal: abortController.signal,
              })
              await waitForAccountRequestSlot(credential.authorization, { signal: abortController.signal })
              return runTurn({
                authorization: credential.authorization,
                userId,
                messages: parsedBody.messages || [],
                tools,
                toolsRequired,
                stripToolMarkers: parsedBody.tool_choice === "none",
                attachment,
                system: (parsedBody.messages || [])
                  .filter((messageEntry) => messageEntry?.role === "system")
                  .map((messageEntry) => String(messageEntry.content ?? ""))
                  .join("\n\n"),
                thinking: settings.thinking,
                budget: dialogueBudgetFor(settings.context),
                historyBudget: DEFAULT_HISTORY_BUDGET,
                webSearch: true,
                signal: abortController.signal,
                ...hooks,
              })
            }

            const callTurn = (hooks) =>
              runWithAccountModel({
                authorization: credential.authorization,
                modelType: resolvedModelType,
                signal: abortController.signal,
                task: () => executeTurn(hooks),
              })

            const imagesForTurn = async (turnResult) => {
              if (turnResult.command !== IMAGE_COMMAND && turnResult.resultType !== 4) return null
              let imageList = turnResult.images || []
              if (!imageList.length) {
                const imagePrompt = String(turnResult.text || "").trim()
                if (!imagePrompt) {
                  return jsonError(
                    400,
                    `上游返回文生图指令（${turnResult.commandLabel || IMAGE_COMMAND}），但没有给出可用的提示词`,
                    CODES.upstreamIntention,
                  )
                }
                try {
                  await waitForAccountRequestSlot(credential.authorization, { signal: abortController.signal })
                  const generated = await generateImages({
                    authorization: credential.authorization,
                    userId,
                    prompt: imagePrompt,
                    sessionId: turnResult.sessionId || "",
                    signal: abortController.signal,
                    watermarkCrop: resolveWatermarkCrop(options?.watermarkCrop),
                    watermarkCropRatio: options?.watermarkCropRatio,
                  })
                  imageList = generated.data
                } catch (errorObject) {
                  if (errorObject?.name === "AbortError") {
                    return errorResponse(errorObject, { authorization: credential.authorization })
                  }
                  return jsonError(
                    502,
                    `图片生成失败：${String(errorObject?.message || errorObject)}；上游给出的提示词：${imagePrompt.slice(0, 300)}`,
                    CODES.upstreamError,
                  )
                }
              }
              return { content: imageMarkdownOf(imageList) }
            }

            if (!wantsStream) {
              try {
                const turnResult = await callTurn({})
                const failure = turnFailure(turnResult)
                if (failure) return jsonError(failure.status, failure.message, failure.code)
                const imageAnswer = await imagesForTurn(turnResult)
                if (imageAnswer instanceof Response) return imageAnswer
                const answerText = imageAnswer ? imageAnswer.content : turnResult.text
                return Response.json(
                  {
                    id: `chatcmpl-${crypto.randomUUID()}`,
                    object: "chat.completion",
                    created: Math.floor(Date.now() / 1000),
                    model: echoedModelOf({
                      requestedModel: modelId,
                      modelCode: resolvedModelType,
                      displayName: requestedModelName,
                      currentModel: servedModelId,
                      upstreamModel: turnResult.model,
                    }),
                    choices: [
                      {
                        index: 0,
                        message: {
                          role: "assistant",
                          content: answerText || (turnResult.toolCalls.length ? null : ""),
                          ...(turnResult.reasoning
                            ? { reasoning_content: turnResult.reasoning, reasoning: turnResult.reasoning }
                            : {}),
                          ...(turnResult.toolCalls.length
                            ? {
                                tool_calls: turnResult.toolCalls.map((toolCall) => ({
                                  id: toolCall.id,
                                  type: "function",
                                  function: { name: toolCall.name, arguments: toolCall.arguments },
                                })),
                              }
                            : {}),
                        },
                        finish_reason: turnResult.toolCalls.length ? "tool_calls" : "stop",
                      },
                    ],
                    usage: usageOf(turnResult),
                  },
                  { headers: ignoredChatHeaders },
                )
              } catch (errorObject) {
                return errorResponse(errorObject, { authorization: credential.authorization })
              }
            }

            const messageId = `chatcmpl-${crypto.randomUUID()}`
            const created = Math.floor(Date.now() / 1000)
            const textEncoder = new TextEncoder()
            let closed = false
            let streamUpstreamModel = ""
            let streamModelValue = ""
            let streamModelLocked = false
            const streamModelOf = (fallbackUpstreamModel = "") => {
              if (streamModelLocked) return streamModelValue
              const resolvedModelValue = echoedModelOf({
                requestedModel: modelId,
                modelCode: resolvedModelType,
                displayName: requestedModelName,
                currentModel: servedModelId,
                upstreamModel: fallbackUpstreamModel || streamUpstreamModel,
              })
              if (!resolvedModelValue) return ""
              streamModelValue = resolvedModelValue
              streamModelLocked = true
              return streamModelValue
            }
            const stream = new ReadableStream({
              async start(streamController) {
                const writeText = (textChunk) => {
                  if (closed) return
                  try {
                    streamController.enqueue(textEncoder.encode(textChunk))
                  } catch {
                    closed = true
                  }
                }
                const send = (frameObject) => writeText(`data: ${JSON.stringify(frameObject)}\n\n`)
                let roleSent = false
                const sendRoleChunk = () => {
                  if (roleSent) return
                  roleSent = true
                  send({
                    id: messageId,
                    object: "chat.completion.chunk",
                    created,
                    model: streamModelOf(),
                    choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }],
                  })
                }
                const sendChunk = (deltaObject, finishReason = null) => {
                  sendRoleChunk()
                  send({
                    id: messageId,
                    object: "chat.completion.chunk",
                    created,
                    model: streamModelOf(),
                    choices: [{ index: 0, delta: deltaObject, finish_reason: finishReason }],
                  })
                }

                try {
                  if (servedModelId) sendRoleChunk()
                  const turnResult = await callTurn({
                    onModel: (upstreamModel) => {
                      streamUpstreamModel = upstreamModel
                    },
                    onDelta: (textDelta) => sendChunk({ content: textDelta }),
                    onReasoning: (reasoningDelta) =>
                      sendChunk({ reasoning_content: reasoningDelta, reasoning: reasoningDelta }),
                  })
                  const failure = turnFailure(turnResult)
                  if (failure) {
                    const errorPayload = await errorResponse(failure).json().catch(() => ({
                      error: { message: failure.message },
                    }))
                    send(errorPayload)
                  } else {
                    const imageAnswer = await imagesForTurn(turnResult)
                    if (imageAnswer instanceof Response) {
                      const errorPayload = await imageAnswer.json().catch(() => ({
                        error: { message: "图片生成失败" },
                      }))
                      send(errorPayload)
                    } else {
                      if (imageAnswer) sendChunk({ content: imageAnswer.content })
                      else if (!turnResult.emitted && turnResult.text && turnResult.toolCalls.length === 0) {
                        sendChunk({ content: turnResult.text })
                      }
                      turnResult.toolCalls.forEach((toolCall, toolIndex) =>
                        sendChunk({
                          tool_calls: [
                            {
                              index: toolIndex,
                              id: toolCall.id,
                              type: "function",
                              function: { name: toolCall.name, arguments: toolCall.arguments },
                            },
                          ],
                        }),
                      )
                      sendChunk({}, turnResult.toolCalls.length ? "tool_calls" : "stop")
                    }
                  }
                  send({
                    id: messageId,
                    object: "chat.completion.chunk",
                    created,
                    model: streamModelOf(turnResult.model),
                    choices: [],
                    usage: usageOf(turnResult),
                  })
                  writeText("data: [DONE]\n\n")
                } catch (errorObject) {
                  const mappedResponse = errorResponse(errorObject, { authorization: credential.authorization })
                  const errorPayload = await mappedResponse.json().catch(() => ({
                    error: { message: String(errorObject?.message || errorObject) },
                  }))
                  send(errorPayload)
                  writeText("data: [DONE]\n\n")
                } finally {
                  closed = true
                  try {
                    streamController.close()
                  } catch {}
                }
              },
              cancel() {
                closed = true
                abortController.abort()
              },
            })
            return new Response(stream, {
              status: 200,
              headers: {
                "content-type": "text/event-stream; charset=utf-8",
                "cache-control": "no-cache",
                connection: "keep-alive",
                ...ignoredChatHeaders,
              },
            })
          },
        }
      },

      async usage(getAuth) {
        const credentialState = credentialOf(await getAuth())
        if (!credentialState.ok) {
          const failureText = await credentialState.response.text().catch(() => "")
          let failureMessage = ""
          try {
            failureMessage = JSON.parse(failureText)?.error?.message || ""
          } catch {}
          return withExportAction(
            { error: failureMessage || "灵犀令牌不可用，请重新登录", signIn: "expired" },
            { includeCredentials: resolveIncludeCredentials({ options }) },
          )
        }
        const activeCredential = credentialState.credential
        const expired = isExpired(activeCredential)

        let tokenWindows = []
        let planName = ""
        try {
          const userId = await ensureUserId({ authorization: activeCredential.authorization })
          const [tokenBenefit, memberPlan] = await Promise.all([
            readTokenBenefit({ authorization: activeCredential.authorization, userId }).catch(() => null),
            readMemberPlan({ authorization: activeCredential.authorization, userId }).catch(() => null),
          ])
          if (tokenBenefit) tokenWindows = [tokenWindowFromBenefit(tokenBenefit)]
          if (memberPlan) planName = memberPlan
        } catch {}

        return withExportAction(
          {
            ...(planName ? { plan: planName } : {}),
            user: accountLabel(activeCredential) || undefined,
            signIn: expired ? "expired" : "kept",
            windows: tokenWindows,
          },
          { includeCredentials: resolveIncludeCredentials({ options }) },
        )
      },

      async action(_getAuth, _provider, { id: actionId } = {}) {
        if (actionId !== EXPORT_ACTION_ID) return { message: `未知动作：${String(actionId ?? "")}` }
        try {
          const includeCredentials = resolveIncludeCredentials({ options })
          return exportAccountsMessage({
            providers: [PROVIDER],
            home: options.homeDirectory,
            options,
            includeCredentials,
          })
        } catch (error) {
          return { message: `导出失败：${String(error?.message ?? error).slice(0, 280)}` }
        }
      },
    },

    provider: {
      id: PROVIDER,

      async models(_provider, { auth } = {}) {
        if (!readRawCredential(auth)) return fallbackModels()
        const credentialState = credentialOf(auth)
        if (!credentialState.ok) {
          throw Object.assign(new Error("灵犀令牌已过期或不可用：重新登录云盘，粘一条新的 Basic 令牌"), {
            signIn: "expired",
          })
        }
        try {
          const models = await accountModels({ authorization: credentialState.credential.authorization })
          const catalog = fromAccountConfig({ models })
          if (!Object.keys(catalog).length) throw new Error("账号目录没有可用模型")
          return catalog
        } catch (errorObject) {
          if (isCredentialFailure(errorObject)) {
            throw Object.assign(new Error(String(errorObject?.message || "灵犀令牌失效：重新登录云盘")), {
              signIn: "expired",
            })
          }
          throw errorObject
        }
      },
    },
  }
}
