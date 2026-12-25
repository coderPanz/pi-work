---
id: standard-review
title: Code Review 规范
type: standard
status: proposed
source:
  - package.json
  - AGENTS.md
  - AGENT.md
  - README.md
  - pnpm-workspace.yaml
created_at: 2026-12-25
updated_at: 2026-12-25
tags:
  - standard
  - review
---

# Code Review 规范

- 先核对是否违反 `AGENT.md` 的契约、依赖边界与唯一写者约束。
- 检查错误处理是否按 `UserError` / `ConfigError` / `SessionFailed` 分级。
- 检查文档与代码是否一致，是否引入未验证的行为声明。
- 检查是否新增了禁止的测试文件、无关改动或未锁版依赖。
- 运行 `pnpm typecheck && pnpm lint && pnpm smoke && pnpm build`。
