# Security Policy / 安全策略

## 报告漏洞 / Reporting a Vulnerability

请勿在公开 Issue、Discussion 或 PR 中披露安全漏洞。请使用 GitHub 的 Private Vulnerability Reporting（仓库 Security 选项卡 → Advisories → Report a vulnerability）私密提交报告。

报告中请尽量包含：受影响的组件与版本或提交、复现步骤或概念验证、影响范围，以及你希望采用的披露时间。请勿附带真实的用户数据或生产凭据。

## 受关注范围 / In Scope

- Biz 与 Dispatch 的认证、授权、好友/黑名单/群成员校验、账号数据隔离与跨会话访问控制；
- 消息写入、已读与未读快照一致性相关的安全边界；
- 客户端更新链路校验：`latest.json` 与安装包/压缩包的全链路 TLS、大小与 SHA-256 校验、清单与下载主机白名单、防降级与防篡改；
- Jadekaninchen 本机控制面与凭证隔离：本地 daemon/API 访问控制、agent 账号密钥存储与子进程环境隔离、本机更新器执行边界；
- 可能泄露生产凭据、私有 OSS 对象或用户隐私的配置与发布流程问题。

不在范围内：依赖库自身的通用漏洞（请同时报告给上游）、需要已具备本机管理员权限才能触发的问题，以及非官方构建或第三方衍生版中的问题。

## 响应预期 / Response Expectations

- 3 个工作日内确认收到报告；
- 7 个工作日内给出初步评估与修复计划，并同步后续进展；
- 修复发布前请给予协调披露时间（通常为 90 天，可根据实际利用风险协商）；
- 修复发布后，如你愿意，我们会在公告中致谢。

## English Summary

Do not open public issues for security vulnerabilities. Report privately via GitHub Private Vulnerability Reporting (Security → Advisories → Report a vulnerability). In scope: Biz/Dispatch authentication and data isolation, conversation state consistency boundaries, client update-chain verification (TLS, size/SHA-256, host allowlist, anti-rollback), and Jadekaninchen local control-plane and credential isolation. We aim to acknowledge reports within 3 business days and provide an initial assessment within 7 business days, and we coordinate disclosure (typically 90 days). Please do not include real production credentials or user data in reports.
