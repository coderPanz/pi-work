import assert from 'node:assert/strict'
import type { Models } from '@earendil-works/pi-ai'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createPiRegistry } from '../../../packages/core/src/harness/registry.ts'
import { createKnowledgeExtension, KnowledgeStore } from '../../../packages/extensions/kb/src/index.ts'
import { KnowledgeOrganizer } from '../src/main/knowledge-organizer.ts'
const root = await mkdtemp(path.join(os.tmpdir(), 'workpi-kb-agent-'))
const store = new KnowledgeStore({ root: path.join(root, 'knowledge'), workspace: root })
const calls: string[] = []
const model = { id: 'cheap', provider: 'gateway' }
const models = { getModels: () => [model], getAvailable: async () => [model], completeSimple: async (_model: unknown, context: { messages: Array<{ content: string }> }, options: { signal: AbortSignal }) => {
  calls.push(context.messages[0]!.content)
  if (calls.length === 2) return await new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
  const content = calls.at(-1)!.includes('<资料片段>') ? { summary: '此前片段摘要' } : { title: '知识', summary: '摘要', content: '索引', type: 'article', related: [] }
  return { stopReason: 'stop', usage: { totalTokens: 20 }, content: [{ type: 'text', text: JSON.stringify(content) }] }
} }
let organizer = new KnowledgeOrganizer(path.join(root, 'knowledge'), store, () => models as unknown as Models, () => 'cheap', () => {})
const wait = async (predicate: () => Promise<boolean>) => { for (let i=0; i<300; i++) { if (await predicate()) return; await new Promise(r => setTimeout(r, 10)) }; throw new Error('timeout') }
try {
  await organizer.start()
  const doc = await store.saveDocument({ title: '知识', content: 'Long document body.\n'.repeat(2600) })
  const registry = createPiRegistry()
  registry.install(createKnowledgeExtension({ root: path.join(root, 'knowledge'), workspace: root, store, onDemand: id => organizer.requestOnDemand(id) }))
  const tool = registry.snapshot().tools().find(entry => entry.tool.name === 'kb_prepare_document')?.tool
  assert.ok(tool)
  const disabled = await tool.execute({ id: doc.id }, {} as never, {} as never)
  assert.match(JSON.stringify(disabled), /disabled/)
  assert.equal(calls.length, 0)
  await organizer.setOnDemand(true)
  const queued = await tool.execute({ id: doc.id }, {} as never, {} as never)
  assert.match(JSON.stringify(queued), /queued/)
  await wait(async () => calls.length === 2)
  assert.equal((await organizer.list()).jobs[0]?.processedParts, 1)
  await organizer.close()
  organizer = new KnowledgeOrganizer(path.join(root, 'knowledge'), store, () => models as unknown as Models, () => 'cheap', () => {})
  await organizer.start()
  assert.equal((await organizer.list()).jobs[0]?.status, 'failed')
  assert.equal((await organizer.list()).jobs[0]?.processedParts, 1)
  assert.equal((await organizer.list()).usage.unknown, 1)
  await organizer.enqueue(doc.id)
  await wait(async () => (await organizer.list()).jobs[0]?.status === 'applied')
  assert.equal(calls.length, 4, 'completed first chunk not repeated, interrupted second chunk retried')
  assert.equal((await organizer.list()).usage.unknown, 1)
  console.log('knowledge tool registration, opt-in, interrupted request, persisted checkpoint and manual resume passed')
} finally { await organizer.close(); await rm(root, { recursive: true, force: true }) }
