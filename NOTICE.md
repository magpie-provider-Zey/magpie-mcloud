# NOTICE

本仓库是 `@baijiu666/magpie-mcloud` 0.1.25（移动云盘「灵犀」magpie provider）的独立私有维护副本，位于 GitHub 组织 [magpie-provider-Zey](https://github.com/magpie-provider-Zey/magpie-mcloud)。本仓库不再自动跟随上游更新，以本仓库为准；上游仓库 `github:baijiu666/magpie-mCloud` 在 2026-12-17 查询为 HTTP 404。

## 来源与基线

- 上游来源（基线导入，提交 1）：`github:baijiu666/magpie-mCloud` @ `407bbdd`（0.1.25）。
- 本地打磨（提交 2，2026-12-17）：第 1、2 轮，按 magpie-marvis / bohr 标准补强。
- 本地打磨（第 3 轮，2026-12-17）：导出账号默认脱敏、OpenAI 参数校验与 `x-magpie-ignored-params` 响应头、账号级节流与冷却递增、可配置超时，以及取消/并发/边界测试补强。
- 文档统一（第 4 轮，2026-12-17）：README / NOTICE / CHANGELOG 按 bohr 风格重写；新增 `assets/icon.png`、`.gitattributes`、`.github/workflows/test.yml`；`package.json` 仓库字段指向 magpie-provider-Zey 组织并更新 `files`；原 `PROVENANCE.md` 删除，来源、基线与轮次记录并入本文件。本轮不改插件代码与测试语义。
- 公开模型 id 清理与回显归一（第 5 轮，2026-12-17）：`huoshan_deepseek_v4_1_flash` → `deepseek-v4.1-flash-1017`（DeepSeek V4.1 Flash 1017）、`huoshan_glm_5_3` → `glm-5.3`（GLM-5.3），`api.id`/`apiId` 保留上游真实 id，旧 id 仅作请求别名且不列模型表；`echoedModelOf` 把宿主传入的 raw api.id 或 `mcloud/` 前缀归一为公开 id 回显；新增 `tests/plugin-r4.test.mjs`，`tools/check.mjs` 增至 16 项。
- 基线快照与可重放补丁集保存在维护者本地补丁目录（不入库）；重装或升级后先运行 `reapply.ps1`。
- 离线测试数量：分叉时 262 项；第 3 轮后 296 项；第 5 轮后 304 项，`node tools/check.mjs` 16/16 通过。分叉时经 3426 shim 实测 8 个渠道非流式与流式均 HTTP 200。
- 维护者：Zey0829（组织成员）。

## 性质与代码

- 非官方插件，与 中国移动、移动云盘、灵犀 没有任何官方关联或合作关系；接口来自公开客户端与抓包证据，见 [docs/protocol.md](./docs/protocol.md) 与 `docs/reverse/mcloud/`。
- 代码遵循项目 `AGENTS.md`；项目内代码均为自写，未复制第三方实现，未混入第三方组件。
- 逐项改动、验证方式与未验证项记录在 [CHANGELOG.md](./CHANGELOG.md)。

## 安全

- 插件不内置凭据，不监听端口；令牌由使用者在 magpie 中登录提供。
- 错误文案、上游响应摘要与 CDP 登录失败原因经 `src/redact.mjs` 脱敏。
- 「导出账号」默认只写脱敏元数据（手机号打码、凭据字段写 `[REDACTED]`、标记 `credentialsRedacted: true`）；完整凭据须显式开启 `includeCredentials`、插件选项 `exportCredentials` 或 `MCLOUD_EXPORT_CREDENTIALS=1`，写入 Downloads 目录；POSIX 下写后校验 0600 并拒绝可被他人写入的目标目录，Windows 下权限取决于目录 ACL。
- 本插件不向任何上游服务自动上报数据，也不包含签到、奖励、邀请等自动化任务。

## 许可

沿用原项目 MIT 许可，全文见 [LICENSE](./LICENSE)。上游名称与商标归其权利人所有。
