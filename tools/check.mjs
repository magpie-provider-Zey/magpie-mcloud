import fileSystem from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { CODES } from "../src/errors.mjs"

const REPOSITORY_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const readRepositoryFile = (relativePath) => fileSystem.readFileSync(path.join(REPOSITORY_ROOT, relativePath), "utf8")
const repositoryPathExists = (relativePath) => fileSystem.existsSync(path.join(REPOSITORY_ROOT, relativePath))

const LINE_COMMENT_MARK = "/" + "/"
const BLOCK_COMMENT_OPEN = "/" + "*"
const BLOCK_COMMENT_CLOSE = "*" + "/"

let failureCount = 0
const checkPassed = (title) => console.log(`✓ ${title}`)
const checkFailed = (title) => {
  failureCount++
  console.log(`✗ ${title}`)
}

const sourceModuleFiles = fileSystem
  .readdirSync(path.join(REPOSITORY_ROOT, "src"))
  .filter((sourceFileName) => sourceFileName.endsWith(".mjs"))
  .map((sourceFileName) => `src/${sourceFileName}`)

{
  const packageManifest = JSON.parse(readRepositoryFile("package.json"))
  const packagedFiles = packageManifest.files || []
  const unpackagedModules = sourceModuleFiles.filter(
    (modulePath) => !packagedFiles.some((packagedEntry) => packagedEntry === "src/" || packagedEntry === modulePath),
  )
  if (unpackagedModules.length) checkFailed(`package.json.files 没覆盖：${unpackagedModules.join(", ")}`)
  else checkPassed(`打包清单覆盖 src/ 下 ${sourceModuleFiles.length} 个模块`)
  for (const requiredFile of ["index.mjs", "README.md", "LICENSE"]) {
    if (!packagedFiles.includes(requiredFile)) checkFailed(`files 少了 ${requiredFile}`)
  }
}

{
  const packageManifest = JSON.parse(readRepositoryFile("package.json"))
  const { ICON: iconDataUri } = await import(pathToFileURL(path.join(REPOSITORY_ROOT, "src", "icon.mjs")).href)
  if (packageManifest.magpie?.icon !== iconDataUri) {
    checkFailed("package.json 的 magpie.icon 与 src/icon.mjs 不一致：跑 node tools/gen-package.mjs")
  } else checkPassed("插件卡图标与 provider 图标一致")
}

{
  const errorCodeVocabulary = new Set(Object.values(CODES))
  const codeOffences = []
  for (const sourceFilePath of ["index.mjs", ...sourceModuleFiles]) {
    const sourceText = readRepositoryFile(sourceFilePath)
    for (const codeReference of sourceText.matchAll(/CODES\.(\w+)/g)) {
      if (!(codeReference[1] in CODES)) codeOffences.push(`${sourceFilePath}: CODES.${codeReference[1]}`)
    }
    for (const literalCode of sourceText.matchAll(/code:\s*["']([a-z_]+)["']/g)) {
      if (!errorCodeVocabulary.has(literalCode[1])) codeOffences.push(`${sourceFilePath}: code "${literalCode[1]}"`)
    }
  }
  if (codeOffences.length) codeOffences.forEach(checkFailed)
  else checkPassed(`错误码全部在词表内（${errorCodeVocabulary.size} 个）`)
}

{
  const scannedFilePaths = ["index.mjs", "README.md", "AGENTS.md", "docs/protocol.md", ...sourceModuleFiles]
  const credentialOffences = []
  for (const scannedFilePath of scannedFilePaths) {
    const scannedText = readRepositoryFile(scannedFilePath)
    if (/Basic\s+[A-Za-z0-9+/]{40,}/.test(scannedText)) credentialOffences.push(`${scannedFilePath}: 看起来写进了真实令牌`)
    if (/eyJ[A-Za-z0-9_-]{20,}\./.test(scannedText)) credentialOffences.push(`${scannedFilePath}: 看起来写进了 JWT`)
    if (/\b1[3-9]\d{9}\b/.test(scannedText) && !/13800|13900|1380013|placeholder/i.test(scannedText)) {
      credentialOffences.push(`${scannedFilePath}: 出现完整手机号`)
    }
  }
  if (credentialOffences.length) credentialOffences.forEach(checkFailed)
  else checkPassed("没有真实凭据 / 完整手机号")
}

{
  const brokenLinks = []
  for (const documentPath of ["README.md", "AGENTS.md", "docs/protocol.md"]) {
    for (const linkMatch of readRepositoryFile(documentPath).matchAll(/\]\(\.\/([^)#]+)\)/g)) {
      if (!repositoryPathExists(linkMatch[1])) brokenLinks.push(`${documentPath}: ./${linkMatch[1]} 不存在`)
    }
  }
  if (brokenLinks.length) brokenLinks.forEach(checkFailed)
  else checkPassed("文档里的相对链接都能打开")
}

{
  const thirdPartySuspects = []
  for (const sourceFilePath of ["index.mjs", ...sourceModuleFiles]) {
    const sourceText = readRepositoryFile(sourceFilePath)
    if (/mcloud-ai-proxy|server\.mjs|sync-upstream|VENDOR|vendored/i.test(sourceText)) thirdPartySuspects.push(sourceFilePath)
  }
  if (thirdPartySuspects.length) {
    thirdPartySuspects.forEach((sourceFilePath) => checkFailed(`${sourceFilePath}: 出现了第三方实现的痕迹（本仓库要求全部自写）`))
  } else checkPassed("没有混入第三方实现")
}

{
  const entryModuleText = readRepositoryFile("index.mjs")
  const foundForbiddenTokens = ["http.createServer", "server.listen", "writeFileSync"].filter((forbiddenToken) =>
    entryModuleText.includes(forbiddenToken),
  )
  if (foundForbiddenTokens.length) {
    foundForbiddenTokens.forEach((forbiddenToken) => checkFailed(`index.mjs 的代码里出现了 ${forbiddenToken}`))
  } else checkPassed("插件不监听端口、不写文件")
}

{
  const codeFilePaths = [
    "index.mjs",
    ...sourceModuleFiles,
    ...fileSystem
      .readdirSync(path.join(REPOSITORY_ROOT, "tools"))
      .filter((toolFileName) => toolFileName.endsWith(".mjs"))
      .map((toolFileName) => `tools/${toolFileName}`),
    ...fileSystem
      .readdirSync(path.join(REPOSITORY_ROOT, "tests"))
      .filter((testFileName) => testFileName.endsWith(".mjs"))
      .map((testFileName) => `tests/${testFileName}`),
    ...fileSystem
      .readdirSync(path.join(REPOSITORY_ROOT, "tests", "helpers"))
      .filter((helperFileName) => helperFileName.endsWith(".mjs"))
      .map((helperFileName) => `tests/helpers/${helperFileName}`),
  ]

  const commentOffences = []
  for (const codeFilePath of codeFilePaths) {
    for (const [lineIndex, sourceLine] of readRepositoryFile(codeFilePath).split("\n").entries()) {
      const lineNumber = lineIndex + 1
      if (/^\s*(\/\/|\/\*|\*)/.test(sourceLine)) {
        commentOffences.push(`${codeFilePath}:${lineNumber} 有注释行`)
        continue
      }
      const strippedLine = sourceLine
        .replace(/[a-zA-Z][a-zA-Z0-9+.-]*:[\\/]{2}/g, "")
        .replace(/\\\//g, "")
      if (strippedLine.includes(LINE_COMMENT_MARK)) commentOffences.push(`${codeFilePath}:${lineNumber} 行尾有行注释`)
      if (strippedLine.includes(BLOCK_COMMENT_OPEN) || strippedLine.includes(BLOCK_COMMENT_CLOSE)) {
        commentOffences.push(`${codeFilePath}:${lineNumber} 有块注释标记`)
      }
    }
  }
  if (commentOffences.length) commentOffences.forEach(checkFailed)
  else checkPassed("代码里没有注释")
}

{
  const shortNamePatterns = [
    /\b(?:const|let|var|function|class)\s+([A-Za-z_$][A-Za-z0-9_$]?)\b/g,
    /\bfunction\s*\(\s*([A-Za-z_$][A-Za-z0-9_$]?)\s*[,)]/g,
    /\(\s*([A-Za-z_$][A-Za-z0-9_$]?)\s*\)\s*=>/g,
    /\bcatch\s*\(\s*([A-Za-z_$][A-Za-z0-9_$]?)\s*\)/g,
  ]
  const scannedPaths = ["index.mjs", ...sourceModuleFiles]
  const shortNameOffences = []
  for (const sourceFilePath of scannedPaths) {
    for (const [lineIndex, sourceLine] of readRepositoryFile(sourceFilePath).split("\n").entries()) {
      for (const shortNamePattern of shortNamePatterns) {
        shortNamePattern.lastIndex = 0
        for (const nameMatch of sourceLine.matchAll(shortNamePattern)) {
          shortNameOffences.push(`${sourceFilePath}:${lineIndex + 1} 用了过短的名称 "${nameMatch[1]}"`)
        }
      }
    }
  }
  if (shortNameOffences.length) shortNameOffences.forEach(checkFailed)
  else checkPassed("变量与函数名都表明用途（无单字母/双字母名）")
}

{
  const { fallbackModels } = await import(pathToFileURL(path.join(REPOSITORY_ROOT, "src", "models.mjs")).href)
  const catalog = fallbackModels()
  const limitOffences = []
  for (const [modelId, modelEntry] of Object.entries(catalog)) {
    if (!modelEntry.capabilities.output.text) {
      if (modelEntry.limit !== undefined) limitOffences.push(`${modelId}: 非聊天模型不应有 limit`)
      continue
    }
    if (!(modelEntry.limit?.context > 0)) limitOffences.push(`${modelId}: limit.context 不是正数`)
    if (modelEntry.limit?.output !== undefined) {
      if (!(modelEntry.limit.output > 0)) limitOffences.push(`${modelId}: limit.output 不是正数`)
      if (modelEntry.limit.output > modelEntry.limit.context) {
        limitOffences.push(`${modelId}: limit.output 大于 limit.context`)
      }
    }
  }
  if (limitOffences.length) limitOffences.forEach(checkFailed)
  else {
    const chatModelCount = Object.values(catalog).filter((modelRecord) => modelRecord.capabilities.output.text).length
    checkPassed(`聊天模型 limit.context 为正数且 limit.output 不超过 context（${chatModelCount} 个聊天模型）`)
  }
}

{
  const documentLimits = [
    ["README.md", 80],
    ["docs/parity.md", 45],
    ["docs/protocol.md", 260],
  ]
  const lengthOffences = []
  for (const [documentPath, lineLimit] of documentLimits) {
    if (!repositoryPathExists(documentPath)) {
      lengthOffences.push(`${documentPath}: 不存在`)
      continue
    }
    const lineCount = readRepositoryFile(documentPath).split("\n").length
    if (lineCount > lineLimit) lengthOffences.push(`${documentPath}: ${lineCount} 行，上限 ${lineLimit}`)
  }
  if (lengthOffences.length) lengthOffences.forEach(checkFailed)
  else checkPassed("文档篇幅在上限内（README 80 / parity 45 / protocol 260）")
}

{
  const parityPath = "docs/parity.md"
  if (!repositoryPathExists(parityPath)) checkFailed("docs/parity.md 缺失")
  else {
    const parityRows = readRepositoryFile(parityPath)
      .split("\n")
      .filter((parityLine) => parityLine.startsWith("| ") && !parityLine.startsWith("| 维度") && !parityLine.startsWith("|---"))
    if (parityRows.length === 11) checkPassed("docs/parity.md 有 11 个维度")
    else checkFailed(`docs/parity.md 维度数不是 11：${parityRows.length}`)
  }
}

{
  const { exportAccountsToFile } = await import(
    pathToFileURL(path.join(REPOSITORY_ROOT, "src", "export-accounts.mjs")).href
  )
  const sampleEntries = [
    [
      "mcloud",
      {
        type: "oauth",
        access: "secret-access-value",
        refresh: "secret-refresh-value",
        accountId: "13800138000",
        metadata: { authorization: "Basic c2VjcmV0" },
      },
    ],
  ]
  const fakeStat = () => ({ mode: 0o600 })
  let capturedRedacted = ""
  exportAccountsToFile({
    entries: sampleEntries,
    providers: ["mcloud"],
    home: path.join(REPOSITORY_ROOT, "__fake_home__"),
    platform: "linux",
    ensureDir: () => {},
    chmod: () => {},
    statFile: fakeStat,
    writeFile: (_filePath, content) => {
      capturedRedacted = content
    },
  })
  let capturedFull = ""
  exportAccountsToFile({
    entries: sampleEntries,
    providers: ["mcloud"],
    home: path.join(REPOSITORY_ROOT, "__fake_home__"),
    platform: "linux",
    includeCredentials: true,
    ensureDir: () => {},
    chmod: () => {},
    statFile: fakeStat,
    writeFile: (_filePath, content) => {
      capturedFull = content
    },
  })
  const redactedSafe =
    capturedRedacted.includes("[REDACTED]") &&
    capturedRedacted.includes("credentialsRedacted") &&
    !capturedRedacted.includes("secret-access-value") &&
    !capturedRedacted.includes("secret-refresh-value") &&
    !capturedRedacted.includes("13800138000")
  if (!redactedSafe || !capturedFull.includes("secret-access-value")) {
    checkFailed("导出账号默认没有脱敏，或显式 includeCredentials 导不出完整凭据")
  } else checkPassed("导出账号默认脱敏，完整凭据只在显式选项下导出")
}

{
  const requiredEnvNames = [
    "MCLOUD_EXPORT_CREDENTIALS",
    "MCLOUD_FIRST_PACKET_TIMEOUT_MS",
    "MCLOUD_STREAM_IDLE_TIMEOUT_MS",
    "MCLOUD_MAX_COOLDOWN_MS",
    "MCLOUD_REQUEST_INTERVAL_MS",
    "MCLOUD_REQUEST_JITTER_PCT",
  ]
  const docText = readRepositoryFile("README.md") + "\n" + readRepositoryFile("docs/protocol.md")
  const missingEnvNames = requiredEnvNames.filter((envName) => !docText.includes(envName))
  if (missingEnvNames.length) checkFailed(`文档没写环境变量：${missingEnvNames.join(", ")}`)
  else checkPassed(`文档覆盖 ${requiredEnvNames.length} 个新增环境变量`)
}

{
  const { fallbackModels } = await import(pathToFileURL(path.join(REPOSITORY_ROOT, "src", "models.mjs")).href)
  const catalog = fallbackModels()
  const temperatureOffences = Object.values(catalog)
    .filter((modelRecord) => modelRecord.capabilities?.temperature !== false)
    .map((modelRecord) => modelRecord.id)
  if (temperatureOffences.length) {
    checkFailed(`capabilities.temperature 应为 false（上游不支持）：${temperatureOffences.join(", ")}`)
  } else checkPassed("模型能力声明与参数边界一致（temperature=false）")
}

{
  const { fallbackModels, PUBLIC_MODEL_IDENTITIES } = await import(
    pathToFileURL(path.join(REPOSITORY_ROOT, "src", "models.mjs")).href
  )
  const catalog = fallbackModels()
  const identityOffences = []
  const coveredModelIds = new Set()
  for (const [upstreamCode, identity] of Object.entries(PUBLIC_MODEL_IDENTITIES)) {
    const modelRecord = catalog[identity.id]
    coveredModelIds.add(identity.id)
    if (!modelRecord) {
      identityOffences.push(`缺少公开模型 ${identity.id}`)
      continue
    }
    if (modelRecord.name !== identity.name) identityOffences.push(`${identity.id}: 显示名不是 ${identity.name}`)
    if (modelRecord.api?.id !== upstreamCode || modelRecord.apiId !== upstreamCode) {
      identityOffences.push(`${identity.id}: api.id/apiId 不是 ${upstreamCode}`)
    }
    const idAlnum = identity.id.replace(/[^A-Za-z0-9]/g, "").toLowerCase()
    const nameAlnum = identity.name.replace(/[^A-Za-z0-9]/g, "").toLowerCase()
    if (!idAlnum || !nameAlnum.includes(idAlnum)) {
      identityOffences.push(`${identity.id}: 显示名 ${identity.name} 不含模型 id 字母数字串`)
    }
    if (upstreamCode !== identity.id && catalog[upstreamCode]) identityOffences.push(`${upstreamCode}: 旧 id 不应列在模型表`)
    if (!identity.aliases.includes(upstreamCode)) identityOffences.push(`${upstreamCode}: 别名表缺少旧 id`)
    for (const aliasValue of identity.aliases) {
      if (aliasValue !== identity.id && catalog[aliasValue]) {
        identityOffences.push(`${aliasValue}: 别名不应列在模型表`)
      }
    }
  }
  for (const modelId of Object.keys(catalog)) {
    if (!coveredModelIds.has(modelId)) identityOffences.push(`${modelId}: 缺少公开身份映射`)
  }
  const seenNames = new Map()
  for (const modelRecord of Object.values(catalog)) {
    if (seenNames.has(modelRecord.name)) identityOffences.push(`显示名重复：${modelRecord.name}`)
    seenNames.set(modelRecord.name, modelRecord.id)
  }
  if (identityOffences.length) identityOffences.forEach(checkFailed)
  else checkPassed("公开模型 id 与显示名一一对齐，全部模型都有身份映射，旧 id 只作别名")
}

{
  const { fallbackModels, contextTagOf, modelEntry } = await import(
    pathToFileURL(path.join(REPOSITORY_ROOT, "src", "models.mjs")).href
  )
  const catalog = fallbackModels()
  const tagOffences = []
  for (const [modelId, modelRecord] of Object.entries(catalog)) {
    if (!modelRecord.capabilities.output.text) continue
    const contextValue = modelRecord.limit.context
    const expectedK = `${Math.round(contextValue / 1000)}K`
    if (contextValue >= 1_000_000) {
      if (contextValue !== 1_000_000) tagOffences.push(`${modelId}: 满 1M 的 limit.context 应写 1000000`)
      if (modelRecord.tag && /^\d+K/.test(modelRecord.tag)) tagOffences.push(`${modelId}: 满 1M 不应写 K tag`)
      continue
    }
    if (!modelRecord.tag) tagOffences.push(`${modelId}: 缺少上下文 tag`)
    else if (modelRecord.tag.length > 16) tagOffences.push(`${modelId}: tag 超过 16 字`)
    else if (!modelRecord.tag.includes(expectedK)) tagOffences.push(`${modelId}: tag 不含 ${expectedK}`)
    if (/可用|免费|权限|限时/.test(modelRecord.tag || "")) tagOffences.push(`${modelId}: tag 含可用性/营销词`)
  }
  const millionEntry = modelEntry({ id: "synthetic-million", name: "Synthetic Million", context: 1_048_576 })
  if (millionEntry.limit?.context !== 1_000_000) tagOffences.push("1,048,576 应归一为 1_000_000")
  if (millionEntry.tag !== undefined) tagOffences.push("满 1M 模型不应写 K tag")
  const twoMillionEntry = modelEntry({ id: "synthetic-two-million", name: "Synthetic Two Million", context: 2_000_000 })
  if (twoMillionEntry.limit?.context !== 1_000_000) tagOffences.push("2,000,000 应归一为 1_000_000")
  const mergedEntry = modelEntry({ id: "synthetic-merged", name: "Synthetic Merged", context: 259000, tag: "视觉" })
  if (mergedEntry.tag !== "259K · 视觉") tagOffences.push(`tag 合并结果不对：${mergedEntry.tag}`)
  const longEntry = modelEntry({ id: "synthetic-long", name: "Synthetic Long", context: 40000, tag: "超长原始标签超长原始标签" })
  if (!longEntry.tag || longEntry.tag.length > 16) tagOffences.push("合并超长 tag 未截断到 16 字内")
  const longMillionTag = contextTagOf(1_000_000, "超长原始标签超长原始标签超长标签😀")
  if (!longMillionTag || longMillionTag.length > 16 || !longMillionTag.isWellFormed()) {
    tagOffences.push("满 1M 模型的已有 tag 未裁剪到 16 字或代理对不安全")
  }
  const longImageEntry = modelEntry({
    id: "synthetic-image",
    name: "Synthetic Image",
    kind: "image",
    tag: "超长原始标签超长原始标签超长标签😀",
  })
  if (!longImageEntry.tag || longImageEntry.tag.length > 16 || !longImageEntry.tag.isWellFormed()) {
    tagOffences.push("图片模型的已有 tag 未裁剪到 16 字或代理对不安全")
  }
  const surrogateMergedTag = contextTagOf(259000, "123456789012345😀")
  if (!surrogateMergedTag || surrogateMergedTag.length > 16 || !surrogateMergedTag.isWellFormed()) {
    tagOffences.push("合并 tag 截断拆开了代理对或超过 16 字")
  }
  if (contextTagOf(1_000_000, "视觉") !== "视觉") tagOffences.push("满 1M 模型不应覆盖原 tag")
  if (tagOffences.length) tagOffences.forEach(checkFailed)
  else checkPassed("上下文显示规则：满 1M 写 1_000_000 且不加 K tag，不满 1M 写 K tag 合并后不超过 16 字，已有 tag 裁剪代理对安全")
}

{
  const { fallbackModels, isVerifiedImageModel, UNVERIFIED_IMAGE_MODEL_IDS } = await import(
    pathToFileURL(path.join(REPOSITORY_ROOT, "src", "models.mjs")).href
  )
  const catalog = fallbackModels()
  const imageOffences = []
  const imageEntries = Object.values(catalog).filter((modelRecord) => modelRecord.capabilities.output.image)
  for (const imageRecord of imageEntries) {
    if (!isVerifiedImageModel(imageRecord.api?.id || imageRecord.apiId)) {
      imageOffences.push(`${imageRecord.id}: 图片模型未经实测可路由`)
    }
  }
  for (const unverifiedId of UNVERIFIED_IMAGE_MODEL_IDS) {
    if (catalog[unverifiedId]) imageOffences.push(`${unverifiedId}: 不可路由图片模型不应列出`)
    if (Object.values(catalog).some((modelRecord) => modelRecord.api?.id === unverifiedId)) {
      imageOffences.push(`${unverifiedId}: api.id 仍出现在模型表`)
    }
  }
  if (!imageEntries.length) imageOffences.push("没有可用图片模型")
  if (imageOffences.length) imageOffences.forEach(checkFailed)
  else checkPassed(`图片模型均可路由（${imageEntries.length} 个），不可路由模型不列`)
}

console.log(failureCount ? `\n${failureCount} 项未通过` : "\n全部通过")
process.exit(failureCount ? 1 : 0)
