# 贡献指南

感谢你愿意改进 MondChat。开始前请先阅读 [AGENTS.md](AGENTS.md) 中的仓库规则与 [README.md](README.md) 的本地启动说明。

## 分支与提交

- 分支命名：功能 `feat/<短名>`，缺陷 `fix/<短名>`，纯文档 `docs/<短名>`。
- 提交信息用中文陈述句说明做了什么，不使用 Conventional Commits 前缀、emoji 或工具署名。
- 一次提交只做一件事；行为或边界变化时同步更新 `docs/truth/` 对应文档，并只在 `docs/history/` 追加决策原因。
- 不要在仓库留下临时草稿或 `docs/reports/` 文件；`docs/openapi.json` 只由测试生成，不要手改。
- 发版、canary/stable 与客户端回滚指针见 [releasing-mondchat 技能](skills/releasing-mondchat/SKILL.md)；公仓不执行生产部署，线上后端与官网部署/回滚在私有运维仓处理。

## 本地自检

提交前请按 [AGENTS.md](AGENTS.md) 运行与改动范围对应的机器门禁，常用命令：

- 后端：`.\backend\mvnw.cmd -f backend\pom.xml -B spotless:check` 与相关模块测试；
- 文档与跨端护栏：`node .github/scripts/check-docs.mjs`、`node .github/scripts/check-boundaries.mjs` 等；
- 客户端：`flutter analyze`、`flutter test`（在 `desktop/` 下）以及 Rust / JS 对应的格式与 lint 命令。

完整门禁列表见 [AGENTS.md](AGENTS.md)，本地环境与启动步骤见 [README.md](README.md)。

## 贡献许可（Inbound = Outbound）

向本仓库提交 Pull Request、补丁或其他形式的贡献，即表示你同意：

1. 你的贡献以本仓库当前的 [MIT 许可证](LICENSE) 授权给项目方及所有使用者，无需另行签署授权协议；
2. 你有权提交该代码或文档，且该贡献不侵犯任何第三方的著作权、专利或其他权利；
3. 若贡献包含第三方代码或素材，你已在 PR 中注明其来源与许可证，并确认其与 MIT 许可证兼容。

请同时遵守 [TRADEMARK.md](TRADEMARK.md) 中的品牌使用规范：代码许可不包含 `MondChat` / `Jadekaninchen` 名称、Logo 与官方渠道的使用权。

## English Summary

Branch names use `feat/<name>`, `fix/<name>`, or `docs/<name>`; commits use Chinese declarative sentences with no Conventional Commits prefix, emoji, or tool signatures. Run the checks listed in [AGENTS.md](AGENTS.md) before submitting. By submitting a contribution you agree that it is licensed under this repository's MIT License (inbound = outbound) and confirm you have the right to submit it. Brand usage is governed separately by [TRADEMARK.md](TRADEMARK.md).
