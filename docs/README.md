# MondChat 文档

本目录是仓库唯一的持久文档面。

- [`truth/`](./truth/README.md)：项目现在是什么样，只写当前生效的结论。
- [`history/`](./history/README.md)：项目为什么这样设计，只记决策与变动。

旧的 PRD / DDD / data-model / api-contracts 四份文档、根目录 spec 与模块旁 `SPEC.md` 不再承担设计要求，也不再提交到仓库。代码、迁移、测试与 [`openapi.json`](./openapi.json)（运行时 `/v3/api-docs` 的落盘副本，由测试生成并校验）是可执行事实；`truth/` 用简洁表述解释这些事实。Jadekaninchen 桌面端运行与构建见 [`apps/jadekaninchen/docs/run.md`](../apps/jadekaninchen/docs/run.md)。

## 写入规则

1. `truth/` 同一议题发生变化时覆盖原结论；不同议题各自增量。
2. `history/` 每次新增或修改决策都增量追加，新条目在上，并带本地时间与 UTC 时间。
3. 施工中的草稿和临时决定不写进两个目录；仓库不为它们保留长期文件。
4. 文档按总体、后端、前端与功能模块分层。跨模块结论只写一次，模块文档用链接引用，不复制整段设计。
5. 文档不写待办、备选方案和已经失效的旧结构；这些内容属于对话、任务工具或历史。
