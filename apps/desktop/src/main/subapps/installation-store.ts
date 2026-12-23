import { randomUUID } from "node:crypto"
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"

import type { SubappAppCallerIdentity, SubappAppCallerTarget, SubappGrant, SubappInstallation, SubappInstallationState } from "@pi/shared-types"

import { isSubappDisplayName, SubappPackageError } from "./package-store.ts"
import { withInheritedHostPermissions } from "./host-permissions.ts"

const installationIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/

export interface StoredInstallation extends SubappInstallation {
  /** Workspace-relative editable source path; null means no exact path was captured; absent means a legacy record. */
  sourceDirectory?: string | null
  hostAppAccess?: { packageHash: string; methods: readonly string[] }
  packageActivation?: string
  eventEpoch?: string
  appMethodGrants?: readonly { method: string; caller?: SubappAppCallerTarget; grantId: string }[]
  /** 主对话 Agent 的授权与 SubApp 调用方分开保存；升级或回滚时同样清空。 */
  agentAppGrants?: readonly { packageHash: string; method: string; grantId: string }[]
  rollback?: { packageVersion: string; packageHash: string; grant?: SubappGrant }
  upgrade?: { phase: "stopping" | "prepared" | "starting" | "recovery"; wasReady: boolean; schemaVersion: number; storageMarkerVersion: number; targetSchemaVersion?: number }
}

export const appCallerTarget = (installation: StoredInstallation): SubappAppCallerTarget => ({
  installationId: installation.installationId,
  packageHash: installation.packageHash,
  packageActivation: installation.packageActivation ?? installation.packageHash,
})

/** Agent 身份只与 Agent 身份相等；undefined 表示主窗口。 */
export const sameAppCaller = (left?: SubappAppCallerIdentity, right?: SubappAppCallerIdentity): boolean => {
  if (left === "agent" || right === "agent") return left === "agent" && right === "agent"
  return left?.installationId === right?.installationId && left?.packageHash === right?.packageHash && left?.packageActivation === right?.packageActivation
}

/** 调用方所属的安装实例；主窗口与 Agent 都不属于任何安装实例。 */
export const appCallerInstallationId = (caller?: SubappAppCallerIdentity): string | undefined =>
  caller === undefined || caller === "agent" ? undefined : caller.installationId

export const appMethodGrant = (installation: StoredInstallation, method: string, caller?: SubappAppCallerIdentity): string | undefined => {
  if (caller === "agent")
    return installation.agentAppGrants?.find(grant => grant.packageHash === installation.packageHash && grant.method === method)?.grantId
  return installation.appMethodGrants?.find(grant => grant.method === method && sameAppCaller(grant.caller, caller))?.grantId ??
    (caller === undefined && installation.hostAppAccess?.packageHash === installation.packageHash && installation.hostAppAccess.methods.includes(method)
      ? `${installation.packageHash}:${method}`
      : undefined)
}

const transitions: Readonly<Record<SubappInstallationState, readonly SubappInstallationState[]>> = {
  candidate: ["confirmed"],
  confirmed: ["installed"],
  installed: ["starting", "failed", "disabled", "removing"],
  starting: ["ready", "failed", "disabled"],
  ready: ["disabled", "failed", "upgrading", "removing"],
  disabled: ["starting", "failed", "upgrading", "removing"],
  failed: ["starting", "disabled", "removing"],
  upgrading: ["ready", "failed", "disabled"],
  removing: [],
}

/**
 * 安装实例状态与 package 版本引用分开存放。删除 / 升级 installation metadata 不会修改
 * `subapps/packages/` 下的不可变 package；删除数据由 Storage Broker 生命周期单独处理。
 */
export class SubappInstallationStore {
  readonly #root: string

  constructor(dataRoot: string) {
    this.#root = path.join(path.resolve(dataRoot), "subapps", "installations")
  }

  async create(input: {
    installationId?: string
    packageId: string
    displayName?: string
    packageVersion: string
    packageHash: string
    grant: SubappGrant
    sourceDirectory?: string | null
    now?: number
  }): Promise<StoredInstallation> {
    const installationId = input.installationId ?? randomUUID()
    assertInstallationId(installationId)
    if (input.grant.installationId !== installationId) throw new SubappPackageError("grant 必须绑定安装实例。")
    const now = input.now ?? Date.now()
    const installation: StoredInstallation = {
      installationId,
      packageId: input.packageId,
      ...(input.displayName === undefined ? {} : { displayName: input.displayName }),
      packageVersion: input.packageVersion,
      packageHash: input.packageHash,
      state: "installed",
      createdAt: now,
      updatedAt: now,
      grant: input.grant,
      ...(input.sourceDirectory === undefined ? {} : { sourceDirectory: input.sourceDirectory }),
    }
    const target = this.#metadataFile(installationId)
    await mkdir(path.dirname(target), { recursive: true })
    const existing = await this.get(installationId)
    if (existing !== undefined) throw new SubappPackageError("installationId 已存在。")
    await writeAtomic(target, installation)
    return installation
  }

  async get(installationId: string): Promise<StoredInstallation | undefined> {
    assertInstallationId(installationId)
    return await readFile(this.#metadataFile(installationId), "utf8")
      .then(value => withInheritedHostPermissions(JSON.parse(value) as StoredInstallation))
      .catch(error => (isMissing(error) ? undefined : Promise.reject(error)))
  }

  async list(): Promise<readonly StoredInstallation[]> {
    const directories = await readdir(this.#root, { withFileTypes: true }).catch(error => (isMissing(error) ? [] : Promise.reject(error)))
    const values = await Promise.all(directories.filter(entry => entry.isDirectory()).map(async entry => await this.get(entry.name)))
    return values.filter((value): value is StoredInstallation => value !== undefined).sort((left, right) => left.createdAt - right.createdAt)
  }

  async transition(installationId: string, state: SubappInstallationState, now: number = Date.now()): Promise<StoredInstallation> {
    const current = await this.#required(installationId)
    if (!transitions[current.state].includes(state))
      throw new SubappPackageError(`不允许 installation 从 ${current.state} 转为 ${state}。`)
    const next = { ...current, state, updatedAt: now }
    await writeAtomic(this.#metadataFile(installationId), next)
    return next
  }

  /** 显示名称属于安装实例元数据，不修改已签名的应用包。 */
  async rename(installationId: string, name: string, now: number = Date.now()): Promise<StoredInstallation> {
    const displayName = name.trim()
    if (!isSubappDisplayName(displayName)) throw new SubappPackageError("应用名称须为 1 到 80 个字符，且不能包含控制字符。")
    const current = await this.#required(installationId)
    const next = { ...current, displayName, updatedAt: now }
    await writeAtomic(this.#metadataFile(installationId), next)
    return next
  }

  async setAiModel(installationId: string, modelId: string | undefined, now: number = Date.now()): Promise<StoredInstallation> {
    const current = await this.#required(installationId)
    const next = { ...current, aiModelId: modelId, updatedAt: now }
    await writeAtomic(this.#metadataFile(installationId), next)
    return next
  }

  /** grant 只能由 Host 更新；运行时请求携带的 capability / scope 永不可信。 */
  async updateGrant(installationId: string, grant: SubappGrant, now: number = Date.now()): Promise<StoredInstallation> {
    const current = await this.#required(installationId)
    if (grant.installationId !== installationId || grant.packageId !== current.packageId || grant.packageVersion !== current.packageVersion)
      throw new SubappPackageError("更新 grant 与 installation package 引用不一致。")
    const next = { ...current, grant, updatedAt: now }
    await writeAtomic(this.#metadataFile(installationId), next)
    return next
  }

  async setAppMethodAccess(installationId: string, packageHash: string, method: string, granted: boolean, caller?: SubappAppCallerIdentity): Promise<void> {
    const current = await this.#required(installationId)
    if (current.packageHash !== packageHash || current.upgrade !== undefined || current.state !== "ready")
      throw new SubappPackageError("应用已变更，请刷新公开方法后重试。")
    if ((appMethodGrant(current, method, caller) !== undefined) === granted) return
    if (caller === "agent") {
      const agentAppGrants = (current.agentAppGrants ?? []).filter(grant => grant.method !== method)
      if (granted) agentAppGrants.push({ packageHash, method, grantId: randomUUID() })
      await writeAtomic(this.#metadataFile(installationId), { ...current, agentAppGrants })
      return
    }
    const appMethodGrants = (current.appMethodGrants ?? []).filter(grant => grant.method !== method || grant.caller?.installationId !== caller?.installationId)
    if (granted) appMethodGrants.push({ method, caller, grantId: randomUUID() })
    const hostAppAccess = caller !== undefined || current.hostAppAccess === undefined ? current.hostAppAccess :
      { ...current.hostAppAccess, methods: current.hostAppAccess.methods.filter(name => name !== method) }
    await writeAtomic(this.#metadataFile(installationId), { ...current, appMethodGrants, hostAppAccess })
  }

  async rotateEventEpoch(installationId: string): Promise<void> {
    const current = await this.#required(installationId)
    await writeAtomic(this.#metadataFile(installationId), { ...current, eventEpoch: randomUUID() })
  }

  /** 在停止旧 Runtime 之前记录意图，重启后可以恢复原来的运行状态。 */
  async prepareUpgrade(installationId: string, schemaVersion: number, storageMarkerVersion: number, now: number = Date.now(), targetSchemaVersion?: number): Promise<StoredInstallation> {
    const current = await this.#required(installationId)
    if ((current.state !== "ready" && current.state !== "disabled") || current.upgrade !== undefined || !Number.isInteger(schemaVersion) || schemaVersion < 0
      || !Number.isInteger(storageMarkerVersion) || storageMarkerVersion < 0 || storageMarkerVersion > schemaVersion || (targetSchemaVersion !== undefined && (!Number.isSafeInteger(targetSchemaVersion) || targetSchemaVersion <= schemaVersion)))
      throw new SubappPackageError("当前 installation 不允许开始升级。")
    const prepared: StoredInstallation = { ...current, upgrade: { phase: "stopping", wasReady: current.state === "ready", schemaVersion, storageMarkerVersion, ...(targetSchemaVersion === undefined ? {} : { targetSchemaVersion }) }, updatedAt: now }
    await writeAtomic(this.#metadataFile(installationId), prepared)
    return prepared
  }

  async beginUpgrade(installationId: string, next: { packageVersion: string; packageHash: string; grant?: SubappGrant }, now: number = Date.now()): Promise<StoredInstallation> {
    const current = await this.#required(installationId)
    if (!transitions[current.state].includes("upgrading")) throw new SubappPackageError("当前 installation 不允许升级。")
    if (current.upgrade !== undefined && current.upgrade.phase !== "stopping") throw new SubappPackageError("Subapp 升级状态无效。")
    const grant = next.grant ?? { ...current.grant, packageVersion: next.packageVersion }
    if (grant.installationId !== installationId || grant.packageId !== current.packageId || grant.packageVersion !== next.packageVersion)
      throw new SubappPackageError("升级 grant 与目标 package 不一致。")
    const upgraded: StoredInstallation = {
      ...current,
      packageVersion: next.packageVersion,
      packageHash: next.packageHash,
      hostAppAccess: undefined,
      appMethodGrants: undefined,
      agentAppGrants: undefined,
      packageActivation: randomUUID(),
      rollback: { packageVersion: current.packageVersion, packageHash: current.packageHash, grant: current.grant },
      grant,
      ...(current.upgrade === undefined ? {} : { upgrade: { ...current.upgrade, phase: "prepared" } }),
      state: "upgrading",
      updatedAt: now,
    }
    await writeAtomic(this.#metadataFile(installationId), upgraded)
    return upgraded
  }

  async rollback(installationId: string, now: number = Date.now(), state: "ready" | "disabled" = "ready"): Promise<StoredInstallation> {
    const current = await this.#required(installationId)
    if (current.rollback === undefined || (current.state !== "upgrading" && current.state !== "failed" && current.state !== "disabled"))
      throw new SubappPackageError("当前 installation 没有可用的回滚版本。")
    const restored: StoredInstallation = {
      ...current,
      packageVersion: current.rollback.packageVersion,
      packageHash: current.rollback.packageHash,
      hostAppAccess: undefined,
      appMethodGrants: undefined,
      agentAppGrants: undefined,
      packageActivation: randomUUID(),
      rollback: undefined,
      upgrade: undefined,
      recovery: undefined,
      grant: current.rollback.grant ?? { ...current.grant, packageVersion: current.rollback.packageVersion },
      state,
      updatedAt: now,
    }
    await writeAtomic(this.#metadataFile(installationId), restored)
    return restored
  }

  /** 仅适用于新 package 尚未切换的 stopping 阶段。 */
  async cancelPreparedUpgrade(installationId: string, now: number = Date.now()): Promise<StoredInstallation> {
    const current = await this.#required(installationId)
    if (current.upgrade?.phase !== "stopping") throw new SubappPackageError("当前升级不能直接取消。")
    const restored: StoredInstallation = { ...current, state: "disabled", upgrade: undefined, recovery: undefined, updatedAt: now }
    await writeAtomic(this.#metadataFile(installationId), restored)
    return restored
  }

  /** 必须在启动新代码之前持久化；此后不能假定旧代码可读取当前数据。 */
  async startUpgrade(installationId: string, now: number = Date.now()): Promise<StoredInstallation> {
    const current = await this.#required(installationId)
    if (current.upgrade === undefined || !["prepared", "recovery"].includes(current.upgrade.phase) || (current.state !== "disabled" && current.state !== "failed"))
      throw new SubappPackageError("当前升级不能启动。")
    if (current.upgrade.phase === "recovery" && current.recovery?.retryAllowed !== true) throw new SubappPackageError("当前升级需要先修复数据或安装包。")
    const starting: StoredInstallation = { ...current, upgrade: { ...current.upgrade, phase: "starting" }, recovery: undefined, updatedAt: now }
    await writeAtomic(this.#metadataFile(installationId), starting)
    return starting
  }

  async finishUpgrade(installationId: string, now: number = Date.now()): Promise<StoredInstallation> {
    const current = await this.#required(installationId)
    if (current.upgrade?.phase !== "starting" || current.state !== "ready") throw new SubappPackageError("当前升级尚未成功启动。")
    const completed: StoredInstallation = { ...current, upgrade: undefined, rollback: undefined, recovery: undefined, updatedAt: now }
    await writeAtomic(this.#metadataFile(installationId), completed)
    return completed
  }

  async requireUpgradeRecovery(installationId: string, retryAllowed: boolean, now: number = Date.now()): Promise<StoredInstallation> {
    const current = await this.#required(installationId)
    if (current.upgrade === undefined || current.state !== "failed") throw new SubappPackageError("当前 installation 不能进入升级恢复状态。")
    const message = retryAllowed
      ? "升级中断，新版本可能已修改数据。数据没有回滚；可检查数据后重试当前版本。"
      : "升级中断，无法确认安装包或数据兼容性。请先恢复或修复应用数据。"
    const failed: StoredInstallation = { ...current, upgrade: { ...current.upgrade, phase: "recovery" }, recovery: { kind: "upgrade", message, retryAllowed }, updatedAt: now }
    await writeAtomic(this.#metadataFile(installationId), failed)
    return failed
  }

  /** 旧版本没有记录执行阶段，不能判断新代码是否已经修改数据。 */
  async requireLegacyUpgradeRecovery(installationId: string, now: number = Date.now()): Promise<StoredInstallation> {
    const current = await this.#required(installationId)
    if (current.state !== "upgrading" || current.upgrade !== undefined) throw new SubappPackageError("当前 installation 不是旧版升级状态。")
    const failed: StoredInstallation = {
      ...current,
      state: "failed",
      recovery: { kind: "upgrade", retryAllowed: false, message: "旧版升级中断，无法确定新版本是否已修改数据。请先备份并检查应用数据与安装包。" },
      updatedAt: now,
    }
    await writeAtomic(this.#metadataFile(installationId), failed)
    return failed
  }

  async removeMetadata(installationId: string): Promise<void> {
    assertInstallationId(installationId)
    await rm(path.dirname(this.#metadataFile(installationId)), { recursive: true, force: true })
  }

  async setSourceDirectory(installationId: string, sourceDirectory: string | null): Promise<StoredInstallation> {
    const current = await this.#required(installationId)
    const updated = { ...current, sourceDirectory, updatedAt: Date.now() }
    await writeAtomic(this.#metadataFile(installationId), updated)
    return updated
  }

  async #required(installationId: string): Promise<StoredInstallation> {
    const installation = await this.get(installationId)
    if (installation === undefined) throw new SubappPackageError("installation 不存在。")
    return installation
  }

  #metadataFile(installationId: string): string {
    return path.join(this.#root, installationId, "installation.json")
  }
}

const assertInstallationId = (installationId: string): void => {
  if (!installationIdPattern.test(installationId)) throw new SubappPackageError("installationId 格式无效。")
}

const writeAtomic = async (target: string, value: unknown): Promise<void> => {
  const temporary = `${target}.${randomUUID()}.tmp`
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8")
  await rename(temporary, target)
}

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT"
