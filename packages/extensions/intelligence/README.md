# @pi/ext-intelligence

Project Intelligence 的 Pi 扩展接入层：通过 `@pi/project-intelligence` Core API 提供项目上下文组装、知识检索、模块/ADR/经验查询、一致性校验与知识变更提案工具。

- 所有工具只依赖 Core API，不直接实现文件读写逻辑。
- `pi_propose` 只生成提案，不直接修改知识库；应用需用户确认。
- 与 `pii` CLI、后续 MCP Server 共用同一套 `.project-intelligence/` 事实源。
