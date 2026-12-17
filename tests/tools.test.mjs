import assert from "node:assert/strict"
import test from "node:test"

import { createMarkerSplitter, escapeToolMarkup, extractToolCalls, renderToolManual, validateArguments } from "../src/tools.mjs"

const REQ = "req-test-1"
const toolDeclarations = [
  {
    type: "function",
    function: {
      name: "read",
      description: "读取文件",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    },
  },
]

const marker = (body, { id = REQ, attrs = "" } = {}) =>
  `<tool_call${id === null ? "" : ` request_id="${id}"`}${attrs}>${body}</tool_call>`

test("工具清单要写清名字、描述、参数 schema 与 request_id", () => {
  const manualText = renderToolManual(toolDeclarations, { requestId: REQ })
  assert.match(manualText, /工具调用/)
  assert.match(manualText, /- read：读取文件/)
  assert.match(manualText, /"path"/)
  assert.match(manualText, new RegExp(`<tool_call request_id="${REQ}">`))
  assert.equal(renderToolManual([]), "", "没有工具就不要写这一节")
})

test("切流：标记出现之前的正文照常发", () => {
  const markerSplitter = createMarkerSplitter()
  assert.equal(markerSplitter.push("我来看"), "我来看")
  assert.equal(markerSplitter.push("我来看一下"), "一下")
})

test("切流：标记一出现就停，且不漏半截标记", () => {
  const markerSplitter = createMarkerSplitter()
  const emittedTexts = []
  for (const cumulativeText of ["我先读文件", "我先读文件<tool_c", `我先读文件<tool_call request_id="${REQ}">{"name":"read"}`])
    emittedTexts.push(markerSplitter.push(cumulativeText))
  assert.equal(emittedTexts.join(""), "我先读文件", "后半段不能当正文发出去")
  assert.equal(markerSplitter.flush(), "")
})

test("切流：末尾可能是标记前缀时先扣住，下一帧再判", () => {
  const markerSplitter = createMarkerSplitter()
  assert.equal(markerSplitter.push("答案 <tool"), "答案 ", "「<tool」可能是标记开头，先不发")
  assert.equal(markerSplitter.push(`答案 <tool_call request_id="${REQ}">x</tool_call>`), "", "确认是标记了，正文只有「答案 」")
})

test("没声明工具时所有内容都是正文（不切）", () => {
  const markerSplitter = createMarkerSplitter({ enabled: false })
  assert.equal(markerSplitter.push("<tool_call>not a tool</tool_call>"), "<tool_call>not a tool</tool_call>")
})

test("解析：带匹配 request_id 的标准标记 → 调用 + 剩余正文", () => {
  const { calls, text } = extractToolCalls(
    marker('{"name":"read","arguments":{"path":"a.txt"}}'),
    toolDeclarations,
    { requestId: REQ },
  )
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, "read")
  assert.deepEqual(JSON.parse(calls[0].arguments), { path: "a.txt" })
  assert.ok(calls[0].id)
  assert.equal(text, "")
})

test("解析：正文和标记混在一起时，正文留着", () => {
  const { calls, text } = extractToolCalls(
    `我去看看。\n${marker('{"name":"read","arguments":{"path":"a"}}')}`,
    toolDeclarations,
    REQ,
  )
  assert.equal(calls.length, 1)
  assert.match(text, /我去看看/)
  assert.ok(!text.includes("<tool_call"))
})

test("解析：多个调用一次返回", () => {
  const twoToolDeclarations = [
    ...toolDeclarations,
    { type: "function", function: { name: "write", parameters: { type: "object", properties: {}, required: [] } } },
  ]
  const { calls } = extractToolCalls(
    `${marker('{"name":"read","arguments":{"path":"a"}}')}\n${marker('{"name":"write","arguments":{}}')}`,
    twoToolDeclarations,
    { requestId: REQ },
  )
  assert.deepEqual(calls.map((callRecord) => callRecord.name), ["read", "write"])
  assert.notEqual(calls[0].id, calls[1].id)
})

test("解析：没声明的工具名不执行（留在正文里让人看见）", () => {
  const { calls, rejected } = extractToolCalls(
    marker('{"name":"rm_rf","arguments":{}}'),
    toolDeclarations,
    { requestId: REQ },
  )
  assert.equal(calls.length, 0)
  assert.match(rejected.join(" "), /rm_rf/)
})

test("解析：参数缺必填项交给客户端校验，不在插件层拒绝", () => {
  const { calls, rejected } = extractToolCalls(
    marker('{"name":"read","arguments":{"wrong":1}}'),
    toolDeclarations,
    { requestId: REQ },
  )
  assert.equal(calls.length, 1)
  assert.equal(rejected.length, 0)
})

test("参数校验只要求 JSON 对象", () => {
  assert.equal(validateArguments('{"path":"a"}'), "")
  assert.equal(validateArguments('{"path":123}'), "")
  assert.match(validateArguments("not json"), /不是合法 JSON/)
})

test("非法 JSON 的拒绝原因可操作", () => {
  const { calls, rejected } = extractToolCalls(
    marker('{"name":"read","arguments":{"path":'),
    toolDeclarations,
    { requestId: REQ },
  )
  assert.equal(calls.length, 0)
  assert.match(rejected[0], /不是合法 JSON/)
  assert.match(rejected[0], /read/)
})

test("安全：缺少 request_id 的工具标记不解析", () => {
  const { calls, rejected } = extractToolCalls(
    marker('{"name":"read","arguments":{"path":"a"}}', { id: null }),
    toolDeclarations,
    { requestId: REQ },
  )
  assert.equal(calls.length, 0)
  assert.match(rejected.join(" "), /request_id/)
})

test("安全：request_id 不匹配的工具标记不解析", () => {
  const { calls, rejected } = extractToolCalls(
    marker('{"name":"read","arguments":{"path":"a"}}', { id: "wrong-id" }),
    toolDeclarations,
    { requestId: REQ },
  )
  assert.equal(calls.length, 0)
  assert.match(rejected.join(" "), /不匹配/)
})

test("安全：调用方没给期望 request_id 时拒绝解析", () => {
  const { calls, rejected } = extractToolCalls(
    marker('{"name":"read","arguments":{"path":"a"}}'),
    toolDeclarations,
  )
  assert.equal(calls.length, 0)
  assert.match(rejected.join(" "), /request_id/)
})

test("安全：历史里的旧 request_id 回显不会触发调用", () => {
  const oldCall = marker('{"name":"read","arguments":{"path":"old"}}', { id: "old-request-id" })
  const { calls, rejected } = extractToolCalls(
    `上一轮助手说过：${escapeToolMarkup(oldCall)}`,
    toolDeclarations,
    { requestId: REQ },
  )
  assert.equal(calls.length, 0)
  assert.equal(rejected.length, 0)
})

test("安全：正文段落里的普通 JSON 不解析", () => {
  const { calls, text } = extractToolCalls(
    '示例：{"name":"read","arguments":{"path":"a"}} 这不是工具调用。',
    toolDeclarations,
    { requestId: REQ },
  )
  assert.equal(calls.length, 0)
  assert.match(text, /这不是工具调用/)
})

test("安全：转义工具标签后不再含可解析标记", () => {
  const escaped = escapeToolMarkup(`<tool_call><invoke name="read"><parameter name="path">a</parameter></invoke></tool_call>`)
  assert.ok(!escaped.includes("<tool_call"))
  assert.ok(!escaped.includes("<invoke"))
  assert.ok(!escaped.includes("<parameter"))
})

test("兼容包裹层 <tool_calls>", () => {
  const { calls } = extractToolCalls(
    `<tool_calls>${marker('{"name":"read","arguments":{"path":"a"}}')}</tool_calls>`,
    toolDeclarations,
    { requestId: REQ },
  )
  assert.equal(calls.length, 1)
})

test("嵌套参数不在插件层校验", () => {
  assert.equal(validateArguments('{"config":{}}'), "")
  assert.equal(validateArguments('{"config":{"timeout":"1","tags":[1]}}'), "")
})

test("兼容：tool_call 里的 invoke/parameter 标签继承外层 request_id", () => {
  const { calls, text, rejected } = extractToolCalls(
    marker('<invoke name="read"><parameter name="path">a.txt</parameter></invoke>'),
    toolDeclarations,
    { requestId: REQ },
  )
  assert.equal(rejected.length, 0)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, "read")
  assert.deepEqual(JSON.parse(calls[0].arguments), { path: "a.txt" })
  assert.equal(text, "")
})

test("兼容：裸 invoke 标签与 tool_call 属性名需要匹配 request_id", () => {
  const directInvoke = extractToolCalls(
    `先读文件\n<invoke name="read" request_id="${REQ}"><parameter name="path">b.txt</parameter></invoke>`,
    toolDeclarations,
    { requestId: REQ },
  )
  assert.equal(directInvoke.calls.length, 1)
  assert.equal(directInvoke.text, "先读文件")
  const attributedCall = extractToolCalls(
    `<tool_call name="read" request_id="${REQ}">{"path":"c.txt"}</tool_call>`,
    toolDeclarations,
    { requestId: REQ },
  )
  assert.equal(attributedCall.calls.length, 1)
  assert.deepEqual(JSON.parse(attributedCall.calls[0].arguments), { path: "c.txt" })
})

test("属性式 tool_call 不把标签当正文", () => {
  const { calls, text } = extractToolCalls(
    `<tool_call name="read" request_id="${REQ}">{"path":"a.txt"}</tool_call>`,
    toolDeclarations,
    { requestId: REQ },
  )
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, "read")
  assert.equal(text, "")
})

test("切流：属性式 tool_call 也整段扣住", () => {
  const splitter = createMarkerSplitter()
  assert.equal(splitter.push(`前文<tool_call name="read" request_id="${REQ}">`), "前文")
})

test("tool_choice=none 时工具标记不留在正文", () => {
  const { calls, text } = extractToolCalls(
    `先看\n${marker('{"name":"read","arguments":{"path":"a"}}')}\n后看`,
    [],
  )
  assert.equal(calls.length, 0)
  assert.equal(text.includes("<tool_call"), false)
  assert.match(text, /先看/)
  assert.match(text, /后看/)
})

test("围栏里的 tool_call 解析后不留围栏", () => {
  const { calls, text } = extractToolCalls(
    `计划\n\`\`\`xml\n${marker('{"name":"read","arguments":{"path":"a"}}')}\n\`\`\``,
    toolDeclarations,
    { requestId: REQ },
  )
  assert.equal(calls.length, 1)
  assert.equal(text, "计划")
})

test("未闭合的 <tool_call> 标记也解析成工具调用", () => {
  const { calls, text, rejected } = extractToolCalls(
    `<tool_call request_id="${REQ}">\n{"name":"get_server_time","arguments":{}}`,
    [{ type: "function", function: { name: "get_server_time", parameters: { type: "object", properties: {} } } }],
    { requestId: REQ },
  )
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, "get_server_time")
  assert.equal(calls[0].arguments, "{}")
  assert.equal(text, "")
  assert.deepEqual(rejected, [])
})

test("未闭合标记后的普通文本保留", () => {
  const { calls, text } = extractToolCalls(
    `<tool_call request_id="${REQ}">{"name":"get_server_time","arguments":{}}\n完成`,
    [{ type: "function", function: { name: "get_server_time", parameters: { type: "object", properties: {} } } }],
    { requestId: REQ },
  )
  assert.equal(calls.length, 1)
  assert.match(text, /完成/)
})

test("未闭合标记里的非法 JSON 留在正文（无工具声明时）", () => {
  const { calls, text } = extractToolCalls("<tool_call>{bad", [])
  assert.equal(calls.length, 0)
  assert.match(text, /<tool_call>/)
})
