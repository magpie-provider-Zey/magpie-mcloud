import http from "node:http"

export function frame(outContent, extra = {}) {
  const flowResult = { outContent, ...extra }
  return `data: ${JSON.stringify({ success: true, data: { flowResult, sessionId: "s-1", dialogueId: "d-1" } })}\n\n`
}

export function stopFrame() {
  return frame("", { finishReason: "stop" })
}

export function errorFrame(message, code = "10030301") {
  return `data: ${JSON.stringify({ success: false, code, message })}\n\n`
}

export function requestIdFromPrompt(requestBody) {
  const match = /request_id="([^"]+)"/.exec(String(requestBody?.dialogueInput?.prompt || ""))
  return match ? match[1] : ""
}

export function toolCallMarker(requestBody, body = '{"name":"read","arguments":{"path":"a"}}', { id } = {}) {
  const requestId = id === undefined ? requestIdFromPrompt(requestBody) : id
  return `<tool_call request_id="${requestId}">${body}</tool_call>`
}

export function readBody(requestObject) {
  return new Promise((resolve) => {
    const receivedChunks = []
    requestObject.on("data", (chunkBuffer) => receivedChunks.push(chunkBuffer))
    requestObject.on("end", () => {
      const rawRequestText = Buffer.concat(receivedChunks).toString("utf8")
      let parsedRequestJson = null
      try {
        parsedRequestJson = JSON.parse(rawRequestText)
      } catch {}
      resolve({ raw: rawRequestText, json: parsedRequestJson })
    })
  })
}

const DEFAULT_MODELS = [
  {
    modelType: "huoshan_deepseek_v4_1_flash",
    description: "DeepSeek-V4.1-Flash",
    defaultMode: 1,
    maxInputLength: 40000,
    enableSetThinking: false,
    enableNetworkSearch: true,
    tokenRatio: "0.8x",
  },
  {
    modelType: "blian_qwen38_max",
    description: "qwen3.8-Max",
    defaultMode: 0,
    maxInputLength: 800000,
    enableSetThinking: true,
    enableNetworkSearch: true,
  },
  {
    modelType: "moma_glm_5_2",
    description: "GLM-5.2",
    defaultMode: 0,
    maxInputLength: 40000,
    enableSetThinking: true,
    enableNetworkSearch: false,
  },
]

const DEFAULT_IMAGE_MODELS = [
  { modelCode: "Seedream-5.0-flash", modelName: "Seedream-5.0-flash", enabled: true },
  { modelCode: "Wan2.7-Image", modelName: "Wan2.7-Image", enabled: true },
]

const DEFAULT_CATALOG = [
  { code: "moma_kimi_k3_1_pro", name: "Kimi-K3.1-Pro", lengthLimit: 40000 },
]

export async function startFakeUpstream(opts = {}) {
  const recordedRequests = []
  let chatHandler = opts.chat || null
  let configGetDown = false
  let agentListDown = false
  let authDown = false
  let rapidUploadEnabled = false
  let uploadDown = false
  let completeDown = false
  let memberList = opts.members || []
  let modelsOverride = null
  let agentModelsOverride = null
  let configModelsOverride = null
  let imageModelsOverride = null
  const currentModels = () =>
    modelsOverride || (typeof opts.models === "function" ? opts.models() : opts.models) || DEFAULT_MODELS
  const currentAgentModels = () =>
    agentModelsOverride ||
    (typeof opts.agentModels === "function" ? opts.agentModels() : opts.agentModels) ||
    currentModels()
  const currentConfigModels = () =>
    configModelsOverride ||
    (typeof opts.configModels === "function" ? opts.configModels() : opts.configModels) ||
    currentModels()
  const currentImageModels = () =>
    imageModelsOverride || (typeof opts.imageModels === "function" ? opts.imageModels() : opts.imageModels) || DEFAULT_IMAGE_MODELS
  const modelEntriesOf = (modelList) =>
    modelList.map((modelItem) => ({
      ...modelItem,
      modelCode: modelItem.modelCode || modelItem.modelType,
    }))
  const server = http.createServer(async (requestObject, responseObject) => {
    if (requestObject.method === "OPTIONS") {
      responseObject.writeHead(204, { "access-control-allow-origin": "*" })
      return responseObject.end()
    }
    const { raw: rawRequestText, json: requestJson } = await readBody(requestObject)
    const path = new URL(requestObject.url, "http://localhost").pathname
    recordedRequests.push({ path, method: requestObject.method, headers: requestObject.headers, body: requestJson, raw: rawRequestText })

    const sendSseStream = (sseChunks) => {
      responseObject.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      for (const chunkText of sseChunks) responseObject.write(chunkText)
      responseObject.end()
    }

    if (path === "/api/outer/assistant/chat/v2/add") {
      if (chatHandler) return chatHandler(requestJson, requestObject, responseObject)
      return sendSseStream([frame("你"), frame("你好"), frame("你好！"), stopFrame()])
    }
    if (requestObject.method === "GET" && path === "/img/red.png") {
      responseObject.writeHead(200, { "content-type": opts.imageType || "image/png" })
      return responseObject.end(opts.imageBuffer || Buffer.from("fake-image-bytes"))
    }
    if (path === "/hcy/file/create") {
      if (uploadDown) {
        responseObject.writeHead(500, { "content-type": "application/json" })
        return responseObject.end(JSON.stringify({ success: false, message: "上传服务暂时不可用" }))
      }
      const host = requestObject.headers.host
      const fileCreateData = rapidUploadEnabled
        ? { fileId: "f-test-1", rapidUpload: true }
        : { fileId: "f-test-1", uploadId: "up-1", partInfos: [{ partNumber: 1, uploadUrl: `http://${host}/put/f-test-1` }] }
      responseObject.writeHead(200, { "content-type": "application/json" })
      return responseObject.end(JSON.stringify({ success: true, data: fileCreateData }))
    }
    if (path === "/hcy/file/complete") {
      if (completeDown) {
        responseObject.writeHead(500, { "content-type": "application/json" })
        return responseObject.end(JSON.stringify({ success: false, message: "complete 暂时不可用" }))
      }
      responseObject.writeHead(200, { "content-type": "application/json" })
      return responseObject.end(JSON.stringify({ success: true, data: { fileId: "f-test-1" } }))
    }
    if (requestObject.method === "PUT" && path.startsWith("/put/")) {
      responseObject.writeHead(200, { "content-type": "text/plain" })
      return responseObject.end("ok")
    }
    if (path === "/isbo2/openApi/queryUserBenefits") {
      responseObject.writeHead(200, { "content-type": "application/json" })
      return responseObject.end(
        JSON.stringify({ result: { resultCode: "0", resultDesc: "SUCCESS" }, userSubMemberList: memberList }),
      )
    }
    if (path === "/isbo2/openApi/queryAvailableBenefitV2") {
      responseObject.writeHead(200, { "content-type": "application/json" })
      return responseObject.end(
        JSON.stringify({
          success: true,
          data: { userAvailableBenefitList: [{ benefitNo: "RHR135", benefitValue: 600000, benefitUsed: 100000 }] },
        }),
      )
    }
    if (path === "/user/getUser") {
      if (authDown) {
        responseObject.writeHead(406, { "content-type": "application/json" })
        return responseObject.end(JSON.stringify({ success: false, code: "01000002", message: "鉴权失败" }))
      }
      responseObject.writeHead(200, { "content-type": "application/json" })
      return responseObject.end(JSON.stringify({ success: true, data: { userDomainId: "u-test-1" } }))
    }
    if (path === "/api/adapter/assistant/agent/list") {
      if (agentListDown) {
        responseObject.writeHead(500, { "content-type": "application/json" })
        return responseObject.end(JSON.stringify({ success: false, message: "agent list 暂时挂了" }))
      }
      responseObject.writeHead(200, { "content-type": "application/json" })
      return responseObject.end(
        JSON.stringify({
          success: true,
          data: {
            agentList: [{
              agentId: "lingxi",
              modelList: modelEntriesOf(currentAgentModels()),
            }],
          },
        }),
      )
    }
    if (path === "/api/adapter/assistant/agent/config/get") {
      if (configGetDown) {
        responseObject.writeHead(500, { "content-type": "application/json" })
        return responseObject.end(JSON.stringify({ success: false, message: "agent config/get 暂时挂了" }))
      }
      responseObject.writeHead(200, { "content-type": "application/json" })
      return responseObject.end(
        JSON.stringify({
          success: true,
          data: {
            modelList: modelEntriesOf(currentConfigModels()),
            imageModelInfoList: currentImageModels(),
            modelThinkingStatus: true,
            networkSearchStatus: false,
          },
        }),
      )
    }
    if (path === "/api/adapter/assistant/agent/config/set") {
      responseObject.writeHead(200, { "content-type": "application/json" })
      return responseObject.end(JSON.stringify({ success: true, data: {} }))
    }
    if (path === "/api/outer/assistant/config/get") {
      responseObject.writeHead(200, { "content-type": "application/json" })
      return responseObject.end(JSON.stringify({ success: true, data: { modelConfig: (opts.catalog || (() => DEFAULT_CATALOG))() } }))
    }
    responseObject.writeHead(404, { "content-type": "application/json" })
    responseObject.end(JSON.stringify({ success: false, message: `fake upstream: 未实现 ${path}` }))
  })

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address()
  return {
    url: `http://127.0.0.1:${port}`,
    requests: recordedRequests,
    chats: () => recordedRequests.filter((requestRecord) => requestRecord.path === "/api/outer/assistant/chat/v2/add"),
    setChatHandler: (chatHandlerFunction) => {
      const previousChatHandler = chatHandler
      chatHandler = chatHandlerFunction
      return previousChatHandler
    },
    setModelsDown: (downFlagValue) => {
      configGetDown = !!downFlagValue
    },
    setAgentListDown: (downFlagValue) => {
      agentListDown = !!downFlagValue
    },
    setAuthDown: (downFlagValue) => {
      authDown = !!downFlagValue
    },
    setModels: (nextModelList) => {
      modelsOverride = nextModelList || null
    },
    setAgentModels: (nextModelList) => {
      agentModelsOverride = nextModelList || null
    },
    setConfigModels: (nextModelList) => {
      configModelsOverride = nextModelList || null
    },
    setImageModels: (nextImageModelList) => {
      imageModelsOverride = nextImageModelList || null
    },
    setUploadRapid: (rapidFlagValue) => {
      rapidUploadEnabled = !!rapidFlagValue
    },
    setUploadDown: (downFlagValue) => {
      uploadDown = !!downFlagValue
    },
    setCompleteDown: (downFlagValue) => {
      completeDown = !!downFlagValue
    },
    setMembers: (nextMemberList) => {
      memberList = nextMemberList || []
    },
    uploads: () =>
      recordedRequests.filter(
        (requestRecord) => requestRecord.path.startsWith("/hcy/file/") || (requestRecord.method === "PUT" && requestRecord.path.startsWith("/put/")),
      ),
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

export function basicToken({ phone = "13800138000", secret = "abcdef0123456789", expiresAt } = {}) {
  const stamp = expiresAt ? `|${new Date(expiresAt).getTime()}` : ""
  return "Basic " + Buffer.from(`mobile:${phone}:${secret}${stamp}`, "utf8").toString("base64")
}
