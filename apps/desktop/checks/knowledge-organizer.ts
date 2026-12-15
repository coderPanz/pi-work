import assert from 'node:assert/strict'
import type { Models } from '@earendil-works/pi-ai'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { KnowledgeStore } from '../../../packages/extensions/kb/src/store.ts'
import { KnowledgeOrganizer } from '../src/main/knowledge-organizer.ts'
import { knowledgeChunks } from '../src/main/knowledge-organize-diff.ts'

const root = await mkdtemp(path.join(os.tmpdir(), 'workpi-kb-close-'))
const prompts: string[] = []
const model = { id: 'cheap', provider: 'gateway' }
const models = {
  getModels: () => [model], getAvailable: async () => [model],
  completeSimple: async (_selected: unknown, context: { messages: Array<{ content: string }> }) => {
    const prompt = context.messages[0]!.content as string
    prompts.push(prompt)
    const content = prompt.includes('<资料片段>') ? { summary: `分段索引 ${prompts.length}` } : { title: '长文档', summary: '知识卡片', content: '精简索引，详细内容回查原文。', type: 'article', tags: [], aliases: [], related: [] }
    return { stopReason: 'stop', usage: { totalTokens: 70 }, content: [{ type: 'text', text: JSON.stringify(content) }] }
  },
}
const store = new KnowledgeStore({ root: path.join(root, 'knowledge'), workspace: root })
const organizer = new KnowledgeOrganizer(path.join(root, 'knowledge'), store, () => models as unknown as Models, () => 'cheap', () => {})
const waitFor = async (id: string, status: string) => {
  for (let i = 0; i < 400; i++) {
    const state = await organizer.list()
    const job = state.jobs.find(item => item.documentId === id)
    if (job?.status === status) return { state, job }
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error(`timed out waiting for ${status}: ${JSON.stringify((await organizer.list()).jobs)}`)
}
try {
  const unicode = 'x'.repeat(23999) + '😀' + 'z'.repeat(30000)
  assert.equal(knowledgeChunks(unicode).join(''), unicode)
  assert.equal(knowledgeChunks(unicode)[0]!.endsWith('\ud83d'), false)
  await organizer.start()
  await organizer.configure('cheap', 70)
  const long = ('section facts and references.\n'.repeat(2400)) + '\n文档尾部关键事实 END-OF-DOC'
  assert.ok(knowledgeChunks(long).length >= 3)
  let doc = await store.saveDocument({ title: '长文档', content: long })
  assert.equal(await organizer.requestOnDemand(doc.id), 'disabled')
  assert.equal(prompts.length, 0)
  await organizer.setOnDemand(true)
  assert.equal(await organizer.requestOnDemand(doc.id), 'queued')
  const failed = await waitFor(doc.id, 'failed')
  assert.match(failed.job.error!, /限额/)
  assert.equal(failed.job.processedParts, 1)
  assert.equal(prompts.length, 1)
  assert.equal(await organizer.requestOnDemand(doc.id), 'failed')
  await assert.rejects(() => store.page(failed.job.wikiId!), /ENOENT/)
  await organizer.configure('cheap', 0)
  await organizer.enqueue(doc.id)
  const completed = await waitFor(doc.id, 'applied')
  assert.equal(completed.job.processedParts, knowledgeChunks(long).length)
  assert.equal(prompts.length, knowledgeChunks(long).length, 'resume does not repeat checkpointed chunks')
  assert.match(prompts.at(-1)!, /END-OF-DOC/)
  assert.match((await store.page(completed.job.wikiId!)).content, /generation_complete: true/)
  assert.equal(await organizer.requestOnDemand(doc.id), 'current')
  assert.equal(prompts.length, knowledgeChunks(long).length)
  doc = await store.saveDocument({ id: doc.id, revision: doc.revision, title: doc.title, content: long + '\n更新资料' })
  assert.equal(await store.isStale((await store.page(completed.job.wikiId!)).citations), true)
  assert.equal(await organizer.requestOnDemand(doc.id), 'queued')
  await waitFor(doc.id, 'applied')
  assert.equal(await store.isStale((await store.page(completed.job.wikiId!)).citations), false)
  const state = await organizer.list()
  assert.equal(state.usage.tokens, prompts.length * 70)
  const shortBody = '前文不变。'.repeat(600) + '旧事实' + '后文不变。'.repeat(600)
  let shortDoc = await store.saveDocument({ title: '增量文档', content: shortBody })
  await organizer.enqueue(shortDoc.id)
  await waitFor(shortDoc.id, 'applied')
  const afterInitial = prompts.length
  shortDoc = await store.saveDocument({ id: shortDoc.id, revision: shortDoc.revision, title: shortDoc.title, content: shortBody.replace('旧事实', '新事实') })
  assert.equal(await organizer.requestOnDemand(shortDoc.id), 'queued')
  await waitFor(shortDoc.id, 'applied')
  assert.equal(prompts.length, afterInitial + 1)
  assert.match(prompts.at(-1)!, /本次为增量整理/)
  assert.match(prompts.at(-1)!, /旧事实/)
  assert.match(prompts.at(-1)!, /新事实/)
  assert.ok(prompts.at(-1)!.length < shortBody.length, 'small edits should not resend the whole document')
  assert.equal(await organizer.requestOnDemand(shortDoc.id), 'current')
  assert.equal(prompts.length, afterInitial + 1)
  console.log('knowledge closure: opt-in, chunk coverage, soft budget, checkpoint resume, no partial publish, stale refresh and usage passed')
} finally { await organizer.close(); await rm(root, { recursive: true, force: true }) }
