---
id: standard-testing
title: 测试与验证规范
type: standard
status: verified
source:
  - AGENT.md
  - README.md
  - package.json
related_modules:
  - core
  - desktop
  - cli
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - standard
  - testing
---

# 测试与验证规范

权威来源：`AGENT.md §8`。

## 提交前检查

```bash
pnpm typecheck && pnpm lint && pnpm smoke && pnpm build
```

`pnpm smoke` 是不联网、不需要凭证的端到端检查（真实装配 + REPL 命令），不能跳过。

## 不维护测试文件

- 不新增、扩展或保留 `.test.*`、`.spec.*` 等自动化测试文件，也不换文件名绕过。
- 不创建仅供测试使用的 fixture、测试包或测试专用 npm/CI 任务。
- 不为功能改动自动补单元测试、回归测试或测试文档。
- 使用类型检查、lint、已有冒烟/门禁、构建与必要的手动验证。

## 手动验证要求

- 涉及存储恢复、工具副作用或安全边界的改动，必须手动确认实际行为。
- 未验证的能力明确标为“未验证”，不把构建成功当作行为正确。
- 项目已有 checks 脚本用于特定 SubApp/UI 回归；新增功能优先复用现有检查体系，不新增专用测试任务。
