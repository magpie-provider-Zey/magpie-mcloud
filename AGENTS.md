# AGENTS.md — magpie-mCloud

Provider plugin for the China Mobile Cloud Disk AI named Lingxi. Read [docs/protocol.md](./docs/protocol.md) before you change protocol code.

## Hard rules

1. Add no comments to code. Leave no block comment and no line comment in `index.mjs`, `src/`, `tests/`, or `tools/`.
2. Give every variable, function, and module a name that shows its purpose. Do not use one-letter names.
3. Write instructions and replies in ASD-STE100 style. Use short sentences. Use one instruction per sentence. Use the active voice. Use one term for one thing.
4. Base every change on evidence. Find the item in `docs/protocol.md` first. Mark unproven behaviour as unverified. Do not invent it.
5. Do not copy code from other projects. Write every line here.
6. Treat this directory as a live plugin directory. A file write starts a hot reload and stops running requests. Make a worktree first. Merge with `git merge --ff-only` after the tests pass.
7. Keep request state in parameters. Modules hold caches only. A new cache must key on the token.
8. Write only confirmed values into capability fields. Set `limit.context` from `maxInputLength` (values >= 1000000 are written as 1000000; lower values also get a K model tag; existing tags are clipped to 16 UTF-16 units without splitting surrogate pairs). Set `limit.output` from the measured lower bound (32768; source: `docs/protocol.md` section 8, baseline record of 2026-12-13 DeepSeek-V4.1-Flash single turn of 133346 characters with `finishReason:"stop"`, about 33k tokens; not an upstream field) only when `limit.context` is at least 32768. Report no quota that you cannot read.

## Layout

| File | Purpose |
|---|---|
| `index.mjs` | Assemble the plugin: `config`, `auth` (login methods, usage), `loader` (models, images, chat), `provider.models` |
| `src/protocol.mjs` | Read SSE frames. Join text deltas. Name intent commands. Collect images and cards. |
| `src/api.mjs` | Send HTTP requests: chat, `config/get`, model switch, `getUser` |
| `src/prompt.mjs` | Split messages into the earlier history and the current turn. Put the system text, the tool manual and the history into `dialogueInput.prompt`. Put the current turn into `dialogue`. |
| `src/tools.mjs` | Render the tool manual. Select tools for `tool_choice`. Split the stream without a marker leak. Parse calls. Check arguments. |
| `src/chat.mjs` | Run one turn: budget retry, tool parse, image intent, error attribution, token estimate |
| `src/account.mjs` | Hold userId, chat and image models, and current model with a token-keyed cache |
| `src/models.mjs` | Build magpie model entries and the fallback list |
| `src/usage.mjs` | Read the token quota and build the window |
| `src/credential.mjs` | Normalise a pasted token into one Basic value |
| `src/errors.mjs` | Map failures to a status, a code, and a message |
| `src/upload.mjs` | Send images and documents to the user cloud disk; download http(s) sources |
| `src/cdp-login.mjs` | Open a login window and read the state through CDP |
| `src/icon.mjs` | Hold the plugin icon |
| `docs/protocol.md` | Protocol notes with evidence |
| `docs/parity.md` | Eleven-dimension parity table |
| `docs/reverse/mcloud/` | `endpoints.json`, `reconcile.md`, `captures/` |
| `tests/helpers/` | Fake upstream |
| `tools/check.mjs` | Delivery checks |
| `tools/gen-package.mjs` | Write `package.json` with the icon |

## Commands

```bash
node --test
node tools/check.mjs
node tools/gen-package.mjs
```

## Limits

- App source of truth: China Mobile Cloud Disk Android 13.4.2 (`assets/ai-helper.zip`). APK URL and SHA256 are in `docs/reverse/mcloud/endpoints.json`.
- A real token passed these turns on 2026-12-13: stream text, non-stream text, tools in auto/required/function/none modes, a tool-result second round, data-URI and public-URL images, PDF, DOCX, image generation, chat draw, card attribution, usage card.
- Upstream frames carry text deltas, not full text. Join them. A full-text join loses characters and breaks tool markers.
- Upstream answers 406 and code `01000002` when a token is invalid. Map that pair to 401. Keep that mapping.
- `dialogueInput.dialogue` accepts at most `maxInputLength` characters for the current model. `dialogueInput.prompt` has no such check. History goes into `prompt` for this reason.
- Code `01000001` means a parameter error. Map it to 404 only when the message names a model; otherwise return 400 with the upstream text.
- A streamed reply starts with status 200. Report a later failure as an SSE error frame with a code and a status.
- The upstream can send an empty stream with no error. Retry the turn once after 600 ms.
- A request for an image answers with `outputCommand.command:"002"` and a polished prompt first. Send a second request with `dialogueInput.command:{command:"002"}` to get `resultType:4` and `fileList` images. Chat image URLs expire in 24 hours; `/v1/images/generations` must download immediately and return `b64_json`.
- Cards use `leadCopy` or an intent command. Return a normal 200 text answer: `【云盘卡片 <code>（<name>）】<copy>`. Never return 400 or `没有正文` for a card.
- The upstream has no native tool protocol. Tool calls are prompt-simulated markers. Never write `原生` in docs or replies.
- Concurrency: 1, 2, 3, 4, 5 and 6 parallel turns all passed with a real token. The default cap is 20, set by `magpie.maxConcurrency` in `package.json`.
- The plugin declares no options. Web search is always on. Thinking follows the model capability bit `enableSetThinking`. There are no reasoning levels.
- The upstream model is account state. A turn that needs a model switch waits in a per-account queue. Same-model turns do not wait.
- The account whitelist has 13 chat models plus 2 image models. Only the verified routable image model (`Seedream-5.0-flash`) is listed; `Wan2.7-Image` stays out of `provider.models` and answers 501. Video models exist in the account list. The create and query contracts are measured, but the success `file` shape and download field are not, and the balance is below the cheapest video price. Keep video models out of `provider.models` and do not implement `/v1/videos` from guesses.
- Chat models have no rate: `tokenRatio` is null, `paid` is false, and two measured turns changed neither `benefitUsed` nor `totalTokens`. Do not write a static rate table.
- Member plan comes from `queryUserBenefits` (`userSubMemberList[].memberLvName`). An empty list means no plan.
- Validate PNG chunk structure and CRC before upload. Recompute CRCs when the structure is intact. Return 400 for a broken PNG file.
- Without a Chromium browser the login method returns `method:"code"` with a login URL and paste steps. Do not fail with `没有安装浏览器`.
