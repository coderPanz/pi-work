import assert from "node:assert/strict"

import { SubappAiQuotaError, SubappAiRunGovernor } from "../src/main/subapps/ai-run-governor.ts"

const governor = new SubappAiRunGovernor({ maxConcurrentPerInstallation: 1, maxDurationMs: 1_000 })
const first = governor.acquire("alpha", "default")
assert.equal(governor.usage("alpha").active, 1)
assert.throws(() => governor.acquire("alpha", "workspace"), SubappAiQuotaError)
first.close(7)
assert.deepEqual(governor.usage("alpha"), { active: 0, chargedTokens: 7 })
const second = governor.acquire("alpha", "workspace")
second.close(3)
assert.deepEqual(governor.usage("alpha"), { active: 0, chargedTokens: 10 })
const third = governor.acquire("alpha", "task")
third.close(0)
console.log("✓ M3 AI Governor｜installation 并发隔离与 token 用量记录通过")
