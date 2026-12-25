---
id: exp-single-writer-purge
title: 经验：唯一写者与物理删除会话事务
type: experience
status: verified
source:
  - AGENT.md
  - packages/core/src/storage/purge.ts
related_modules:
  - core
  - desktop
related_files:
  - packages/core/src/storage/purge.ts
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - experience
  - storage
  - pitfall
---

# 经验：唯一写者与物理删除会话事务

## 结论

Harness 只活在主进程或 CLI 进程，一个库文件只允许一个 Harness；渲染进程只有只读副本。物理删除会话是唯一例外，必须满足严格条件。

## 物理删除约束

- 只在会话空闲时调用（有未结束任务、未结算提交、子会话一律拒绝）。
- 在一个 `BEGIN IMMEDIATE` 事务里完成级联删除。
- 绝不触碰 `durable_metadata.next_id / next_seq`，否则 id 会被重用、seq 会回退。
- `pi-durable` 的 Storage 只有 `commit()` 没有删除接口，因此删除只能自开连接。

## 注意事项

不要为了“清理”在主进程之外打开第二个写连接；不要在渲染进程直接操作存储。
