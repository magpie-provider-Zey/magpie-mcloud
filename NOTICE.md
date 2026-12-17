# NOTICE

本目录是 `@baijiu666/magpie-mcloud` 0.1.25（移动云盘「灵犀」magpie provider）的本地维护副本。

- 来源：上游仓库 `github:baijiu666/magpie-mCloud` 在 2026-12-17 查询为 HTTP 404；安装副本是当前唯一可维护源码，干净基线快照保存在 `E:\Claude\.code\magpie-runtime\plugin-patches\_upstream\mcloud-0.1.25`。
- 性质：非官方插件。与 中国移动、移动云盘、灵犀 无任何官方关联；接口来自公开客户端与抓包证据，见 `docs/protocol.md` 与 `docs/reverse/mcloud/`。
- 代码：遵循原项目 `AGENTS.md`，项目内代码均为本仓库自写，未复制第三方实现，未混入第三方组件。
- 修改：2026-12-17 进行两轮本地打磨，逐项改动、验证方式与未验证项记录在 `CHANGELOG.md`，可重放补丁在 `E:\Claude\.code\magpie-runtime\plugin-patches\magpie-mcloud`。
- 安全：插件不内置凭据，不写文件，不监听端口；令牌由使用者在 magpie 中登录提供；错误文案与 body 摘要经 `src/redact.mjs` 脱敏。
- 许可：沿用原项目 MIT 许可，全文见 `LICENSE`。上游名称与商标归其权利人所有。

本目录不向任何上游服务自动上报数据，也不包含签到、奖励、邀请等自动化任务。
