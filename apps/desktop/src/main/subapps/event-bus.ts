import { randomUUID } from "node:crypto"
import type { SubappAppCallerTarget, SubappEventAccess, SubappEventAccessEntry, SubappEventDelivery, SubappEventMessage, SubappEventSource, SubappEventSubscriber, SubappEventTopic, SubappEventTransactionResult, SubappJob, SubappPackageManifest } from "@pi/shared-types"

import { isEventSource, isEventTopic } from "./data-gateway.ts"
import { appCallerTarget, appMethodGrant, sameAppCaller, type StoredInstallation, type SubappInstallationStore } from "./installation-store.ts"
import { SubappEventDeliveryCancelled, type SubappJobSchedulerApi } from "./job-scheduler.ts"
import { SubappPackageError } from "./package-store.ts"
import type { SubappRuntimeManager } from "./runtime-manager.ts"
import { isAppJobId, isServiceJson, matchesServiceSchema } from "./service-schema.ts"
import type { PendingAppEvent } from "./storage-broker.ts"
import type { AsyncStorageBroker } from "./storage-service.ts"

type EventDeclarations = NonNullable<NonNullable<SubappPackageManifest["interop"]>["events"]>
type EventSubscription = NonNullable<EventDeclarations["subscriptions"]>[number]
type Participant = { installation: StoredInstallation; events: EventDeclarations }
export type LiveSubscription = {
  source: SubappEventSource
  subscriber: SubappEventSubscriber
  subscribeGrantId: string
  publishGrantId: string
  send: (message?: SubappEventMessage) => void
}
type Route = {
  publisher: Participant
  subscriber?: Participant
  declaration?: EventSubscription
  publishGrantId: string
  subscribeGrantId: string
}
type MatchDelivery = (delivery: SubappEventDelivery) => boolean

const sameTopic = (left: SubappEventTopic, right: SubappEventTopic): boolean => left.name === right.name && left.apiVersion === right.apiVersion
const sameSubscriber = (left?: SubappEventSubscriber, right?: SubappEventSubscriber): boolean =>
  left === "host" || right === "host" ? left === right : sameAppCaller(left, right)
const grantKey = (topic: SubappEventTopic, action: "publish" | "subscribe"): string => `event.${action}:${topic.name}:${topic.apiVersion}`
const eventEpoch = (p: Participant): string => p.installation.eventEpoch ?? appCallerTarget(p.installation).packageActivation
const displayName = (p: Participant): string => p.installation.displayName ?? p.installation.packageId
const eventPublisher = (installation: StoredInstallation) => ({ ...appCallerTarget(installation), packageId: installation.packageId })

export class SubappEventBus {
  readonly #ready = new Map<string, Participant>()
  readonly #live = new Map<number, Map<string, LiveSubscription>>()
  readonly #revoking = new Set<string>()
  readonly #active = new Map<string, { delivery: SubappEventDelivery; controller: AbortController }>()
  readonly #pumps = new Map<string, Promise<void>>()
  #closing = false
  readonly #timer = setInterval(() => this.kick(), 5_000)

  constructor(private readonly deps: {
    installations: Pick<SubappInstallationStore, "get" | "setAppMethodAccess" | "rotateEventEpoch">
    runtimes: {
      interop: (installationId: string) => SubappRuntimeManager["interop"] extends (...args: never[]) => infer R ? R | Promise<R> : never
      callEvent: SubappRuntimeManager["callEvent"]
    }
    jobs: Pick<SubappJobSchedulerApi, "enqueue" | "cancelEventJobsBy">
    storage: (installationId: string) => Promise<AsyncStorageBroker>
    available: (installationId: string) => boolean
    serialize: <T>(installationId: string, operation: () => Promise<T>) => Promise<T>
  }) { this.#timer.unref() }

  async resume(installation: StoredInstallation): Promise<void> {
    const events = (await this.deps.runtimes.interop(installation.installationId))?.events
    if (events === undefined || installation.state !== "ready" || installation.upgrade !== undefined) return
    this.#ready.set(installation.installationId, { installation, events })
    this.kick()
  }

  async suspend(installationId: string): Promise<void> {
    this.#ready.delete(installationId)
    const installations = new Set([installationId])
    const matches: MatchDelivery = d => d.source.publisher.installationId === installationId || d.subscriber.installationId === installationId
    this.#disconnect(s => s.source.publisher.installationId === installationId || (s.subscriber !== "host" && s.subscriber.installationId === installationId))
    this.#abort(matches)
    if (await this.deps.installations.get(installationId) !== undefined) await this.deps.installations.rotateEventEpoch(installationId)
    await Promise.allSettled([...this.#pumps.values()])
    await this.deps.jobs.cancelEventJobsBy({ installationIds: [...installations] })
  }

  async close(): Promise<void> {
    this.#closing = true
    clearInterval(this.#timer)
    this.#disconnect(() => true)
    for (const { controller } of this.#active.values()) controller.abort()
    await Promise.allSettled(this.#pumps.values())
  }

  listAccess(installationId: string): readonly SubappEventAccessEntry[] {
    const publisher = this.#participant(installationId)
    if (publisher === undefined) return []
    const entries: SubappEventAccessEntry[] = []
    const identity = eventPublisher(publisher.installation)
    for (const { name, apiVersion } of publisher.events.publishes ?? []) {
      const source = { publisher: identity, name, apiVersion }
      entries.push({ ...source, displayName: displayName(publisher), granted: this.#grant(publisher, name, apiVersion, "publish") !== undefined })
      entries.push({ ...source, subscriber: "host", displayName: displayName(publisher), granted: this.#grant(publisher, name, apiVersion, "subscribe") !== undefined })
      for (const candidate of this.#ready.values()) {
        const subscriber = this.#participant(candidate.installation.installationId)
        if (subscriber === undefined) continue
        const declaration = this.#subscription(publisher, subscriber, source)
        if (declaration === undefined) continue
        const caller = appCallerTarget(subscriber.installation)
        entries.push({ ...source, subscriber: caller, displayName: displayName(publisher), background: declaration.background !== undefined,
          granted: this.#grant(publisher, name, apiVersion, "subscribe", caller) !== undefined })
      }
    }
    return entries
  }

  async setAccess(access: SubappEventAccess, approve: false | ((entry: SubappEventAccessEntry) => Promise<boolean>)): Promise<boolean> {
    const id = access.publisher.installationId
    const find = (): SubappEventAccessEntry | undefined => this.listAccess(id).find(entry =>
      sameTopic(entry, access) && sameAppCaller(entry.publisher, access.publisher) && sameSubscriber(entry.subscriber, access.subscriber))
    const entry = find()
    if (entry === undefined) throw new SubappPackageError("应用或事件声明已变更，请刷新工坊。")
    if (approve !== false && !entry.granted && !await approve(entry)) return false
    return await this.deps.serialize(id, async () => {
      const current = find()
      const publisher = this.#participant(id)
      if (current === undefined || publisher === undefined) throw new SubappPackageError("应用或事件声明已变更，请刷新工坊。")
      const granted = approve !== false
      if (current.granted === granted) return granted
      const { subscriber, name, apiVersion } = current
      const action = subscriber === undefined ? "publish" : "subscribe"
      const caller = subscriber === "host" ? undefined : subscriber
      const old = this.#grant(publisher, name, apiVersion, action, caller)
      const matches: MatchDelivery = d => d.publishGrantId === old || d.subscribeGrantId === old
      if (old !== undefined) {
        this.#revoking.add(old)
        this.#disconnect(s => s.publishGrantId === old || s.subscribeGrantId === old)
        this.#abort(matches)
      }
      try {
        await this.deps.installations.setAppMethodAccess(id, current.publisher.packageHash, grantKey(current, action), granted, caller)
        const installation = await this.deps.installations.get(id)
        if (installation !== undefined && this.#ready.get(id) === publisher) this.#ready.set(id, { ...publisher, installation })
        if (old !== undefined) {
          // 等待已开始写入 Job 的投递完成交接，再扫描待取消的任务。
          await this.#pumps.get(id)
          await this.deps.jobs.cancelEventJobsBy({ grantIds: [old] })
        }
      } finally { if (old !== undefined) this.#revoking.delete(old) }
      this.kick()
      return granted
    })
  }

  listSources(caller: SubappEventSubscriber): readonly SubappEventSource[] {
    return [...this.#ready.values()].flatMap(p => (p.events.publishes ?? []).flatMap(({ name, apiVersion }) => {
      const source = { publisher: eventPublisher(p.installation), name, apiVersion }
      return this.#resolve(source, caller) === undefined ? [] : [source]
    }))
  }

  subscribe(owner: number, id: unknown, source: unknown, subscriber: SubappEventSubscriber, send: LiveSubscription["send"]): void {
    const route = isEventSource(source) ? this.#resolve(source, subscriber) : undefined
    if (!isAppJobId(id) || !isEventSource(source) || route === undefined) throw new SubappPackageError("此来源和主题未获准订阅。")
    const subscriptions = this.#live.get(owner) ?? new Map<string, LiveSubscription>()
    if (subscriptions.size >= 16 || subscriptions.has(id)) throw new SubappPackageError("在线事件订阅已达到上限。")
    subscriptions.set(id, { source, subscriber, publishGrantId: route.publishGrantId, subscribeGrantId: route.subscribeGrantId, send })
    this.#live.set(owner, subscriptions)
  }

  unsubscribe(owner: number, id: unknown): void {
    if (!isAppJobId(id)) throw new SubappPackageError("订阅标识无效。")
    this.#removeLive(owner, id)
  }

  closeDocument(owner: number): void {
    const entries = this.#live.get(owner)
    this.#live.delete(owner)
    for (const entry of entries?.values() ?? []) this.#send(entry)
  }

  async publish(caller: SubappAppCallerTarget, topic: unknown, payload: unknown, signal?: AbortSignal,
    transaction?: { conditions: unknown; actions: unknown; whenAuthorized: unknown }): Promise<SubappEventTransactionResult> {
    if (!isEventTopic(topic)) throw new SubappPackageError("发布事件的名称或版本无效。")
    const { name, apiVersion } = topic
    if (transaction !== undefined && (!Array.isArray(transaction.actions) || transaction.actions.length === 0 ||
        (transaction.whenAuthorized !== undefined && typeof transaction.whenAuthorized !== "boolean")))
      throw new SubappPackageError("事件事务参数无效。")
    const id = caller.installationId
    if (this.#participant(caller) === undefined) throw new SubappPackageError("当前应用无法发布互联事件。")
    const storage = await this.deps.storage(id)
    signal?.throwIfAborted()
    const publisher = this.#participant(caller)
    const publication = publisher?.events.publishes?.find(item => sameTopic(item, topic))
    const message: SubappEventMessage = {
      name, apiVersion, eventId: randomUUID(), publishedAt: Date.now(),
      publisherInstallationId: id, publisherPackageId: publisher?.installation.packageId ?? "", payload,
    }
    if (publisher === undefined || publication === undefined || !isServiceJson(message) || !matchesServiceSchema(payload, publication.payloadSchema))
      throw new SubappPackageError("事件未声明或 payload 不符合 Schema 和大小限制。")
    const publishGrantId = this.#grant(publisher, name, apiVersion, "publish")
    const context = { installationId: id }
    if (publishGrantId === undefined) {
      if (transaction?.whenAuthorized === true) return await storage.transactionRecords(context, "installation", transaction.conditions, transaction.actions)
      throw new SubappPackageError("此来源和主题未获准发布。")
    }
    const source = { publisher: eventPublisher(publisher.installation), name, apiVersion }
    const deliveries: PendingAppEvent[] = []
    for (const { installation } of this.#ready.values()) {
      const subscriber = appCallerTarget(installation)
      const route = this.#resolve(source, subscriber)
      if (route?.declaration?.background === undefined || route.subscriber === undefined) continue
      deliveries.push({ jobId: randomUUID(), delivery: {
        message, source, subscriber, publishGrantId, subscribeGrantId: route.subscribeGrantId,
        publisherEpoch: eventEpoch(publisher), subscriberEpoch: eventEpoch(route.subscriber),
      } })
    }
    const result = await storage.transactionAndPublish(context, transaction === undefined ? [] : transaction.conditions, transaction === undefined ? [] : transaction.actions, deliveries)
    if (!result.ok) return result
    for (const [owner, subscriptions] of this.#live) for (const [key, entry] of subscriptions) {
      if (!sameAppCaller(entry.source.publisher, caller) || !sameTopic(entry.source, topic)) continue
      const route = this.#resolve(source, entry.subscriber)
      if (route?.publishGrantId !== entry.publishGrantId || route.subscribeGrantId !== entry.subscribeGrantId || !this.#send(entry, message))
        this.#removeLive(owner, key)
    }
    if (deliveries.length > 0) this.kick()
    return { ...result, eventId: message.eventId }
  }

  kick(): void {
    if (this.#closing) return
    for (const [id, p] of this.#ready) {
      if (this.#pumps.has(id) || (p.events.publishes?.length ?? 0) === 0 || this.#participant(id) === undefined) continue
      const pending = this.#pump(id).catch(error => console.error("[subapp] 互联事件交接失败", error))
      this.#pumps.set(id, pending)
      void pending.finally(() => this.#pumps.delete(id))
    }
  }

  async #pump(publisherId: string): Promise<void> {
    const storage = await this.deps.storage(publisherId)
    if (this.#participant(publisherId) === undefined) return
    for (const { jobId, delivery } of await storage.pendingAppEvents()) {
      if (this.#participant(publisherId) === undefined) break
      const subscriberId = delivery.subscriber.installationId
      if (await this.deps.installations.get(subscriberId) === undefined) {
        await storage.acknowledgeAppEvent(jobId)
        continue
      }
      // 订阅方暂时停用、升级或尚未恢复时保留 outbox，等再次就绪后按原 epoch 判定。
      const current = this.#ready.get(subscriberId)
      if (current === undefined || this.#closing || !this.deps.available(subscriberId)) continue
      // 当前实例已就绪时，旧 package 身份、授权、epoch 或声明失效的投递不再恢复。
      if (!sameAppCaller(delivery.subscriber, appCallerTarget(current.installation)) || this.#valid(delivery) === undefined) {
        await storage.acknowledgeAppEvent(jobId)
        continue
      }
      // 每个目标有独立的持久 ID。Job 先提交；即使宿主此时退出，恢复也只确认同一 Job。
      try {
        await this.deps.jobs.enqueue({ jobId, installationId: delivery.subscriber.installationId, trigger: "event", eventDelivery: delivery,
          onAccepted: () => { void storage.acknowledgeAppEvent(jobId).catch(error => console.error("[subapp] 互联事件确认失败", error)) } })
      } catch (error) {
        console.error("[subapp] 互联事件等待进入 Job 队列", error)
      }
    }
  }

  async canDelete(job: SubappJob): Promise<boolean> {
    const source = job.eventDelivery?.source.publisher.installationId
    if (source === undefined || await this.deps.installations.get(source) === undefined) return true
    return !(await (await this.deps.storage(source)).hasPendingAppEvent(job.jobId))
  }

  canExecute(job: SubappJob): boolean {
    return job.eventDelivery !== undefined && !this.#closing && this.#valid(job.eventDelivery) !== undefined
  }

  async runJob(job: SubappJob, signal: AbortSignal): Promise<void> {
    const delivery = job.eventDelivery!
    if (this.#valid(delivery) === undefined || signal.aborted) throw new SubappEventDeliveryCancelled()
    const controller = new AbortController()
    this.#active.set(job.jobId, { controller, delivery })
    const executionSignal = AbortSignal.any([signal, controller.signal])
    try {
      const result = await this.deps.runtimes.callEvent(delivery.subscriber, delivery.message, job.jobId, executionSignal)
      if (executionSignal.aborted) throw new SubappEventDeliveryCancelled()
      if (!result.ok) throw new Error(`互联事件处理失败（${result.code}）。`)
    } finally { this.#active.delete(job.jobId) }
  }

  #valid(delivery: SubappEventDelivery) {
    const route = this.#resolve(delivery.source, delivery.subscriber)
    if (route === undefined || route.subscriber === undefined || route.publishGrantId !== delivery.publishGrantId || route.subscribeGrantId !== delivery.subscribeGrantId ||
        eventEpoch(route.publisher) !== delivery.publisherEpoch || eventEpoch(route.subscriber) !== delivery.subscriberEpoch) return undefined
    return route.declaration?.background
  }

  #participant(id: string | SubappAppCallerTarget): Participant | undefined {
    const installationId = typeof id === "string" ? id : id.installationId
    if (this.#closing || !this.deps.available(installationId)) return undefined
    const current = this.#ready.get(installationId)
    return current !== undefined && (typeof id === "string" || sameAppCaller(id, appCallerTarget(current.installation))) ? current : undefined
  }

  #subscription(publisher: Participant, subscriber: Participant, topic: SubappEventTopic) {
    if (publisher === subscriber) return undefined
    return subscriber.events.subscriptions?.find(entry => entry.packageId === publisher.installation.packageId && sameTopic(entry, topic))
  }

  #grant(publisher: Participant, name: string, apiVersion: number, action: "publish" | "subscribe", caller?: SubappAppCallerTarget): string | undefined {
    const grant = appMethodGrant(publisher.installation, grantKey({ name, apiVersion }, action), caller)
    return grant === undefined || this.#revoking.has(grant) ? undefined : grant
  }

  #resolve(source: SubappEventSource, caller: SubappEventSubscriber): Route | undefined {
    const publisher = this.#participant(source.publisher)
    if (publisher === undefined || !publisher.events.publishes?.some(item => sameTopic(item, source))) return undefined
    const publishGrantId = this.#grant(publisher, source.name, source.apiVersion, "publish")
    if (caller === "host") {
      const subscribeGrantId = this.#grant(publisher, source.name, source.apiVersion, "subscribe")
      return publishGrantId === undefined || subscribeGrantId === undefined ? undefined : { publisher, publishGrantId, subscribeGrantId }
    }
    const subscriber = this.#participant(caller)
    if (subscriber === undefined) return undefined
    const declaration = this.#subscription(publisher, subscriber, source)
    if (declaration === undefined || (declaration.background !== undefined && !subscriber.installation.grant.capabilities.includes("storage.records"))) return undefined
    const subscribeGrantId = this.#grant(publisher, source.name, source.apiVersion, "subscribe", caller)
    return publishGrantId === undefined || subscribeGrantId === undefined ? undefined : { publisher, subscriber, declaration, publishGrantId, subscribeGrantId }
  }

  #abort(matches: MatchDelivery): void {
    for (const { controller, delivery } of this.#active.values()) if (matches(delivery)) controller.abort()
  }

  #disconnect(matches: (subscription: LiveSubscription) => boolean): void {
    for (const [owner, subscriptions] of this.#live) for (const [id, entry] of subscriptions) {
      if (!matches(entry)) continue
      this.#removeLive(owner, id)
      this.#send(entry)
    }
  }

  #send(entry: LiveSubscription, message?: SubappEventMessage): boolean {
    try { entry.send(message); return true } catch { return false }
  }

  #removeLive(owner: number, id: string): void {
    const entries = this.#live.get(owner)
    entries?.delete(id)
    if (entries?.size === 0) this.#live.delete(owner)
  }
}

/** 本地与 utilityProcess 事件总线共享的公开接口。 */
export type SubappEventBusApi = {
  resume(installation: StoredInstallation): Promise<void>
  suspend(installationId: string): Promise<void>
  close(): Promise<void>
  listAccess(installationId: string): Promise<readonly SubappEventAccessEntry[]>
  setAccess(access: SubappEventAccess, approve: false | ((entry: SubappEventAccessEntry) => Promise<boolean>)): Promise<boolean>
  listSources(caller: SubappEventSubscriber): Promise<readonly SubappEventSource[]>
  subscribe(owner: number, id: unknown, source: unknown, subscriber: SubappEventSubscriber, send: LiveSubscription["send"]): Promise<void>
  unsubscribe(owner: number, id: unknown): Promise<void>
  closeDocument(owner: number): Promise<void>
  publish(caller: SubappAppCallerTarget, topic: unknown, payload: unknown, signal?: AbortSignal, transaction?: { conditions: unknown; actions: unknown; whenAuthorized: unknown }): Promise<SubappEventTransactionResult>
  kick(): void
  canDelete(job: SubappJob): Promise<boolean>
  canExecute(job: SubappJob): Promise<boolean>
  runJob(job: SubappJob, signal: AbortSignal): Promise<void>
}
