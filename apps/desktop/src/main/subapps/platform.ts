import { createHmac, randomBytes } from "node:crypto"
import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import path from "node:path"

import { session, shell, type BrowserWindow } from "electron"
import type { SubappCapabilityName, SubappDiagnosticEvent, SubappDiagnosticKind, SubappInstallCandidate, SubappInstallReview, SubappInstallation, SubappJobSummary, SubappPackageManifest, SubappPackageSignature, SubappUpgradeConfirmation } from "@pi/shared-types"

import { SubappAppRpc } from "./app-rpc.ts"
import type { SubappEventBusApi } from "./event-bus.ts"
import { findSharedCapabilities } from "../../capabilities/registry.ts"
import { runSubappRuntimeDiagnostic, type SubappRuntimeDiagnosticAiFixture, type SubappRuntimeDiagnosticCase, type SubappRuntimeDiagnosticNetworkFixture, type SubappRuntimeDiagnosticResult, type SubappRuntimeDiagnosticUiStep } from "./electron-runtime-adapter.ts"
import type { SubappInstallationStore } from "./installation-store.ts"
import type { StoredInstallation } from "./installation-store.ts"
import { createReviewedGrant, inheritedCapabilities, type SubappInstaller } from "./installer.ts"
import { createSubappPackageBuilder } from "./package-builder-service.ts"
import type { SubappPackageBuilderApi } from "./package-builder.ts"
import type { SubappInstallCandidateStore } from "./package-store.ts"
import { SubappPackageError } from "./package-store.ts"
import type { SubappRuntimeManager } from "./runtime-manager.ts"
import type { SubappSdkBrokerDispatcher } from "./sdk-dispatcher.ts"
import type { SubappAiSessionManagerApi } from "./ai-session-manager.ts"
import type { SubappAiModels } from "./ai-models.ts"
import type { SubappExtensionRegistry } from "./extension-registry.ts"
import type { SubappJobSchedulerApi } from "./job-scheduler.ts"
import type { SubappJobResourceGovernor } from "./job-resource-governor.ts"
import type { SubappDiagnostics } from "./diagnostics.ts"
import type { SubappStorageMigrations } from "./storage-migrations.ts"
import { SubappStorageUpgrade } from "./storage-upgrade.ts"
import { migrationCapabilities, migrationSteps } from "./migration-plan.ts"
import { assertSubappUpgradeCompatibility } from "./upgrade-compatibility.ts"
import type { SubappPackageTrustStore } from "./package-trust.ts"
import { openSubappPlatform, type OpenSubappPlatformInput } from "./platform-bootstrap.ts"
import { compareSemver, findWorkspaceSubappSources, isDiagnosticSource, resolvePackage, resolveWorkspaceSubappSource, sourceDirectoryInWorkspace, subappWorkspaceBounds } from "./platform-helpers.ts"
import { HOST_INHERITED_CAPABILITIES } from "./host-permissions.ts"

/** M1 主进程装配：package 引用校验 → installation lifecycle → sandboxed runtime。 */
export class SubappPlatform {
  readonly installations: SubappInstallationStore
  readonly runtimes: SubappRuntimeManager
  readonly eventBus: SubappEventBusApi
  readonly appRpc: SubappAppRpc
  readonly #builder: SubappPackageBuilderApi
  readonly #packageWorker: string | undefined
  readonly #buildWorker: string
  readonly #aiRunnerConfigured: () => boolean
  readonly #aiModels: SubappAiModels
  readonly #prepareLocalBuild?: () => Promise<{ sign: (hash: string) => SubappPackageSignature; trust: SubappPackageTrustStore }>
  readonly #rotateLocalSigning?: () => Promise<void>
  readonly #loadPackageTrust: () => Promise<SubappPackageTrustStore>
  readonly #candidates: SubappInstallCandidateStore
  readonly #reviewSecret = randomBytes(32)
  readonly #installer: SubappInstaller
  readonly #sdk: SubappSdkBrokerDispatcher
  readonly aiSessions: SubappAiSessionManagerApi
  readonly #extensions: SubappExtensionRegistry
  #host: BrowserWindow
  readonly #rebindRuntimeHost?: (host: BrowserWindow) => void
  readonly #closeSubappBrowser?: (installationId: string) => void
  readonly #preload: string
  readonly #hostVersion: string
  readonly #dataRoot: string
  readonly #workspaceRoot: string
  readonly #candidateSourceDirectories = new Map<string, string | null>()
  readonly jobs: SubappJobSchedulerApi
  readonly jobResources: SubappJobResourceGovernor
  readonly diagnostics: SubappDiagnostics
  readonly migrations: SubappStorageMigrations
  readonly #storageUpgrade: SubappStorageUpgrade
  #visibleInstallationId: string | undefined
  #requestedInstallationId: string | undefined
  #uiGeneration = 0
  #uiOperation: Promise<void> = Promise.resolve()
  #sidebarCollapsed = false
  #browserInstallationId: string | undefined
  #resizeListener: (() => void) | undefined
  readonly #uninstalling = new Set<string>()
  readonly #installationOperations = new Map<string, Promise<void>>()
  readonly #crashedInstallations = new Set<string>()
  readonly #restoreStarts = new Map<string, Promise<void>>()
  #restoreTask: Promise<void> | undefined
  #closing = false
  #restoring = false

  constructor(input: { host: BrowserWindow; rebindRuntimeHost?: (host: BrowserWindow) => void; closeSubappBrowser?: (installationId: string) => void; preload: string; hostVersion: string; dataRoot: string; workspaceRoot: string; buildWorker: string; packageWorker?: string; aiRunnerConfigured: () => boolean; aiModels: SubappAiModels; prepareLocalBuild?: () => Promise<{ sign: (hash: string) => SubappPackageSignature; trust: SubappPackageTrustStore }>; rotateLocalSigning?: () => Promise<void>; loadPackageTrust: () => Promise<SubappPackageTrustStore>; installations: SubappInstallationStore; runtimes: SubappRuntimeManager; eventBus: SubappEventBusApi; builder: SubappPackageBuilderApi; candidates: SubappInstallCandidateStore; installer: SubappInstaller; sdk: SubappSdkBrokerDispatcher; aiSessions: SubappAiSessionManagerApi; extensions: SubappExtensionRegistry; jobs: SubappJobSchedulerApi; jobResources: SubappJobResourceGovernor; diagnostics: SubappDiagnostics; migrations: SubappStorageMigrations }) {
    this.#host = input.host
    this.#rebindRuntimeHost = input.rebindRuntimeHost
    this.#closeSubappBrowser = input.closeSubappBrowser
    this.#preload = input.preload
    this.#hostVersion = input.hostVersion
    this.#dataRoot = input.dataRoot
    this.#workspaceRoot = input.workspaceRoot
    this.installations = input.installations
    this.runtimes = input.runtimes
    this.eventBus = input.eventBus
    this.#builder = input.builder
    this.#buildWorker = input.buildWorker
    this.#packageWorker = input.packageWorker
    this.#aiRunnerConfigured = input.aiRunnerConfigured
    this.#aiModels = input.aiModels
    this.#prepareLocalBuild = input.prepareLocalBuild
    this.#rotateLocalSigning = input.rotateLocalSigning
    this.#loadPackageTrust = input.loadPackageTrust
    this.#candidates = input.candidates
    this.#installer = input.installer
    this.#sdk = input.sdk
    this.aiSessions = input.aiSessions
    this.#extensions = input.extensions
    this.jobs = input.jobs
    this.jobResources = input.jobResources
    this.diagnostics = input.diagnostics
    this.appRpc = new SubappAppRpc({
      installations: input.installations, runtimes: input.runtimes, jobs: input.jobs, diagnostics: input.diagnostics,
      available: id => !this.#closing && !this.#restoring && !this.#crashedInstallations.has(id),
      serialize: (id, operation) => this.#withInstallationOperation(id, operation),
      onAccessChanged: async () => { await this.#extensions.refreshAgentTools() },
    })
    this.migrations = input.migrations
    this.#storageUpgrade = new SubappStorageUpgrade(input.dataRoot, input.migrations)
    this.#resizeListener = () => {
      if (this.#visibleInstallationId === undefined) return
      void this.runtimes.resizeUi(this.#visibleInstallationId, subappWorkspaceBounds(this.#host, this.#sidebarCollapsed, this.#browserInstallationId === this.#visibleInstallationId)).catch(error => {
        console.error("[subapp] 调整工作区尺寸失败", error)
      })
    }
    this.#host.on("resize", this.#resizeListener)
  }

  static async open(input: OpenSubappPlatformInput): Promise<SubappPlatform> {
    return await openSubappPlatform(input)
  }

  /** 权限扩大必须重新确认，数据变化只使用 Host 支持的声明式迁移。 */
  async upgradeFromCandidate(input: { installationId: string; candidateId: string; trustedSenderId: number }): Promise<SubappInstallation> {
    return await this.#withInstallationOperation(input.installationId, async () => await this.#upgradeFromCandidate(input))
  }

  async confirmUpgrade(input: SubappUpgradeConfirmation & { trustedSenderId: number }): Promise<SubappInstallation> {
    return await this.#withInstallationOperation(input.installationId, async () => await this.#upgradeFromCandidate(input))
  }

  async #upgradeFromCandidate(input: { installationId: string; candidateId: string; trustedSenderId: number; reviewToken?: string; grantedCapabilities?: readonly SubappCapabilityName[] }): Promise<SubappInstallation> {
    const current = await this.installations.get(input.installationId)
    if (current === undefined) throw new SubappPackageError("installation 不存在。")
    const candidate = this.#candidates.inspect(input.candidateId, input.trustedSenderId)
    const sourceDirectory = this.#candidateSourceDirectories.get(input.candidateId)
    if (candidate.manifest.packageId !== current.packageId) throw new SubappPackageError("升级 candidate packageId 不匹配。")
    if ((current.state !== "ready" && current.state !== "disabled") || current.upgrade !== undefined || current.recovery !== undefined) throw new SubappPackageError("当前安装状态不允许升级。")
    if ((input.reviewToken === undefined) !== (input.grantedCapabilities === undefined)) throw new SubappPackageError("升级审核参数不完整。")
    const currentManifest = (await this.#resolvePackage(current)).manifest
    await this.#resolvePackage({ packageId: candidate.manifest.packageId, packageVersion: candidate.manifest.packageVersion, packageHash: candidate.packageHash })
    const schema = await this.migrations.version(current.installationId)
    if (input.reviewToken !== undefined && input.reviewToken !== this.#upgradeReviewToken(candidate, current, schema)) throw new SubappPackageError("安装状态、授权或数据版本已改变，请重新审核升级。")
    assertSubappUpgradeCompatibility({ current: currentManifest, next: candidate.manifest, hostVersion: this.#hostVersion, currentStorageSchemaVersion: schema })
    const currentSchema = Math.max(schema, currentManifest.storageSchemaVersion ?? 0)
    const nextSchema = candidate.manifest.storageSchemaVersion ?? currentSchema
    if (nextSchema < currentSchema) throw new SubappPackageError("升级 package 的 storage schema 不能低于当前版本。")
    if (nextSchema === currentSchema && JSON.stringify(currentManifest.recordModels ?? []) !== JSON.stringify(candidate.manifest.recordModels ?? [])) throw new SubappPackageError("记录模型变化必须提高 schema 版本并声明迁移。")
    let steps: ReturnType<typeof migrationSteps> = []
    if (nextSchema > currentSchema) {
      try { steps = migrationSteps(candidate.manifest.storageMigrations ?? [], currentSchema, nextSchema) }
      catch (error) { throw new SubappPackageError(error instanceof Error ? error.message : "缺少数据迁移。") }
    }
    if (input.reviewToken === undefined) {
      if (nextSchema > currentSchema) throw new SubappPackageError("数据迁移需要用户审核并确认升级。")
      if (currentManifest.formatVersion !== 1 && candidate.manifest.formatVersion === 1)
        throw new SubappPackageError("升级会允许 UI 直接写入存储，需要用户重新确认。")
      const previousRequests = new Map(currentManifest.capabilities.map(capability => [capability.name, capability]))
      for (const requested of candidate.manifest.capabilities) {
        if (requested.name === "network.fetch" || requested.name === "network.directFetch") continue
        const previous = previousRequests.get(requested.name)
        if (previous === undefined || (requested.scopes ?? []).some(scope => !(previous.scopes ?? []).includes(scope)))
          throw new SubappPackageError("升级新增或扩大了权限，需要用户重新确认。")
        if (requested.required && !current.grant.capabilities.includes(requested.name))
          throw new SubappPackageError("升级需要尚未授予的权限，需要用户重新确认。")
      }
    }
    const requests = new Map(candidate.manifest.capabilities.map(capability => [capability.name, capability]))
    const grant = input.reviewToken !== undefined && input.grantedCapabilities !== undefined
      ? createReviewedGrant(candidate.manifest, current.installationId, input.grantedCapabilities)
      : {
      ...current.grant,
      packageVersion: candidate.manifest.packageVersion,
      capabilities: current.grant.capabilities.filter(capability => requests.has(capability)),
      scopedCapabilities: current.grant.scopedCapabilities
        .filter(capability => requests.has(capability.name))
        .map(capability => ({ ...capability, scopes: capability.scopes.filter(scope => (requests.get(capability.name)?.scopes ?? []).includes(scope)) })),
      }
    if (nextSchema > currentSchema) {
      const required = new Set(migrationCapabilities(steps))
      if ((candidate.manifest.recordModels?.length ?? 0) > 0) required.add("storage.records")
      for (const capability of required) if (!grant.capabilities.includes(capability)) throw new SubappPackageError(`数据迁移需要授予 ${capability}。`)
      if (required.size === 0 && !grant.capabilities.some(capability => capability === "storage.records" || capability === "storage.kv")) throw new SubappPackageError("数据迁移需要授予存储能力。")
    }
    // 候选只能被一个安装操作使用；完成全部校验后，在停止 Runtime 前同步消费。
    this.#candidates.consume(input.candidateId, input.trustedSenderId)
    this.#candidateSourceDirectories.delete(input.candidateId)
    await this.#storageUpgrade.complete(current.installationId, currentSchema)
    await this.installations.prepareUpgrade(current.installationId, currentSchema, schema, Date.now(), nextSchema > currentSchema ? nextSchema : undefined)
    try {
      const wasVisible = this.#visibleInstallationId === current.installationId
      this.closeUi(current.installationId)
      if (wasVisible && !this.#host.isDestroyed()) this.#host.webContents.send("pi:subapps:ui-closed", current.installationId)
      await this.eventBus.suspend(current.installationId)
      await this.appRpc.suspend(current.installationId)
      await this.jobs.suspendInstallation(current.installationId)
      await this.runtimes.disable(current.installationId)
      await this.installations.beginUpgrade(current.installationId, { packageVersion: candidate.manifest.packageVersion, packageHash: candidate.packageHash, grant })
      await this.runtimes.disable(current.installationId)
      if (nextSchema > currentSchema) {
        await this.#sdk.closeInstallation(current.installationId)
        await this.#storageUpgrade.apply({ installationId: current.installationId, from: currentSchema, to: nextSchema, markerVersion: schema, steps, models: candidate.manifest.recordModels ?? [] })
      }
      await this.installations.startUpgrade(current.installationId)
      await this.#startInstallation(current.installationId, { deferJobs: true })
      const completed = await this.installations.finishUpgrade(current.installationId)
      if (sourceDirectory !== undefined) await this.installations.setSourceDirectory(current.installationId, sourceDirectory)
      await this.#storageUpgrade.complete(current.installationId, nextSchema).catch(error => console.error("[subapp] 清理已完成迁移快照失败", error))
      await this.#resumeJobs(current.installationId)
      return (await this.installations.get(current.installationId)) ?? completed
    } catch (error) {
      await this.#settleUpgradeFailure(current.installationId)
      throw error
    }
  }

  async enqueueJob(installationId: string, input: Record<string, unknown> = {}) {
    return await this.#withInstallationOperation(installationId, async () => {
      const installation = await this.installations.get(installationId)
      if (installation?.state !== "ready") throw new SubappPackageError("仅 ready 的 Subapp 可以创建后台 Job。")
      return await this.jobs.enqueue({ installationId, trigger: "manual", input })
    })
  }

  async buildInstallCandidate(input: { manifest?: SubappPackageManifest; source: string; sourceBoundary?: string; trustedSenderId: number }): Promise<SubappInstallCandidate> {
    const local = await this.#prepareLocalBuild?.()
    const ownBuilder = local !== undefined
    const builder = local === undefined ? this.#builder : createSubappPackageBuilder({
      dataRoot: this.#dataRoot, worker: this.#buildWorker, sign: local.sign, trust: local.trust, executable: process.execPath,
      ...(this.#packageWorker === undefined ? {} : { workerPath: this.#packageWorker }),
    })
    try {
      const published = await builder.buildAndPublish(input.manifest, input.source, {
        sourceBoundary: input.sourceBoundary,
        validateManifest: manifest => {
          if (manifest.minimumHostVersion !== undefined && compareSemver(this.#hostVersion, manifest.minimumHostVersion) < 0) throw new SubappPackageError(`当前 Host ${this.#hostVersion} 低于 Subapp 最低版本 ${manifest.minimumHostVersion}。`)
        },
      })
      const candidate = this.#candidates.create({ packageHash: published.packageHash, trust: published.trust, manifest: published.manifest, trustedSenderId: input.trustedSenderId })
      this.#candidateSourceDirectories.set(candidate.candidateId, await sourceDirectoryInWorkspace(this.#workspaceRoot, input.source) ?? null)
      return candidate
    } finally {
      if (ownBuilder) await builder.close().catch(error => console.error("[subapp] 关闭临时包构建器失败", error))
    }
  }

  get aiRunnerConfigured(): boolean { return this.#aiRunnerConfigured() }

  /** 与安装候选使用相同快照、构建和包校验，但不签名、不发布、不创建候选。 */
  async inspectSubapp(input: { source: string; sourceBoundary?: string }): Promise<SubappPackageManifest> {
    return await this.#builder.inspect(undefined, input.source, {
      sourceBoundary: input.sourceBoundary,
      validateManifest: manifest => {
        if (manifest.minimumHostVersion !== undefined && compareSemver(this.#hostVersion, manifest.minimumHostVersion) < 0) throw new SubappPackageError(`当前 Host ${this.#hostVersion} 低于 Subapp 最低版本 ${manifest.minimumHostVersion}。`)
      },
    })
  }

  /** 启动临时构建产物，可选择使用独立空存储，不创建安装记录。 */
  async diagnoseSubapp(input: { source: string; sourceBoundary?: string; setupCases?: readonly SubappRuntimeDiagnosticCase[]; cases: readonly SubappRuntimeDiagnosticCase[]; uiSteps?: readonly SubappRuntimeDiagnosticUiStep[]; temporaryStorage?: boolean; networkFixtures?: readonly SubappRuntimeDiagnosticNetworkFixture[]; aiFixtures?: readonly SubappRuntimeDiagnosticAiFixture[]; jobInput?: Record<string, unknown>; jobBindings?: SubappRuntimeDiagnosticCase["bindings"] }): Promise<{ packageId: string; runtime: SubappRuntimeDiagnosticResult }> {
    if (this.#closing) throw new SubappPackageError("Host 正在关闭，无法运行 Subapp 诊断。")
    return await this.#builder.inspectRuntime(input.source, {
      sourceBoundary: input.sourceBoundary,
      validateManifest: manifest => {
        if (manifest.minimumHostVersion !== undefined && compareSemver(this.#hostVersion, manifest.minimumHostVersion) < 0) throw new SubappPackageError(`当前 Host ${this.#hostVersion} 低于 Subapp 最低版本 ${manifest.minimumHostVersion}。`)
      },
    }, async (manifest, directory) => {
      if (this.#closing) throw new SubappPackageError("Host 正在关闭，无法运行 Subapp 诊断。")
      const runtime = await runSubappRuntimeDiagnostic({ host: this.#host, preload: this.#preload, manifest, directory, setupCases: input.setupCases, cases: input.cases, uiSteps: input.uiSteps, temporaryStorage: input.temporaryStorage, networkFixtures: input.networkFixtures, aiFixtures: input.aiFixtures, jobInput: input.jobInput, jobBindings: input.jobBindings })
      return { packageId: manifest.packageId, runtime }
    })
  }

  canRotateLocalSigning(): boolean { return this.#rotateLocalSigning !== undefined }
  async rotateLocalSigning(): Promise<void> {
    if (this.#rotateLocalSigning === undefined) throw new SubappPackageError("当前版本未启用本机签名密钥。")
    await this.#rotateLocalSigning()
  }

  async getInstallReview(input: { candidateId: string; trustedSenderId: number }): Promise<SubappInstallReview> {
    const candidate = this.#candidates.inspect(input.candidateId, input.trustedSenderId)
    const installations = await this.installations.list()
    this.#candidates.inspect(input.candidateId, input.trustedSenderId)
    const targets = installations.filter(installation => installation.packageId === candidate.manifest.packageId
      && (installation.state === "ready" || installation.state === "disabled") && installation.upgrade === undefined && installation.recovery === undefined)
    const trust = await this.#loadPackageTrust()
    const upgradeTargets = (await Promise.all(targets.map(async installation => {
      try {
        const { manifest } = await resolvePackage(this.#dataRoot, installation, trust)
        const markerVersion = await this.migrations.version(installation.installationId)
        return {
          installation,
          storageSchemaVersion: Math.max(markerVersion, manifest.storageSchemaVersion ?? 0),
          storageWriteAccess: manifest.formatVersion !== 1 ? "service" as const : "ui-and-service" as const,
          reviewToken: this.#upgradeReviewToken(candidate, installation, markerVersion),
        }
      } catch (error) {
        // 不可信或丢失的旧包不能升级，也不能阻止用户安装新的实例。
        if (!(error instanceof SubappPackageError) && (error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error
        console.warn("[subapp] 无法验证升级目标", installation.installationId, error)
        return undefined
      }
    }))).filter(target => target !== undefined)
    this.#candidates.inspect(input.candidateId, input.trustedSenderId)
    const preferred = upgradeTargets.find(target => target.installation.installationId === this.#visibleInstallationId)
      ?? [...upgradeTargets].sort((left, right) => right.installation.updatedAt - left.installation.updatedAt)[0]
    return { candidateId: candidate.candidateId, packageHash: candidate.packageHash, trust: candidate.trust, manifest: candidate.manifest, upgradeTargets, preferredUpgradeTargetId: preferred?.installation.installationId, unavailableUpgradeTargets: targets.length - upgradeTargets.length }
  }

  #upgradeReviewToken(candidate: SubappInstallCandidate, installation: StoredInstallation, markerVersion: number): string {
    return createHmac("sha256", this.#reviewSecret).update(JSON.stringify([candidate.candidateId, candidate.packageHash, candidate.trustedSenderId, installation, markerVersion])).digest("hex")
  }

  async confirmInstall(input: { candidateId: string; trustedSenderId: number; grantedCapabilities?: readonly SubappCapabilityName[] }): Promise<SubappInstallation> {
    const candidate = this.#candidates.inspect(input.candidateId, input.trustedSenderId)
    const sourceDirectory = this.#candidateSourceDirectories.get(input.candidateId)
    await this.#resolvePackage({ packageId: candidate.manifest.packageId, packageVersion: candidate.manifest.packageVersion, packageHash: candidate.packageHash })
    const review = await this.getInstallReview(input)
    const target = review.upgradeTargets.find(item => item.installation.installationId === review.preferredUpgradeTargetId)
    if (target !== undefined) {
      return await this.#upgradeFromCandidate({
        candidateId: input.candidateId,
        trustedSenderId: input.trustedSenderId,
        installationId: target.installation.installationId,
        reviewToken: target.reviewToken,
        grantedCapabilities: inheritedCapabilities(candidate.manifest),
      })
    }
    const installation = await this.#installer.confirm({ candidateId: input.candidateId, trustedSenderId: input.trustedSenderId, sourceDirectory })
    this.#candidateSourceDirectories.delete(input.candidateId)
    await this.#startInstallation(installation.installationId)
    return (await this.installations.get(installation.installationId)) ?? installation
  }

  async findSharedCapabilities(query: string, environment?: string) {
    const root = path.join(path.dirname(this.#buildWorker), "capabilities")
    return await Promise.all(findSharedCapabilities(query, environment).map(async capability => {
      try {
        const types = await readFile(path.join(root, capability.types), "utf8")
        return {
          ...capability, types,
          manifest: { formatVersion: 4, sharedModules: [{ id: capability.id, minimumVersion: capability.version }] },
        }
      } catch { throw new SubappPackageError("共享能力类型产物缺失，请重新构建 WorkPi。") }
    }))
  }

  /** 只由 Host 计算并控制 Subapp UI 的位置；可信主窗口不能指定原始 bounds。 */
  async listInstallations(): Promise<readonly SubappInstallation[]> { return await this.installations.list() }

  async renameInstallation(installationId: string, name: string): Promise<SubappInstallation> {
    return await this.#withInstallationOperation(installationId, async () => await this.installations.rename(installationId, name))
  }
  async setAiModel(installationId: string, modelId: string | undefined): Promise<SubappInstallation> {
    return await this.#withInstallationOperation(installationId, async () => await this.#aiModels.set(installationId, modelId))
  }
  /** 宿主窗口关闭后重建时，重新绑定窗口并停止挂在旧窗口上的 SubApp Runtime。 */
  async rebindHostWindow(next: BrowserWindow): Promise<void> {
    if (this.#host === next) return
    if (this.#resizeListener !== undefined) this.#host.removeListener("resize", this.#resizeListener)
    this.#host = next
    if (this.#resizeListener !== undefined) this.#host.on("resize", this.#resizeListener)
    this.#uiGeneration += 1
    this.#requestedInstallationId = undefined
    const visible = this.#visibleInstallationId
    this.#visibleInstallationId = undefined
    if (visible !== undefined) this.#closeSubappBrowser?.(visible)
    this.#rebindRuntimeHost?.(next)
    await this.runtimes.stopAll()
  }

  /** 供 platform-bootstrap 等类外装配代码使用的内部编排钩子。 */
  isClosing(): boolean { return this.#closing }
  isRestoring(): boolean { return this.#restoring }
  isInstallationBusy(installationId: string): boolean { return this.#installationOperations.has(installationId) }
  isCrashed(installationId: string): boolean { return this.#crashedInstallations.has(installationId) }
  markCrashed(installationId: string): void { this.#crashedInstallations.add(installationId) }
  visibleInstallationId(): string | undefined { return this.#visibleInstallationId }
  hostWindow(): BrowserWindow { return this.#host }
  runInstallationOperation<T>(installationId: string, operation: () => Promise<T>): Promise<T> { return this.#withInstallationOperation(installationId, operation) }

  isUiVisible(installationId: string): boolean {
    return !this.#closing && !this.#host.isDestroyed() && this.#visibleInstallationId === installationId && this.#requestedInstallationId === installationId
  }
  async openUi(installationId: string): Promise<void> {
    const generation = ++this.#uiGeneration
    this.#requestedInstallationId = installationId
    // UI 恢复可能重建 Runtime，必须与停用、撤权和卸载串行，避免旧恢复重新启动已停用的应用。
    const operation = this.#uiOperation.then(async () => await this.#withInstallationOperation(installationId, async () => {
      if (generation !== this.#uiGeneration) return
      const previous = this.#visibleInstallationId
      if (previous !== undefined && previous !== installationId) {
        this.#closeSubappBrowser?.(previous)
        this.runtimes.hideUi(previous)
        this.#visibleInstallationId = undefined
      }
      // 后台恢复尚未轮到该应用时，按用户打开行为优先拉起，避免“已安装但 Runtime 未运行”。
      await this.#startRestoredInstallation(installationId)
      await this.runtimes.showUi(installationId, subappWorkspaceBounds(this.#host, this.#sidebarCollapsed, this.#browserInstallationId === installationId), () => !this.#crashedInstallations.has(installationId))
      if (generation !== this.#uiGeneration) {
        this.runtimes.hideUi(installationId)
        return
      }
      this.#visibleInstallationId = installationId
    }))
    this.#uiOperation = operation.catch(() => {})
    await operation
  }
  async reloadUi(installationId: string): Promise<void> {
    if (this.#visibleInstallationId !== installationId) return
    await this.runtimes.reloadUi(installationId)
  }
  closeUi(installationId: string): void {
    this.#closeSubappBrowser?.(installationId)
    if (this.#browserInstallationId === installationId) this.#browserInstallationId = undefined
    if (this.#requestedInstallationId === installationId) {
      this.#uiGeneration += 1
      this.#requestedInstallationId = undefined
    }
    if (this.#visibleInstallationId === installationId) this.#visibleInstallationId = undefined
    this.runtimes.hideUi(installationId)
  }

  closeActiveUi(): void {
    this.#uiGeneration += 1
    this.#requestedInstallationId = undefined
    if (this.#visibleInstallationId !== undefined) this.closeUi(this.#visibleInstallationId)
  }

  async setWorkspaceSidebarCollapsed(collapsed: boolean): Promise<void> {
    this.#sidebarCollapsed = collapsed
    if (this.#visibleInstallationId === undefined) return
    await this.runtimes.resizeUi(this.#visibleInstallationId, subappWorkspaceBounds(this.#host, collapsed, this.#browserInstallationId === this.#visibleInstallationId))
  }

  async setWorkspaceBrowserVisible(installationId: string, visible: boolean): Promise<void> {
    if (this.#visibleInstallationId !== installationId) return
    this.#browserInstallationId = visible ? installationId : undefined
    await this.runtimes.resizeUi(installationId, subappWorkspaceBounds(this.#host, this.#sidebarCollapsed, visible))
  }

  /** 主窗口管理动作；停掉 UI / Service 并撤销运行时 Tool proxy，保留 installation 以便用户后续显式启用。 */
  async disableInstallation(installationId: string): Promise<void> {
    await this.#withInstallationOperation(installationId, async () => {
      if (await this.installations.get(installationId) === undefined) throw new SubappPackageError("installation 不存在。")
      this.closeUi(installationId)
      await this.eventBus.suspend(installationId)
      await this.appRpc.suspend(installationId)
      await this.jobs.suspendInstallation(installationId)
      await this.runtimes.disable(installationId)
    })
  }

  /** 停止实例并删除其数据、任务和独立登录态；唯一对应的工作区源码移入系统废纸篓。 */
  async uninstallInstallation(installationId: string): Promise<void> {
    await this.#withInstallationOperation(installationId, async () => await this.#uninstallInstallation(installationId))
  }

  async #uninstallInstallation(installationId: string): Promise<void> {
    if (this.#uninstalling.has(installationId)) throw new SubappPackageError("该应用正在卸载。")
    this.#uninstalling.add(installationId)
    try {
      const installation = await this.installations.get(installationId)
      if (installation === undefined) throw new SubappPackageError("installation 不存在。")
      if (!["ready", "disabled", "failed", "installed", "removing"].includes(installation.state)) throw new SubappPackageError("应用正在启动或升级，请稍后再卸载。")
      this.closeUi(installationId)
      await this.eventBus.suspend(installationId)
      await this.appRpc.suspend(installationId)
      await this.jobs.suspendInstallation(installationId)
      if (installation.state !== "removing") {
        await this.runtimes.disable(installationId)
        await this.installations.transition(installationId, "removing")
      }
      await this.jobs.removeInstallation(installationId)
      await this.jobResources.removeInstallation(installationId)
      await this.aiSessions.closeInstallation(installationId)
      await this.#sdk.closeInstallation(installationId)
      const isolatedSession = session.fromPartition(`persist:subapp-${installationId}`)
      await isolatedSession.clearStorageData()
      await isolatedSession.clearCache()
      const browserSession = session.fromPartition(`persist:subapp-browser-${installationId}`)
      await browserSession.clearStorageData()
      await browserSession.clearCache()
      const serviceSession = session.fromPartition(`subapp-rpc-${installationId}`)
      await serviceSession.clearStorageData()
      await serviceSession.clearCache()
      const publicServiceSession = session.fromPartition(`subapp-host-rpc-${installationId}`)
      await publicServiceSession.clearStorageData()
      await publicServiceSession.clearCache()
      const sourceDirectory = await this.#sourceDirectoryForUninstall(installation)
      if (sourceDirectory !== undefined) await shell.trashItem(sourceDirectory)
      await this.installations.removeMetadata(installationId)
      this.#crashedInstallations.delete(installationId)
    } finally {
      this.#uninstalling.delete(installationId)
    }
  }

  async #sourceDirectoryForUninstall(installation: StoredInstallation): Promise<string | undefined> {
    const remaining = (await this.installations.list()).filter(item => item.installationId !== installation.installationId)
    if (installation.sourceDirectory === null) return undefined
    let relative = installation.sourceDirectory
    let source = relative === undefined ? undefined : await resolveWorkspaceSubappSource(this.#workspaceRoot, relative, installation.packageId)
    if (relative === undefined) {
      // Missing provenance is resolved only when one source matches and no same-package install has unknown provenance.
      if (remaining.some(item => item.packageId === installation.packageId && (item.sourceDirectory === undefined || item.sourceDirectory === null))) return undefined
      const matches = await findWorkspaceSubappSources(this.#workspaceRoot, installation.packageId)
      if (matches.length !== 1) return undefined
      const [match] = matches
      if (match === undefined) return undefined
      relative = match
      source = await resolveWorkspaceSubappSource(this.#workspaceRoot, relative, installation.packageId)
    }
    if (source === undefined) return undefined
    if (remaining.some(item => item.sourceDirectory === relative || (item.packageId === installation.packageId && (item.sourceDirectory === undefined || item.sourceDirectory === null)))) return undefined
    return source
  }

  /** Job 运营面板只返回 metadata；不返回 input / progress message / 业务输出。 */
  async listJobs(installationId?: string): Promise<readonly SubappJobSummary[]> {
    return (await this.jobs.list({ installationId })).map(job => ({
      jobId: job.jobId,
      installationId: job.installationId,
      trigger: job.trigger,
      state: job.state,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      ...(job.scheduledAt === undefined ? {} : { scheduledAt: job.scheduledAt }),
      attempt: job.attempt,
      ...(job.progress === undefined ? {} : { progress: { current: job.progress.current, ...(job.progress.total === undefined ? {} : { total: job.progress.total }) } }),
      ...(job.error === undefined ? {} : { error: { code: job.error.code } }),
    }))
  }

  async cancelJob(jobId: string): Promise<void> {
    if (await this.jobs.get(jobId) === undefined) throw new SubappPackageError("Job 不存在。")
    await this.jobs.cancel(jobId)
  }

  /** 工坊可清理旧应用无法自行删除的历史，每次最多处理 500 项。 */
  async clearCompletedJobs(installationId: string): Promise<number> {
    if (await this.installations.get(installationId) === undefined) throw new SubappPackageError("installation 不存在。")
    const jobs = await this.jobs.list({ installationId, clearableOnly: true, limit: 500 })
    let deleted = 0
    for (const job of jobs) {
      try { await this.jobs.deleteCompleted({ jobId: job.jobId, installationId, allowHost: true }); deleted += 1 }
      catch (error) { if (await this.jobs.get(job.jobId) !== undefined) throw error }
    }
    return deleted
  }

  async listDiagnostics(input: { kind: SubappDiagnosticKind; installationId?: string; limit?: number }): Promise<readonly SubappDiagnosticEvent[]> {
    const events = (await this.diagnostics.list(input)).map((event): SubappDiagnosticEvent => ({
      at: event.at,
      installationId: event.installationId,
      ...(typeof event.state === "string" ? { state: event.state } : {}),
      ...(typeof event.operation === "string" ? { operation: event.operation } : {}),
      ...(typeof event.outcome === "string" ? { outcome: event.outcome } : {}),
      ...(typeof event.code === "string" ? { code: event.code } : {}),
      ...(isDiagnosticSource(event.source) ? { source: event.source } : {}),
      ...(event.operation === "app.rpc.call" || (typeof event.operation === "string" && event.operation.startsWith("data.")) ? {
        ...(typeof event.method === "string" ? { method: event.method } : {}),
        ...(typeof event.requestId === "string" ? { requestId: event.requestId } : {}),
        ...(typeof event.durationMs === "number" ? { durationMs: event.durationMs } : {}),
      } : {}),
    }))
    if (input.kind !== "sdk") return events
    const installations = await this.installations.list()
    const usage = await Promise.all(installations.filter(installation => input.installationId === undefined || installation.installationId === input.installationId).map(async installation => ({ at: Date.now(), installationId: installation.installationId, operation: "resource.usage" as const, usage: await this.jobResources.installationUsage(installation.installationId) })))
    return [...usage, ...events].slice(0, Math.min(Math.max(input.limit ?? 100, 1), 500))
  }

  async enableInstallation(installationId: string, confirmedUpgrade?: StoredInstallation): Promise<void> {
    await this.#withInstallationOperation(installationId, async () => {
      let installation = await this.installations.get(installationId)
      if (installation === undefined) throw new SubappPackageError("installation 不存在。")
      if (installation.state !== "disabled" && installation.state !== "failed") throw new SubappPackageError("仅已停用或启动失败的应用可以重新启用。")
      if (installation.recovery !== undefined && installation.upgrade === undefined) throw new SubappPackageError(installation.recovery.message)
      if (installation.upgrade !== undefined) {
        const upgrade = installation.upgrade
        if (upgrade.phase !== "recovery" || installation.recovery?.retryAllowed !== true) throw new SubappPackageError(installation.recovery?.message ?? "升级尚未完成，无法启动应用。")
        // A millisecond timestamp can be reused by two writes; bind confirmation to the entire reviewed state.
        if (confirmedUpgrade === undefined || JSON.stringify(confirmedUpgrade) !== JSON.stringify(installation))
          throw new SubappPackageError("重试升级前需要用户确认当前版本。")
        const manifest = (await this.#resolvePackage(installation)).manifest
        installation = await this.#normalizeLegacyGrant(installation, manifest)
        this.#assertGrant(installation, manifest)
        const targetSchema = upgrade.targetSchemaVersion ?? upgrade.schemaVersion
        const expectedMarker = upgrade.targetSchemaVersion ?? upgrade.storageMarkerVersion
        if (await this.migrations.version(installationId) !== expectedMarker
          || (manifest.storageSchemaVersion ?? targetSchema) !== targetSchema)
          throw new SubappPackageError("应用数据 schema 已改变，无法安全继续升级。")
        await this.installations.startUpgrade(installationId)
        try {
          await this.#startInstallation(installationId, { deferJobs: true })
          await this.installations.finishUpgrade(installationId)
          await this.#storageUpgrade.complete(installationId, targetSchema).catch(error => console.error("[subapp] 清理已完成迁移快照失败", error))
          await this.#resumeJobs(installationId)
        } catch (error) {
          await this.#settleUpgradeFailure(installationId)
          throw error
        }
        return
      }
      await this.#startInstallation(installationId)
    })
  }

  /** Host / 用户撤销 grant 时立即停 Runtime 并卸载所有主对话 Tool Proxy；不允许在旧 Runtime 内热降权。 */
  async revokeCapabilities(installationId: string, capabilities: readonly SubappCapabilityName[]): Promise<SubappInstallation> {
    return await this.#withInstallationOperation(installationId, async () => await this.#revokeCapabilities(installationId, capabilities))
  }

  async #revokeCapabilities(installationId: string, capabilities: readonly SubappCapabilityName[]): Promise<SubappInstallation> {
    const installation = await this.installations.get(installationId)
    if (installation === undefined) throw new SubappPackageError("installation 不存在。")
    if (capabilities.some(capability => capability === "network.fetch" || capability === "network.directFetch")) throw new SubappPackageError("网络访问默认启用，无法通过撤销旧网络授权关闭。")
    const revoked = new Set(capabilities)
    const grant = {
      ...installation.grant,
      capabilities: installation.grant.capabilities.filter(capability => !revoked.has(capability)),
      scopedCapabilities: installation.grant.scopedCapabilities.filter(capability => !revoked.has(capability.name)),
    }
    this.closeUi(installationId)
    await this.eventBus.suspend(installationId)
    await this.appRpc.suspend(installationId)
    await this.jobs.suspendInstallation(installationId)
    await this.runtimes.disable(installationId)
    await this.installations.updateGrant(installationId, grant)
    return (await this.installations.get(installationId)) ?? installation
  }

  /**
   * 恢复分级：先同步收敛未完成的升级/启动中状态，再异步启动就绪应用。
   * 平台 ready 不再等待所有安装实例启动；用户打开某个应用时可优先拉起它。
   */
  async restore(): Promise<void> {
    // 不允许新任务在 recover 扫描旧 running 状态时启动。
    this.#restoring = true
    const ready: StoredInstallation[] = []
    const installations = await this.installations.list()
    for (const installation of installations) {
      try {
        if (installation.upgrade?.phase === "stopping" || installation.upgrade?.phase === "prepared") {
          await this.#restorePreparedUpgrade(installation, { resumeJobs: false })
          continue
        }
        if (installation.upgrade?.phase === "starting") {
          await this.#requireUpgradeRecovery(installation.installationId, true)
          continue
        }
        if (installation.upgrade?.phase === "recovery") {
          await this.jobs.pauseInstallation(installation.installationId)
          continue
        }
        if (installation.state === "upgrading") {
          await this.jobs.pauseInstallation(installation.installationId)
          await this.installations.requireLegacyUpgradeRecovery(installation.installationId)
          continue
        }
        if (installation.state === "starting") {
          await this.runtimes.fail(installation.installationId, "Host 在应用启动期间退出，请重新启用应用。")
          continue
        }
        if (installation.state === "ready") ready.push(installation)
      } catch (error) {
        const latest = await this.installations.get(installation.installationId)
        if (latest?.upgrade !== undefined) await this.#requireUpgradeRecovery(installation.installationId, false).catch(recoveryError => console.error("[subapp] 记录升级恢复状态失败", recoveryError))
        console.error(`[subapp] 恢复 ${installation.packageId} 失败`, error)
      }
    }
    try {
      await this.jobs.recover()
      // 没有持久账本文件时无需启动资源账本 worker；首次 charge 会自行创建。
      if (existsSync(path.join(this.#dataRoot, "subapps", "resource-usage.sqlite"))) {
        await this.jobResources.reconcileJobs(async jobId => await this.jobs.get(jobId))
      }
    } catch (error) {
      console.error("[subapp] Job 恢复失败", error)
    }
    this.#restoring = false
    this.eventBus.kick()
    await this.#extensions.refreshAgentTools().catch(error => console.error("[subapp] 刷新 Agent 工具失败", error))
    // 每个应用独立恢复，单个失败不互相阻断。
    this.#restoreTask = (async () => {
      for (const installation of ready) {
        if (this.#closing) break
        try {
          await this.#withInstallationOperation(installation.installationId, async () => await this.#startRestoredInstallation(installation.installationId))
        } catch (error) {
          const latest = await this.installations.get(installation.installationId)
          if (latest?.upgrade !== undefined) await this.#requireUpgradeRecovery(installation.installationId, false).catch(recoveryError => console.error("[subapp] 记录升级恢复状态失败", recoveryError))
          console.error(`[subapp] 恢复 ${installation.packageId} 失败`, error)
        }
      }
    })()
  }

  /** 幂等启动一个“state=ready 但 Runtime 尚未启动”的安装实例；调用方负责持有 installation operation。 */
  async #startRestoredInstallation(installationId: string): Promise<void> {
    const existing = this.#restoreStarts.get(installationId)
    if (existing !== undefined) return await existing
    const task = (async () => {
      if (this.#closing) return
      const status = this.runtimes.status(installationId)
      if (status?.service === "ready" || status?.service === "starting") return
      const installation = await this.installations.get(installationId)
      if (installation?.state !== "ready") return
      await this.installations.transition(installationId, "disabled")
      await this.#startInstallation(installationId, { resumeJobs: true })
    })()
    this.#restoreStarts.set(installationId, task)
    try { await task }
    finally { if (this.#restoreStarts.get(installationId) === task) this.#restoreStarts.delete(installationId) }
  }

  async close(): Promise<void> {
    this.#closing = true
    await this.jobs.beginShutdown()
    if (this.#resizeListener !== undefined) this.#host.removeListener("resize", this.#resizeListener)
    this.#resizeListener = undefined
    this.closeActiveUi()
    await this.#uiOperation
    if (this.#restoreTask !== undefined) await this.#restoreTask.catch(() => undefined)
    await Promise.allSettled([...this.#installationOperations.values()])
    await this.eventBus.close()
    await this.runtimes.stopAll()
    await this.jobs.waitForRunning()
    await this.jobs.terminate()
    await this.#builder.close().catch(error => console.error("[subapp] 关闭包构建器失败", error))
    this.#extensions.close()
    await this.#sdk.close()
    await this.aiSessions.close()
    await this.jobResources.close()
  }

  async #startInstallation(installationId: string, options: { resumeJobs?: boolean; deferJobs?: boolean } = {}): Promise<void> {
    let installation = await this.installations.get(installationId)
    if (installation === undefined) throw new SubappPackageError("installation 不存在。")
    try {
      const manifest = (await this.#resolvePackage(installation)).manifest
      installation = await this.#normalizeLegacyGrant(installation, manifest)
      this.#assertGrant(installation, manifest)
      if (installation.upgrade === undefined) await this.#storageUpgrade.complete(installationId, manifest.storageSchemaVersion ?? 0)
      await this.#sdk.configureRecordModels(installationId, manifest.recordModels ?? [])
      this.#sdk.configureJobEvents(installationId, manifest.jobEvents ?? [])
      this.#crashedInstallations.delete(installationId)
      await this.runtimes.start(installationId)
      this.#extensions.install({ packageId: installation.packageId, installationId, extension: manifest.extension, grant: installation.grant })
      if (this.#crashedInstallations.has(installationId)) throw new SubappPackageError("Subapp Service 在启动期间崩溃。")
      if (options.deferJobs !== true) {
        this.appRpc.resume(installationId)
        await this.#extensions.refreshAgentTools()
        await this.jobs.resumeInstallation(installationId)
        this.#sdk.kickOutbox(installationId)
        if (!this.#restoring) {
          const latest = await this.installations.get(installationId)
          if (latest !== undefined) await this.eventBus.resume(latest)
        }
        if (options.resumeJobs !== false) void this.jobs.drain().catch(error => console.error("[subapp] Job 调度失败", error))
      }
    } catch (error) {
      await this.runtimes.fail(installationId, error instanceof Error ? error.message : String(error))
      throw error
    }
  }

  /** 清理旧版本继承但当前 package 与宿主都已不再声明/提供的授权，避免历史安装实例升级后无法启动。 */
  async #normalizeLegacyGrant(installation: SubappInstallation, manifest: SubappPackageManifest): Promise<SubappInstallation> {
    const requested = new Set(manifest.capabilities.map(capability => capability.name))
    const inherited = new Set(HOST_INHERITED_CAPABILITIES)
    const allowed = (name: string): boolean => requested.has(name as SubappCapabilityName) || inherited.has(name as SubappCapabilityName)
    const capabilities = installation.grant.capabilities.filter(capability => allowed(capability))
    const scopedCapabilities = installation.grant.scopedCapabilities.filter(capability => allowed(capability.name) && capabilities.includes(capability.name))
    if (capabilities.length === installation.grant.capabilities.length && scopedCapabilities.length === installation.grant.scopedCapabilities.length) return installation
    return await this.installations.updateGrant(installation.installationId, { ...installation.grant, capabilities, scopedCapabilities })
  }

  #assertGrant(installation: SubappInstallation, manifest: SubappPackageManifest): void {
    const requested = new Map(manifest.capabilities.map(capability => [capability.name, capability]))
    const inherited = new Set(HOST_INHERITED_CAPABILITIES)
    if (installation.grant.installationId !== installation.installationId || installation.grant.packageId !== installation.packageId || installation.grant.packageVersion !== installation.packageVersion
      || installation.grant.capabilities.some(capability => !requested.has(capability) && !inherited.has(capability))
      || installation.grant.scopedCapabilities.some(capability => !installation.grant.capabilities.includes(capability.name) || capability.scopes.some(scope => scope !== "*" && !(requested.get(capability.name)?.scopes ?? []).includes(scope))))
      throw new SubappPackageError("应用授权与当前 package 声明不一致，拒绝启动。")
  }

  async #resumeJobs(installationId: string): Promise<void> {
    this.appRpc.resume(installationId)
    await this.#extensions.refreshAgentTools()
    await this.jobs.resumeInstallation(installationId)
    this.#sdk.kickOutbox(installationId)
    const installation = await this.installations.get(installationId)
    if (installation !== undefined && !this.#restoring) await this.eventBus.resume(installation)
    void this.jobs.drain().catch(error => console.error("[subapp] Job 调度失败", error))
  }

  async #restorePreparedUpgrade(installation: StoredInstallation, options: { resumeJobs?: boolean } = {}): Promise<void> {
    const upgrade = installation.upgrade
    if (upgrade === undefined || (upgrade.phase !== "stopping" && upgrade.phase !== "prepared")) throw new SubappPackageError("升级状态无法安全回退。")
    const previous = upgrade.phase === "prepared" ? installation.rollback : installation
    if (previous === undefined || (upgrade.phase === "prepared" && installation.rollback?.grant === undefined)) throw new SubappPackageError("升级缺少旧版本授权，无法安全回退。")
    const reference = { packageId: installation.packageId, packageVersion: previous.packageVersion, packageHash: previous.packageHash }
    const manifest = (await this.#resolvePackage(reference)).manifest
    await this.eventBus.suspend(installation.installationId)
    await this.runtimes.disable(installation.installationId)
    await this.#sdk.closeInstallation(installation.installationId)
    if (upgrade.targetSchemaVersion !== undefined) await this.#storageUpgrade.rollback(installation.installationId, { from: upgrade.schemaVersion, to: upgrade.targetSchemaVersion, markerVersion: upgrade.storageMarkerVersion })
    const markerVersion = await this.migrations.version(installation.installationId)
    if (markerVersion !== upgrade.storageMarkerVersion || Math.max(markerVersion, manifest.storageSchemaVersion ?? 0) !== upgrade.schemaVersion)
      throw new SubappPackageError("应用数据 schema 已改变，无法安全回退。")
    if (upgrade.phase === "stopping") await this.installations.cancelPreparedUpgrade(installation.installationId)
    else await this.installations.rollback(installation.installationId, Date.now(), "disabled")
    if (upgrade.wasReady) await this.#startInstallation(installation.installationId, { resumeJobs: options.resumeJobs })
  }

  async #requireUpgradeRecovery(installationId: string, retryAllowed: boolean): Promise<void> {
    await this.jobs.pauseInstallation(installationId)
    await this.eventBus.suspend(installationId)
    await this.runtimes.fail(installationId, "升级中断，需要恢复。")
    await this.installations.requireUpgradeRecovery(installationId, retryAllowed)
  }

  async #settleUpgradeFailure(installationId: string): Promise<void> {
    const installation = await this.installations.get(installationId)
    if (installation?.upgrade === undefined) return
    if (installation.upgrade.phase === "stopping" || installation.upgrade.phase === "prepared") {
      try { await this.#restorePreparedUpgrade(installation); return }
      catch (error) {
        const latest = await this.installations.get(installationId)
        if (latest?.upgrade !== undefined) await this.#requireUpgradeRecovery(installationId, false)
        console.error("[subapp] 恢复升级前版本失败", error)
        return
      }
    }
    await this.#requireUpgradeRecovery(installationId, installation.upgrade.phase === "starting")
  }

  async #resolvePackage(reference: { packageId: string; packageVersion: string; packageHash: string }): Promise<{ directory: string; manifest: SubappPackageManifest }> {
    return await resolvePackage(this.#dataRoot, reference, await this.#loadPackageTrust())
  }

  async #withInstallationOperation<T>(installationId: string, operation: () => Promise<T>): Promise<T> {
    if (this.#closing) throw new SubappPackageError("Subapp Host 正在关闭。")
    const previous = this.#installationOperations.get(installationId) ?? Promise.resolve()
    const current = previous.then(operation)
    const settled = current.then(() => {}, () => {})
    this.#installationOperations.set(installationId, settled)
    try { return await current }
    finally { if (this.#installationOperations.get(installationId) === settled) this.#installationOperations.delete(installationId) }
  }
}
