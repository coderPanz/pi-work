import { renderMarkdown } from "./markdown.ts"
import "./styles.css"

type FeatureStatus = "已完成" | "开发中" | "部分实现" | "待核实"
type ArchitectureStatus = "已实现" | "实现中" | "已设计" | "待规划" | "待核实"
type PlanStatus = "未开始" | "进行中" | "已完成" | "待核实" | "待规划" | "暂缓"
type PlanStage = "近期计划" | "中期计划" | "长期方向"
type View = "features" | "architecture" | "roadmap" | "document"

interface Project {
  id: string
  name: string
  subtitle: string
  repository: string
  description: string
  sourceCheckedAt: string
  verificationBasis: string
  updatedAt: number
}

interface Feature {
  id: string
  name: string
  domain: string
  description: string
  status: FeatureStatus
  implementation: string
  technologies: string[]
  codePaths: string[]
  docsPaths: string[]
  architectureIds: string[]
  sourceCheckedAt: string
}

interface Architecture {
  id: string
  name: string
  responsibility: string
  design: string
  runtime: string
  technology: string[]
  current: string
  status: ArchitectureStatus
  statusEvidence: string
  layer: "entry" | "runtime" | "state" | "execution" | "extension" | "platform" | "evolution"
  dependsOn: string[]
  codePaths: string[]
  docsPaths: string[]
  sourceCheckedAt: string
}

interface RoadmapItem {
  id: string
  title: string
  stage: PlanStage
  goal: string
  details: string
  priority: "P0" | "P1" | "P2" | "P3"
  status: PlanStatus
  module: string
  architectureId: string
  docsPaths: string[]
  codePaths: string[]
  notes: string
  createdAt: number
  updatedAt: number
}

interface RecordRow { key: string; value: unknown }
interface PiSubappBridge {
  service: { call<T = unknown>(name: string, input: unknown): Promise<T> }
  storage: { records: { list(collection: string): Promise<readonly RecordRow[]> } }
  workspace: { list(path?: string): Promise<readonly string[]>; readText(path: string): Promise<string> }
}
interface PiIconsBridge { svg(name: string, className?: string): string; mount(root?: ParentNode): void }
interface PiControlsBridge {
  mount(root?: ParentNode): void
  refresh(root?: ParentNode): void
  dialog(input: { title: string; message?: string; confirmLabel?: string; cancelLabel?: string }): Promise<boolean | null>
}

declare global {
  interface Window {
    piSubapp: PiSubappBridge
    PiIcons?: PiIconsBridge
    PiControls?: PiControlsBridge
  }
}

let serviceQueue: Promise<void> = Promise.resolve()

function callService<T>(method: string, input: unknown): Promise<T> {
  const request = serviceQueue.then(() => window.piSubapp.service.call<T>(method, input))
  serviceQueue = request.then(() => undefined, () => undefined)
  return request
}

type DocNode =
  | { kind: "directory"; name: string; path: string; children: DocNode[] }
  | { kind: "file"; name: string; path: string }

const root = document.getElementById("workspace-content") as HTMLElement
const docsTreeElement = document.getElementById("docs-tree") as HTMLElement
const roadmapDialog = document.getElementById("roadmap-dialog") as HTMLDialogElement
const toastElement = document.getElementById("toast") as HTMLElement
const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" })
const stages: PlanStage[] = ["近期计划", "中期计划", "长期方向"]
const featureStatuses: Array<FeatureStatus | "全部"> = ["全部", "已完成", "开发中", "部分实现", "待核实"]
const planStatuses: PlanStatus[] = ["未开始", "进行中", "已完成", "待核实", "待规划", "暂缓"]
const priorities: RoadmapItem["priority"][] = ["P0", "P1", "P2", "P3"]
const layerOrder: Array<{ id: Architecture["layer"]; name: string; note: string }> = [
  { id: "entry", name: "入口与宿主", note: "桌面端 · CLI" },
  { id: "runtime", name: "持久化运行时", note: "Harness · Agent Loop" },
  { id: "state", name: "会话与上下文", note: "状态 · 知识" },
  { id: "execution", name: "工具执行", note: "调用 · 审批 · 恢复" },
  { id: "extension", name: "扩展能力", note: "Extensions · 本地 CLI" },
  { id: "platform", name: "应用平台", note: "SubApp · 共享模块" },
  { id: "evolution", name: "演进方向", note: "分发 · Computer Use" },
]

const state = {
  project: undefined as Project | undefined,
  features: [] as Feature[],
  architectures: [] as Architecture[],
  roadmap: [] as RoadmapItem[],
  docsTree: [] as DocNode[],
  activeView: "features" as View,
  selectedArchitectureId: "durable-harness",
  activeDocPath: "",
  activeDocContent: null as string | null,
  featureFilter: "全部" as FeatureStatus | "全部",
  featureQuery: "",
  roadmapFilter: "全部" as PlanStatus | "全部",
  roadmapQuery: "",
  expandedDocDirs: new Set<string>(["docs/核心架构设计"]),
  expandedRoadmapIds: new Set<string>(),
}

const safeText = (value: unknown): string => String(value ?? "")
const escapeHtml = (value: unknown): string => safeText(value).replace(/[&<>"']/g, character => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character] ?? character)

const icon = (name: string, className = "pi-icon"): string => window.PiIcons?.svg(name, className) ?? ""
const showToast = (message: string, kind: "normal" | "error" = "normal"): void => {
  toastElement.textContent = message
  toastElement.dataset["kind"] = kind
  toastElement.hidden = message === ""
  if (message !== "") window.setTimeout(() => { if (toastElement.textContent === message) toastElement.hidden = true }, 4_000)
}

const formatDate = (timestamp: number | undefined): string => {
  if (timestamp === undefined || !Number.isFinite(timestamp) || timestamp <= 0) return "—"
  return new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" }).format(timestamp)
}

const statusKey = (status: string): string => ({
  "已完成": "done", "已实现": "done", "开发中": "progress", "实现中": "progress", "部分实现": "partial",
  "待核实": "verify", "已设计": "designed", "待规划": "planned", "未开始": "planned", "暂缓": "paused",
})[status] ?? "neutral"

const projectForArchitecture = (id: string): Architecture | undefined => state.architectures.find(item => item.id === id)
const roadmapForArchitecture = (id: string): RoadmapItem[] => state.roadmap
  .filter(item => item.architectureId === id)
  .sort((a, b) => priorities.indexOf(a.priority) - priorities.indexOf(b.priority) || b.updatedAt - a.updatedAt)

function setHeader(view: View, title?: string): void {
  const names: Record<View, { title: string; subtitle: string }> = {
    features: { title: "当前实现", subtitle: "以代码为依据，追踪已经落地的产品能力。" },
    architecture: { title: "核心架构", subtitle: "查看 Agent Harness 的分层设计、运行机制与实现边界。" },
    roadmap: { title: "后续规划", subtitle: "按阶段维护研发事项；架构详情与路线条目共享同一记录。" },
    document: { title: title ?? "项目文档", subtitle: "只读浏览工作区 docs/ 中的 Markdown 资料。" },
  }
  const selected = names[view]
  document.getElementById("view-title")!.textContent = selected.title
  document.getElementById("view-breadcrumb")!.textContent = selected.title
  document.getElementById("view-subtitle")!.textContent = selected.subtitle
  for (const button of document.querySelectorAll<HTMLButtonElement>(".nav-item[data-view]")) {
    const active = button.dataset["view"] === view
    button.classList.toggle("is-active", active)
    if (active) button.setAttribute("aria-current", "page")
    else button.removeAttribute("aria-current")
  }
  document.getElementById("docs-home")?.classList.toggle("is-active", view === "document")
}

function updateProjectHeader(): void {
  if (state.project === undefined) return
  document.getElementById("header-project")!.textContent = state.project.name
  document.getElementById("sidebar-project")!.textContent = `${state.project.name} · ${state.project.subtitle.split("·")[0]?.trim() ?? "项目状态"}`
  document.getElementById("source-date")!.textContent = state.project.sourceCheckedAt
}

async function listRecords<T>(collection: string): Promise<T[]> {
  const rows = await window.piSubapp.storage.records.list(collection)
  return rows.map(row => row.value as T)
}

async function loadRecords(): Promise<void> {
  const [projects, features, architectures, roadmap] = await Promise.all([
    listRecords<Project>("projects"),
    listRecords<Feature>("features"),
    listRecords<Architecture>("architectures"),
    listRecords<RoadmapItem>("roadmap"),
  ])
  state.project = projects[0]
  state.features = features
  state.architectures = architectures
  state.roadmap = roadmap
  if (!state.architectures.some(item => item.id === state.selectedArchitectureId))
    state.selectedArchitectureId = state.architectures[0]?.id ?? ""
  updateProjectHeader()
}

const safeEntryName = (name: string): boolean => name !== "" && name !== "." && name !== ".." && !name.includes("/") && !name.includes("\\")

async function readDocTree(directory: string, depth = 0, counter = { documents: 0 }): Promise<DocNode[]> {
  if (depth > 8) return []
  const names = [...await window.piSubapp.workspace.list(directory)].filter(name => safeEntryName(name) && !name.startsWith("."))
  names.sort(collator.compare)
  const nodes: DocNode[] = []
  for (const name of names) {
    const path = `${directory}/${name}`
    if (name.toLocaleLowerCase("en-US").endsWith(".md")) {
      counter.documents += 1
      if (counter.documents > 2_000) throw new Error("docs/ 中的 Markdown 文件超过 2,000 篇上限。")
      nodes.push({ kind: "file", name, path })
      continue
    }
    try {
      const children = await readDocTree(path, depth + 1, counter)
      if (children.length > 0) nodes.push({ kind: "directory", name, path, children })
    } catch {
      // 只把可列举的目录作为树节点；非 Markdown 文件会在这里自然略过。
    }
  }
  nodes.sort((a, b) => (a.kind === b.kind ? collator.compare(a.name, b.name) : a.kind === "directory" ? -1 : 1))
  return nodes
}

async function refreshDocTree(): Promise<void> {
  docsTreeElement.setAttribute("aria-busy", "true")
  docsTreeElement.innerHTML = `<p class="tree-placeholder">正在读取 docs/…</p>`
  try {
    state.docsTree = await readDocTree("docs")
    renderDocTree()
  } catch (error) {
    state.docsTree = []
    docsTreeElement.innerHTML = `<p class="tree-placeholder tree-error">${escapeHtml(error instanceof Error ? error.message : "无法读取 docs/。")}</p>`
  } finally {
    docsTreeElement.removeAttribute("aria-busy")
  }
}

async function refreshHub(): Promise<void> {
  const refresh = document.getElementById("refresh-data") as HTMLButtonElement
  refresh.disabled = true
  root.setAttribute("aria-busy", "true")
  root.innerHTML = `<div class="loading-state">${icon("spinner")}<span>正在同步项目记录…</span></div>`
  try {
    await callService("initialize_hub", {})
    await loadRecords()
    await refreshDocTree()
    renderView()
    showToast("工作台已刷新")
  } catch (error) {
    root.innerHTML = `<div class="load-error"><span class="eyebrow">WORKSPACE UNAVAILABLE</span><h2>无法读取 WorkPi Hub 数据</h2><p>${escapeHtml(error instanceof Error ? error.message : "请检查本地 SubApp 授权和工作区。")}</p><button class="button-secondary" type="button" data-action="refresh">重新连接</button></div>`
  } finally {
    root.removeAttribute("aria-busy")
    refresh.disabled = false
    window.PiIcons?.mount(document)
  }
}

function renderDocNodes(nodes: DocNode[], depth = 0): string {
  return nodes.map(node => {
    if (node.kind === "directory") {
      const expanded = state.expandedDocDirs.has(node.path)
      return `<div class="doc-tree-directory" data-depth="${depth}">
        <button class="doc-tree-folder" type="button" data-doc-dir="${escapeHtml(node.path)}" aria-expanded="${expanded}">
          <span class="folder-chevron ${expanded ? "is-open" : ""}">${icon("chevronRight")}</span>${icon("folder", "pi-icon folder-icon")}<span class="doc-tree-name">${escapeHtml(node.name)}</span>
        </button>
        ${expanded ? `<div class="doc-tree-children">${renderDocNodes(node.children, depth + 1)}</div>` : ""}
      </div>`
    }
    const active = node.path === state.activeDocPath
    return `<button class="doc-tree-file${active ? " is-current" : ""}" type="button" data-open-doc="${escapeHtml(node.path)}" aria-current="${active ? "page" : "false"}" title="${escapeHtml(node.path)}">
      ${icon("file", "pi-icon doc-file-icon")}<span class="doc-tree-name">${escapeHtml(node.name.replace(/\.md$/i, ""))}</span>
    </button>`
  }).join("")
}

function renderDocTree(): void {
  const total = countDocFiles(state.docsTree)
  document.getElementById("docs-count")!.textContent = String(total)
  docsTreeElement.innerHTML = state.docsTree.length === 0
    ? `<p class="tree-placeholder">docs/ 中没有 Markdown 文件。</p>`
    : `<div class="doc-tree-root">${renderDocNodes(state.docsTree)}</div><div class="doc-tree-foot">${total} 篇 Markdown</div>`
  window.PiIcons?.mount(docsTreeElement)
}

function countDocFiles(nodes: DocNode[]): number {
  return nodes.reduce((total, node) => total + (node.kind === "file" ? 1 : countDocFiles(node.children)), 0)
}

function renderView(): void {
  const documentTitle = state.activeView === "document" && state.activeDocPath !== ""
    ? state.activeDocPath.split("/").at(-1)?.replace(/\.md$/i, "")
    : undefined
  setHeader(state.activeView, documentTitle)
  if (state.activeView === "features") renderFeatures()
  else if (state.activeView === "architecture") renderArchitecture()
  else if (state.activeView === "roadmap") renderRoadmap()
  else renderDocument()
  window.PiIcons?.mount(root)
  window.PiControls?.mount(root)
}

function applyFeatureFilters(): void {
  const query = state.featureQuery.trim().toLocaleLowerCase("zh-CN")
  let visible = 0
  for (const row of root.querySelectorAll<HTMLElement>("[data-feature-row]")) {
    const statusMatches = state.featureFilter === "全部" || row.dataset["status"] === state.featureFilter
    const textMatches = query === "" || (row.dataset["search"] ?? "").includes(query)
    const show = statusMatches && textMatches
    row.hidden = !show
    if (show) visible += 1
  }
  for (const group of root.querySelectorAll<HTMLElement>("[data-feature-group]"))
    group.hidden = group.querySelector("[data-feature-row]:not([hidden])") === null
  const count = root.querySelector<HTMLElement>("#feature-visible-count")
  if (count !== null) count.textContent = `${visible} 项显示`
}

function renderFeatures(): void {
  const domains = [...new Set(state.features.map(item => item.domain))]
  const groups = domains.map(domain => ({ domain, items: state.features.filter(item => item.domain === domain) }))
  const counts = new Map<FeatureStatus, number>()
  for (const status of featureStatuses.slice(1)) counts.set(status, state.features.filter(item => item.status === status).length)
  root.innerHTML = `
    <div class="module-intro">
      <div><div class="eyebrow">IMPLEMENTATION INVENTORY</div><p class="module-lede">功能按研发领域归档。状态来自当前源码核对；规划中的能力不会混入此清单。</p></div>
      <div class="inline-stat"><strong>${state.features.length}</strong><span>项能力</span><span class="stat-divider"></span><span>${domains.length} 个功能域</span></div>
    </div>
    <div class="toolbar feature-toolbar">
      <label class="search-field"><span class="search-glyph" aria-hidden="true"></span><input id="feature-search" type="search" maxlength="120" placeholder="搜索能力、实现方式或技术…" value="${escapeHtml(state.featureQuery)}" aria-label="搜索当前实现"></label>
      <div class="filter-row" role="group" aria-label="按实现状态筛选">
        ${featureStatuses.map(status => `<button class="filter-chip${state.featureFilter === status ? " is-selected" : ""}" type="button" data-feature-filter="${escapeHtml(status)}" aria-pressed="${state.featureFilter === status}">${escapeHtml(status)}${status === "全部" ? `<span>${state.features.length}</span>` : `<span>${counts.get(status as FeatureStatus) ?? 0}</span>`}</button>`).join("")}
      </div>
    </div>
    <div class="results-line"><span id="feature-visible-count">${state.features.length} 项显示</span><span>核对基准 ${escapeHtml(state.project?.sourceCheckedAt ?? "—")}</span></div>
    <div class="feature-groups">
      ${groups.map((group, index) => `<section class="feature-group" data-feature-group>
        <header class="group-heading"><span class="group-index">${String(index + 1).padStart(2, "0")}</span><h2>${escapeHtml(group.domain)}</h2><span class="group-count">${group.items.length} 项</span></header>
        <div class="feature-list">${group.items.map(feature => renderFeature(feature)).join("")}</div>
      </section>`).join("")}
    </div>`
  applyFeatureFilters()
}

function renderFeature(feature: Feature): string {
  const searchText = [feature.name, feature.domain, feature.description, feature.implementation, ...feature.technologies].join(" ").toLocaleLowerCase("zh-CN")
  return `<details class="feature-item" data-feature-row data-status="${escapeHtml(feature.status)}" data-search="${escapeHtml(searchText)}">
    <summary class="feature-summary">
      <span class="status-mark status-mark-${statusKey(feature.status)}"></span>
      <span class="feature-title-group"><strong>${escapeHtml(feature.name)}</strong><span>${escapeHtml(feature.description)}</span></span>
      <span class="feature-status status-label status-${statusKey(feature.status)}">${escapeHtml(feature.status)}</span>
      <span class="feature-chevron">${icon("chevronRight")}</span>
    </summary>
    <div class="feature-detail">
      <p class="implementation-copy">${escapeHtml(feature.implementation)}</p>
      <div class="detail-grid">
        <section class="detail-block"><h3>技术实现</h3><div class="tag-row">${feature.technologies.map(technology => `<span class="tech-tag">${escapeHtml(technology)}</span>`).join("")}</div></section>
        <section class="detail-block"><h3>相关架构</h3><div class="relation-row">${feature.architectureIds.map(id => {
          const architecture = projectForArchitecture(id)
          return architecture === undefined ? "" : `<button class="relation-chip" type="button" data-nav-arch="${escapeHtml(id)}">${escapeHtml(architecture.name)}</button>`
        }).join("") || `<span class="muted-copy">未关联架构记录</span>`}</div></section>
        <section class="detail-block"><h3>代码位置</h3>${renderCodePaths(feature.codePaths)}</section>
        <section class="detail-block"><h3>设计文档</h3>${renderDocPaths(feature.docsPaths)}</section>
      </div>
      <div class="evidence-line"><span>源码核对 ${escapeHtml(feature.sourceCheckedAt)}</span><span>记录 ${escapeHtml(feature.id)}</span></div>
    </div>
  </details>`
}

function renderCodePaths(paths: string[]): string {
  if (paths.length === 0) return `<span class="muted-copy">未记录代码位置</span>`
  return `<div class="path-list">${paths.map(path => `<div class="path-row">
    <code>${escapeHtml(path)}</code><button class="path-copy" type="button" data-copy-path="${escapeHtml(path)}" aria-label="复制 ${escapeHtml(path)}" title="复制路径">${icon("copy")}</button>
  </div>`).join("")}</div>`
}

function renderDocPaths(paths: string[]): string {
  if (paths.length === 0) return `<span class="muted-copy">未关联设计文档</span>`
  return `<div class="path-list">${paths.map(path => `<button class="doc-link-row" type="button" data-open-doc="${escapeHtml(path)}" title="在文档中心打开">
    ${icon("file", "pi-icon doc-file-icon")}<span>${escapeHtml(path.replace(/^docs\//, ""))}</span>${icon("chevronRight", "pi-icon link-arrow")}
  </button>`).join("")}</div>`
}

function renderArchitecture(): void {
  if (state.architectures.length === 0) {
    root.innerHTML = `<div class="empty-state"><span class="eyebrow">ARCHITECTURE</span><h2>还没有架构记录</h2><p>刷新工作台以载入项目架构。</p></div>`
    return
  }
  const selected = projectForArchitecture(state.selectedArchitectureId) ?? state.architectures[0]!
  state.selectedArchitectureId = selected.id
  const nonEmptyLayers = layerOrder.map(layer => ({ ...layer, items: state.architectures.filter(item => item.layer === layer.id) })).filter(layer => layer.items.length > 0)
  root.innerHTML = `
    <div class="module-intro architecture-intro">
      <div><div class="eyebrow">AGENT HARNESS / SYSTEM MAP</div><p class="module-lede">按系统层次展开关键模块。每个节点显示实际依赖；选择节点查看机制、源码、文档与关联规划。</p></div>
      <div class="inline-stat"><strong>${state.architectures.length}</strong><span>个架构模块</span><span class="stat-divider"></span><span>分 ${nonEmptyLayers.length} 层</span></div>
    </div>
    <div class="architecture-layout">
      <section class="architecture-map" aria-label="WorkPi 架构分层图">
        <div class="map-caption"><span>架构层次</span><span>实线关系以“依赖”记录为准</span></div>
        <div class="architecture-layers">${nonEmptyLayers.map((layer, index) => `
          <section class="architecture-layer">
            <div class="layer-rail"><span class="layer-number">${String(index + 1).padStart(2, "0")}</span><strong>${escapeHtml(layer.name)}</strong><small>${escapeHtml(layer.note)}</small></div>
            <div class="layer-nodes">${layer.items.map(item => renderArchitectureNode(item)).join("")}</div>
          </section>`).join("")}
        </div>
      </section>
      <aside id="architecture-detail" class="architecture-detail" aria-label="架构模块详情">${renderArchitectureDetail(selected)}</aside>
    </div>`
}

function renderArchitectureNode(item: Architecture): string {
  const dependencies = item.dependsOn.map(id => projectForArchitecture(id)?.name).filter(Boolean)
  return `<button class="architecture-node${item.id === state.selectedArchitectureId ? " is-selected" : ""}" type="button" data-arch-select="${escapeHtml(item.id)}" aria-pressed="${item.id === state.selectedArchitectureId}" title="${escapeHtml(item.name)}">
    <span class="node-topline"><span class="status-mark status-mark-${statusKey(item.status)}"></span><span class="node-state">${escapeHtml(item.status)}</span></span>
    <strong>${escapeHtml(item.name)}</strong>
    <span class="node-relation">${dependencies.length === 0 ? "系统入口" : `${icon("branch", "pi-icon")}依赖 ${dependencies.length} 项`}</span>
  </button>`
}

function renderArchitectureDetail(item: Architecture): string {
  const dependencies = item.dependsOn.map(id => projectForArchitecture(id)).filter((entry): entry is Architecture => entry !== undefined)
  const relatedPlans = roadmapForArchitecture(item.id)
  return `<div class="architecture-detail-scroll">
    <div class="detail-heading">
      <div class="eyebrow">${escapeHtml(item.layer.toUpperCase())} / ARCHITECTURE</div>
      <span class="status-label status-${statusKey(item.status)}">${escapeHtml(item.status)}</span>
      <h2>${escapeHtml(item.name)}</h2>
      <p>${escapeHtml(item.responsibility)}</p>
    </div>
    <section class="architecture-section"><h3>设计思路</h3><p>${escapeHtml(item.design)}</p></section>
    <section class="architecture-section"><h3>核心运行机制</h3><p>${escapeHtml(item.runtime)}</p></section>
    <section class="architecture-section"><h3>关键技术</h3><div class="tag-row">${item.technology.map(value => `<span class="tech-tag">${escapeHtml(value)}</span>`).join("")}</div></section>
    <section class="architecture-section current-implementation"><h3>当前实现情况</h3><p>${escapeHtml(item.current)}</p><div class="evidence-note">${escapeHtml(item.statusEvidence)}</div></section>
    <section class="architecture-section"><h3>依赖关系 <span>${dependencies.length}</span></h3>
      ${dependencies.length === 0 ? `<p class="muted-copy">这是架构图中的入口层，没有上游依赖。</p>` : `<div class="dependency-list">${dependencies.map(dependency => `<button class="dependency-link" type="button" data-arch-select="${escapeHtml(dependency.id)}">${icon("arrowUp", "pi-icon") }<span>${escapeHtml(dependency.name)}</span>${icon("chevronRight", "pi-icon")}</button>`).join("")}</div>`}
    </section>
    <section class="architecture-section"><h3>关联代码</h3>${renderCodePaths(item.codePaths)}</section>
    <section class="architecture-section"><h3>设计文档</h3>${renderDocPaths(item.docsPaths)}</section>
    <section class="architecture-section plan-links"><div class="section-title-row"><h3>待完成事项 <span>${relatedPlans.length}</span></h3><button class="text-action" type="button" data-new-plan-for="${escapeHtml(item.id)}">${icon("plus")}新增规划</button></div>
      ${relatedPlans.length === 0 ? `<p class="muted-copy">当前没有关联的路线事项。</p>` : `<div class="related-plan-list">${relatedPlans.map(plan => `<article class="related-plan">
        <div class="related-plan-top"><span class="priority-code">${escapeHtml(plan.priority)}</span><span class="status-label status-${statusKey(plan.status)}">${escapeHtml(plan.status)}</span></div>
        <strong>${escapeHtml(plan.title)}</strong><p>${escapeHtml(plan.goal)}</p>
        <button class="text-action" type="button" data-edit-roadmap="${escapeHtml(plan.id)}">${icon("edit")}编辑同一条规划</button>
      </article>`).join("")}</div>`}
    </section>
    <div class="evidence-line"><span>源码核对 ${escapeHtml(item.sourceCheckedAt)}</span><span>${escapeHtml(item.id)}</span></div>
  </div>`
}

function applyRoadmapFilters(): void {
  const query = state.roadmapQuery.trim().toLocaleLowerCase("zh-CN")
  let visible = 0
  for (const card of root.querySelectorAll<HTMLElement>("[data-roadmap-row]")) {
    const statusMatches = state.roadmapFilter === "全部" || card.dataset["status"] === state.roadmapFilter
    const textMatches = query === "" || (card.dataset["search"] ?? "").includes(query)
    card.hidden = !(statusMatches && textMatches)
    if (!card.hidden) visible += 1
  }
  for (const column of root.querySelectorAll<HTMLElement>("[data-roadmap-column]")) {
    const visibleCards = column.querySelectorAll("[data-roadmap-row]:not([hidden])").length
    const count = column.querySelector<HTMLElement>("[data-stage-count]")
    if (count !== null) count.textContent = String(visibleCards)
    const empty = column.querySelector<HTMLElement>("[data-stage-empty]")
    if (empty !== null) empty.hidden = visibleCards > 0
  }
  const count = root.querySelector<HTMLElement>("#roadmap-visible-count")
  if (count !== null) count.textContent = `${visible} 项显示`
}

function renderRoadmap(): void {
  const statusCounts = new Map<string, number>()
  for (const status of planStatuses) statusCounts.set(status, state.roadmap.filter(item => item.status === status).length)
  const ordered = [...state.roadmap].sort((a, b) => priorities.indexOf(a.priority) - priorities.indexOf(b.priority) || b.updatedAt - a.updatedAt)
  root.innerHTML = `
    <div class="module-intro roadmap-intro">
      <div><div class="eyebrow">DELIVERY PLAN</div><p class="module-lede">路线条目是唯一规划数据源。这里的编辑会同步到其关联架构详情。</p></div>
      <button class="button-primary" type="button" data-action="new-plan">${icon("plus")}新增规划</button>
    </div>
    <div class="toolbar roadmap-toolbar">
      <label class="search-field"><span class="search-glyph" aria-hidden="true"></span><input id="roadmap-search" type="search" maxlength="120" placeholder="搜索规划名称、目标或模块…" value="${escapeHtml(state.roadmapQuery)}" aria-label="搜索后续规划"></label>
      <label class="status-filter-label"><span>状态</span><select id="roadmap-filter" data-roadmap-filter aria-label="按规划状态筛选">
        <option value="全部" ${state.roadmapFilter === "全部" ? "selected" : ""}>全部状态</option>
        ${planStatuses.map(status => `<option value="${escapeHtml(status)}" ${state.roadmapFilter === status ? "selected" : ""}>${escapeHtml(status)} · ${statusCounts.get(status) ?? 0}</option>`).join("")}
      </select></label>
    </div>
    <div class="results-line"><span id="roadmap-visible-count">${state.roadmap.length} 项显示</span><span>${state.roadmap.length} 条规划 · 架构关联实时同步</span></div>
    <div class="roadmap-columns">
      ${stages.map((stage, index) => {
        const stageItems = ordered.filter(item => item.stage === stage)
        return `<section class="roadmap-column" data-roadmap-column>
          <header class="roadmap-column-heading"><div><span class="group-index">${String(index + 1).padStart(2, "0")}</span><h2>${escapeHtml(stage)}</h2></div><span class="column-count" data-stage-count>${stageItems.length}</span></header>
          <div class="roadmap-card-list">${stageItems.map(item => renderPlanCard(item)).join("")}</div>
          <p class="stage-empty" data-stage-empty ${stageItems.length > 0 ? "hidden" : ""}>${stageItems.length === 0 ? "暂未安排事项" : "当前筛选没有匹配项"}</p>
          <button class="column-add" type="button" data-new-plan-stage="${escapeHtml(stage)}">${icon("plus")}添加到${escapeHtml(stage)}</button>
        </section>`
      }).join("")}
    </div>`
  applyRoadmapFilters()
}

function renderPlanCard(item: RoadmapItem): string {
  const architecture = projectForArchitecture(item.architectureId)
  const open = state.expandedRoadmapIds.has(item.id)
  const searchText = [item.title, item.goal, item.details, item.module, item.notes, architecture?.name ?? ""].join(" ").toLocaleLowerCase("zh-CN")
  return `<article class="plan-card" data-roadmap-row data-status="${escapeHtml(item.status)}" data-search="${escapeHtml(searchText)}" data-plan-id="${escapeHtml(item.id)}">
    <div class="plan-card-heading">
      <div class="plan-card-markers"><span class="priority-code priority-${escapeHtml(item.priority.toLowerCase())}">${escapeHtml(item.priority)}</span><span class="plan-module">${escapeHtml(item.module)}</span></div>
      <div class="plan-actions">
        <button class="icon-button quiet" type="button" data-edit-roadmap="${escapeHtml(item.id)}" aria-label="编辑 ${escapeHtml(item.title)}" title="编辑">${icon("edit")}</button>
        <button class="icon-button quiet danger-hover" type="button" data-delete-roadmap="${escapeHtml(item.id)}" aria-label="删除 ${escapeHtml(item.title)}" title="删除">${icon("trash")}</button>
      </div>
    </div>
    <button class="plan-title-toggle" type="button" data-plan-expand="${escapeHtml(item.id)}" aria-expanded="${open}">
      <strong>${escapeHtml(item.title)}</strong><span class="plan-toggle-icon ${open ? "is-open" : ""}">${icon("chevronRight")}</span>
    </button>
    <p class="plan-goal">${escapeHtml(item.goal)}</p>
    <div class="plan-card-meta">
      <span class="architecture-ref" title="关联架构">${icon("branch")}<span>${escapeHtml(architecture?.name ?? "未关联架构")}</span></span>
      <label class="plan-status-control"><span class="sr-only">更新 ${escapeHtml(item.title)} 状态</span><select data-roadmap-status="${escapeHtml(item.id)}" aria-label="更新 ${escapeHtml(item.title)} 状态">${planStatuses.map(status => `<option value="${escapeHtml(status)}" ${item.status === status ? "selected" : ""}>${escapeHtml(status)}</option>`).join("")}</select></label>
    </div>
    <div class="plan-detail" ${open ? "" : "hidden"}>
      <p>${escapeHtml(item.details)}</p>
      ${item.notes ? `<p class="plan-notes"><span>备注</span>${escapeHtml(item.notes)}</p>` : ""}
      ${architecture === undefined ? "" : `<button class="relation-chip plan-architecture-link" type="button" data-nav-arch="${escapeHtml(architecture.id)}">打开关联架构</button>`}
      <div class="plan-path-grid"><section><h4>相关文档</h4>${renderDocPaths(item.docsPaths)}</section><section><h4>相关代码</h4>${renderCodePaths(item.codePaths)}</section></div>
      <div class="plan-timestamps"><span>创建 ${formatDate(item.createdAt)}</span><span>更新 ${formatDate(item.updatedAt)}</span></div>
    </div>
  </article>`
}

function newRoadmapId(): string {
  const value = typeof crypto.randomUUID === "function" ? crypto.randomUUID().replaceAll("-", "") : `${Date.now()}${Math.random().toString(36).slice(2)}`
  return `plan-${value.toLocaleLowerCase("en-US")}`
}

function showRoadmapForm(item?: RoadmapItem, initialStage?: PlanStage, initialArchitectureId?: string): void {
  const editing = item !== undefined
  const selectedArchitectureId = initialArchitectureId ?? item?.architectureId ?? ""
  const field = (name: string, label: string, value: string, options: { type?: string; required?: boolean; max?: number; placeholder?: string } = {}): string => `
    <label class="form-field"><span>${escapeHtml(label)}${options.required ? `<i aria-hidden="true">*</i>` : ""}</span>
    <input name="${escapeHtml(name)}" type="${escapeHtml(options.type ?? "text")}" value="${escapeHtml(value)}" ${options.required ? "required" : ""} ${options.max === undefined ? "" : `maxlength="${options.max}"`} ${options.placeholder === undefined ? "" : `placeholder="${escapeHtml(options.placeholder)}"`}></label>`
  const textarea = (name: string, label: string, value: string, required = false, placeholder = "", rows = 3): string => `
    <label class="form-field form-field-wide"><span>${escapeHtml(label)}${required ? `<i aria-hidden="true">*</i>` : ""}</span>
    <textarea name="${escapeHtml(name)}" rows="${rows}" maxlength="${name === "details" ? 4000 : name === "notes" ? 2000 : name === "goal" ? 500 : 5200}" ${required ? "required" : ""} placeholder="${escapeHtml(placeholder)}">${escapeHtml(value)}</textarea></label>`

  roadmapDialog.innerHTML = `
    <form class="roadmap-form" novalidate>
      <header class="dialog-heading"><div><div class="eyebrow">ROADMAP ITEM</div><h2 id="roadmap-dialog-title">${editing ? "编辑规划" : "新增规划"}</h2></div><button class="icon-button quiet" type="button" data-dialog-close aria-label="关闭">${icon("x")}</button></header>
      <div class="dialog-body">
        <div class="form-grid">
          ${field("title", "规划名称", item?.title ?? "", { required: true, max: 120, placeholder: "例如：完成 SubApp 行为验收" })}
          <label class="form-field"><span>研发阶段<i aria-hidden="true">*</i></span><select name="stage" required data-pi-select aria-label="研发阶段">${stages.map(stage => `<option value="${escapeHtml(stage)}" ${(item?.stage ?? initialStage ?? stages[0]) === stage ? "selected" : ""}>${escapeHtml(stage)}</option>`).join("")}</select></label>
          ${textarea("goal", "规划目标", item?.goal ?? "", true, "希望达到什么结果？", 2)}
          ${textarea("details", "具体内容 / 技术设计思路", item?.details ?? "", true, "描述范围、技术方案和完成标准…", 5)}
          <label class="form-field"><span>优先级<i aria-hidden="true">*</i></span><select name="priority" required data-pi-select aria-label="优先级">${priorities.map(priority => `<option value="${priority}" ${(item?.priority ?? "P2") === priority ? "selected" : ""}>${priority}</option>`).join("")}</select></label>
          <label class="form-field"><span>当前状态<i aria-hidden="true">*</i></span><select name="status" required data-pi-select aria-label="当前状态">${planStatuses.map(status => `<option value="${escapeHtml(status)}" ${(item?.status ?? "未开始") === status ? "selected" : ""}>${escapeHtml(status)}</option>`).join("")}</select></label>
          ${field("module", "所属模块", item?.module ?? (projectForArchitecture(selectedArchitectureId)?.name ?? "待归属"), { required: true, max: 80, placeholder: "架构或产品模块" })}
          <label class="form-field"><span>关联架构</span><select name="architectureId" data-pi-select aria-label="关联架构"><option value="">暂不关联</option>${state.architectures.map(architecture => `<option value="${escapeHtml(architecture.id)}" ${selectedArchitectureId === architecture.id ? "selected" : ""}>${escapeHtml(architecture.name)}</option>`).join("")}</select></label>
          ${textarea("docsPaths", "相关文档路径（每行一项）", item?.docsPaths.join("\n") ?? "", false, "docs/核心架构设计/技术方案.md", 2)}
          ${textarea("codePaths", "相关代码路径（每行一项）", item?.codePaths.join("\n") ?? "", false, "apps/desktop/src/main/...", 2)}
          ${textarea("notes", "备注", item?.notes ?? "", false, "补充说明或核实边界…", 2)}
        </div>
        <p id="roadmap-form-error" class="form-error" role="alert" hidden></p>
        <p class="form-help">文档路径应位于 docs/。新建和修改会写入本地托管记录，并显示创建与更新时间。</p>
        ${editing ? `<div class="record-dates"><span>创建 ${formatDate(item.createdAt)}</span><span>上次更新 ${formatDate(item.updatedAt)}</span></div>` : ""}
      </div>
      <footer class="dialog-footer"><button class="button-secondary" type="button" data-dialog-close>取消</button><button class="button-primary" type="submit">${editing ? "保存更改" : "创建规划"}</button></footer>
    </form>`

  const closeDialog = (): void => roadmapDialog.close()
  for (const close of roadmapDialog.querySelectorAll<HTMLButtonElement>("[data-dialog-close]")) close.addEventListener("click", closeDialog)
  roadmapDialog.addEventListener("click", event => { if (event.target === roadmapDialog) closeDialog() }, { once: true })
  const form = roadmapDialog.querySelector<HTMLFormElement>(".roadmap-form")!
  form.addEventListener("submit", event => {
    event.preventDefault()
    void submitRoadmapForm(form, item)
  })
  window.PiIcons?.mount(roadmapDialog)
  window.PiControls?.mount(roadmapDialog)
  roadmapDialog.showModal()
  form.querySelector<HTMLInputElement>("[name=title]")?.focus()
}

function parsePathLines(value: string, docsOnly: boolean): string[] {
  const paths = value.split(/\r?\n/).map(path => path.trim()).filter(Boolean)
  if (paths.length > 20) throw new Error("每类关联路径最多填写 20 项。")
  for (const path of paths) {
    if (path.length > 256 || path.startsWith("/") || path.includes("\\") || path.split("/").includes(".."))
      throw new Error("路径必须是工作区内的相对路径，且不超过 256 个字符。")
    if (docsOnly && !path.startsWith("docs/")) throw new Error("文档路径必须以 docs/ 开头。")
  }
  return [...new Set(paths)]
}

async function submitRoadmapForm(form: HTMLFormElement, previous?: RoadmapItem): Promise<void> {
  const formError = form.querySelector<HTMLElement>("#roadmap-form-error")!
  const submit = form.querySelector<HTMLButtonElement>("button[type=submit]")!
  formError.hidden = true
  if (!form.reportValidity()) return
  const formData = new FormData(form)
  const value = (name: string): string => safeText(formData.get(name)).trim()
  let docsPaths: string[]
  let codePaths: string[]
  try {
    docsPaths = parsePathLines(value("docsPaths"), true)
    codePaths = parsePathLines(value("codePaths"), false)
  } catch (error) {
    formError.textContent = error instanceof Error ? error.message : "路径格式无效。"
    formError.hidden = false
    return
  }
  const item = {
    id: previous?.id ?? newRoadmapId(),
    title: value("title"),
    stage: value("stage") as PlanStage,
    goal: value("goal"),
    details: value("details"),
    priority: value("priority") as RoadmapItem["priority"],
    status: value("status") as PlanStatus,
    module: value("module"),
    architectureId: value("architectureId"),
    docsPaths,
    codePaths,
    notes: value("notes"),
  }
  submit.disabled = true
  submit.textContent = "正在保存…"
  try {
    const result = await callService<{ ok: boolean }>("save_roadmap", {
      item,
      ...(previous === undefined ? {} : { expectedUpdatedAt: previous.updatedAt }),
    })
    if (!result.ok) {
      formError.textContent = "这条规划已在其他位置更新。请关闭窗口并刷新后再编辑。"
      formError.hidden = false
      return
    }
    roadmapDialog.close()
    await loadRecords()
    renderView()
    showToast(previous === undefined ? "规划已创建并保存" : "规划更改已保存")
  } catch (error) {
    formError.textContent = error instanceof Error ? error.message : "保存失败，请稍后重试。"
    formError.hidden = false
  } finally {
    submit.disabled = false
    submit.textContent = previous === undefined ? "创建规划" : "保存更改"
  }
}

async function updateRoadmapStatus(id: string, status: PlanStatus, select: HTMLSelectElement): Promise<void> {
  const previous = state.roadmap.find(item => item.id === id)
  if (previous === undefined || previous.status === status) return
  select.disabled = true
  try {
    const result = await callService<{ ok: boolean }>("save_roadmap", {
      item: {
        id: previous.id,
        title: previous.title,
        stage: previous.stage,
        goal: previous.goal,
        details: previous.details,
        priority: previous.priority,
        status,
        module: previous.module,
        architectureId: previous.architectureId,
        docsPaths: previous.docsPaths,
        codePaths: previous.codePaths,
        notes: previous.notes,
      },
      expectedUpdatedAt: previous.updatedAt,
    })
    if (!result.ok) {
      await loadRecords()
      renderView()
      showToast("规划已在其他位置更新，已载入最新记录。", "error")
      return
    }
    await loadRecords()
    renderView()
    showToast("规划状态已保存")
  } catch (error) {
    select.disabled = false
    select.value = previous.status
    showToast(error instanceof Error ? error.message : "状态更新失败。", "error")
  }
}

async function deleteRoadmapItem(id: string): Promise<void> {
  const item = state.roadmap.find(candidate => candidate.id === id)
  if (item === undefined) return
  const accepted = window.PiControls === undefined
    ? window.confirm(`删除规划“${item.title}”？此操作无法撤销。`)
    : await window.PiControls.dialog({ title: "删除这条规划？", message: `“${item.title}”将从路线图和关联架构详情中移除。此操作无法撤销。`, confirmLabel: "删除规划" })
  if (accepted !== true) return
  try {
    const result = await callService<{ ok: boolean }>("delete_roadmap", { id, expectedUpdatedAt: item.updatedAt })
    if (!result.ok) {
      await loadRecords()
      renderView()
      showToast("规划已在其他位置更新，已载入最新记录。", "error")
      return
    }
    state.expandedRoadmapIds.delete(id)
    await loadRecords()
    renderView()
    showToast("规划已删除")
  } catch (error) {
    showToast(error instanceof Error ? error.message : "删除失败。", "error")
  }
}

function toggleDocDirectory(path: string): void {
  if (state.expandedDocDirs.has(path)) state.expandedDocDirs.delete(path)
  else state.expandedDocDirs.add(path)
  renderDocTree()
  if (state.activeView === "document" && state.activeDocPath === "") renderDocumentHome()
}

function navigateToArchitecture(id: string, reveal = false): void {
  if (projectForArchitecture(id) === undefined) return
  state.selectedArchitectureId = id
  if (reveal) state.activeView = "architecture"
  renderView()
  const target = [...root.querySelectorAll<HTMLButtonElement>("[data-arch-select]")].find(button => button.dataset["archSelect"] === id)
  target?.focus({ preventScroll: true })
}

async function copyPath(path: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText !== undefined) await navigator.clipboard.writeText(path)
    else {
      const input = document.createElement("textarea")
      input.value = path
      input.setAttribute("readonly", "")
      input.style.position = "fixed"
      input.style.opacity = "0"
      document.body.append(input)
      input.select()
      const copied = document.execCommand("copy")
      input.remove()
      if (!copied) throw new Error("系统未允许复制到剪贴板。")
    }
    showToast("路径已复制")
  } catch {
    showToast("复制失败，请选择并复制路径。", "error")
  }
}

function handleClick(event: MouseEvent): void {
  const target = event.target instanceof Element ? event.target : undefined
  if (target === undefined) return

  const viewButton = target.closest<HTMLButtonElement>("button[data-view]")
  if (viewButton !== null) {
    state.activeView = viewButton.dataset["view"] as View
    renderView()
    return
  }

  if (target.closest("#docs-home") !== null) {
    state.activeView = "document"
    state.activeDocPath = ""
    state.activeDocContent = null
    renderView()
    return
  }
  if (target.closest("#docs-refresh") !== null) {
    documentCache.clear()
    void refreshDocTree()
    if (state.activeView === "document" && state.activeDocPath !== "") void openDocument(state.activeDocPath, "", true)
    return
  }
  if (target.closest("#refresh-data") !== null || target.closest("[data-action=refresh]") !== null) {
    void refreshHub()
    return
  }

  const docDirectory = target.closest<HTMLElement>("[data-doc-dir]")
  if (docDirectory !== null) {
    toggleDocDirectory(docDirectory.dataset["docDir"] ?? "")
    return
  }
  const docButton = target.closest<HTMLElement>("[data-open-doc]")
  if (docButton !== null) {
    void openDocument(docButton.dataset["openDoc"] ?? "")
    return
  }
  const markdownLink = target.closest<HTMLAnchorElement>("a[data-doc-path]")
  if (markdownLink !== null) {
    event.preventDefault()
    const path = markdownLink.dataset["docPath"] ?? ""
    const hash = markdownLink.dataset["docHash"] ?? ""
    if (path === state.activeDocPath && hash !== "") scrollToDocHash(hash)
    else void openDocument(path, hash)
    return
  }
  const outlineLink = target.closest<HTMLButtonElement>("[data-doc-heading]")
  if (outlineLink !== null) {
    document.getElementById(outlineLink.dataset["docHeading"] ?? "")?.scrollIntoView({ behavior: "smooth", block: "start" })
    return
  }

  const action = target.closest<HTMLElement>("[data-action]")?.dataset["action"]
  if (action === "new-plan") {
    showRoadmapForm()
    return
  }
  if (action === "reload-document") {
    documentCache.delete(state.activeDocPath)
    void openDocument(state.activeDocPath, "", true)
    return
  }

  const copy = target.closest<HTMLElement>("[data-copy-path]")
  if (copy !== null) {
    void copyPath(copy.dataset["copyPath"] ?? "")
    return
  }

  const navigate = target.closest<HTMLElement>("[data-nav-arch]")
  if (navigate !== null) {
    navigateToArchitecture(navigate.dataset["navArch"] ?? "", true)
    return
  }
  const architecture = target.closest<HTMLElement>("[data-arch-select]")
  if (architecture !== null) {
    navigateToArchitecture(architecture.dataset["archSelect"] ?? "")
    return
  }

  const newForArchitecture = target.closest<HTMLElement>("[data-new-plan-for]")
  if (newForArchitecture !== null) {
    showRoadmapForm(undefined, undefined, newForArchitecture.dataset["newPlanFor"])
    return
  }
  const newForStage = target.closest<HTMLElement>("[data-new-plan-stage]")
  if (newForStage !== null) {
    showRoadmapForm(undefined, newForStage.dataset["newPlanStage"] as PlanStage)
    return
  }
  const edit = target.closest<HTMLElement>("[data-edit-roadmap]")
  if (edit !== null) {
    const item = state.roadmap.find(candidate => candidate.id === edit.dataset["editRoadmap"])
    if (item !== undefined) showRoadmapForm(item)
    return
  }
  const remove = target.closest<HTMLElement>("[data-delete-roadmap]")
  if (remove !== null) {
    void deleteRoadmapItem(remove.dataset["deleteRoadmap"] ?? "")
    return
  }
  const expand = target.closest<HTMLButtonElement>("[data-plan-expand]")
  if (expand !== null) {
    const id = expand.dataset["planExpand"] ?? ""
    const body = expand.closest(".plan-card")?.querySelector<HTMLElement>(".plan-detail")
    if (body !== null && body !== undefined) {
      body.hidden = !body.hidden
      expand.setAttribute("aria-expanded", String(!body.hidden))
      expand.querySelector(".plan-toggle-icon")?.classList.toggle("is-open", !body.hidden)
      if (body.hidden) state.expandedRoadmapIds.delete(id)
      else state.expandedRoadmapIds.add(id)
    }
    return
  }
}

function handleInput(event: Event): void {
  const input = event.target
  if (!(input instanceof HTMLInputElement)) return
  if (input.id === "feature-search") {
    state.featureQuery = input.value
    applyFeatureFilters()
  } else if (input.id === "roadmap-search") {
    state.roadmapQuery = input.value
    applyRoadmapFilters()
  }
}

function handleChange(event: Event): void {
  const target = event.target
  if (target instanceof HTMLSelectElement && target.dataset["roadmapStatus"] !== undefined) {
    void updateRoadmapStatus(target.dataset["roadmapStatus"] ?? "", target.value as PlanStatus, target)
  } else if (target instanceof HTMLSelectElement && target.hasAttribute("data-roadmap-filter")) {
    state.roadmapFilter = target.value as PlanStatus | "全部"
    applyRoadmapFilters()
  }
}

document.addEventListener("click", handleClick)
root.addEventListener("input", handleInput)
root.addEventListener("change", handleChange)
window.PiIcons?.mount(document)
void refreshHub()

function renderDocumentHome(): void {
  const total = countDocFiles(state.docsTree)
  const categories = state.docsTree.filter(node => node.kind === "directory")
  const core = categories.find(node => node.kind === "directory" && node.name === "核心架构设计")
  const coreDocs = core?.kind === "directory" ? core.children.filter((node): node is Extract<DocNode, { kind: "file" }> => node.kind === "file") : []
  root.innerHTML = `
    <div class="document-home">
      <div class="document-home-heading"><div><div class="eyebrow">DOCUMENT LIBRARY</div><h2>WorkPi 项目资料</h2><p>从本地 docs/ 按需读取 Markdown。原始文件只读，文档内容不会复制进首页。</p></div><span class="readonly-badge"><span class="read-only-mark">RO</span>只读</span></div>
      <div class="document-facts"><span><strong>${total}</strong> 篇 Markdown</span><span><strong>${categories.length}</strong> 个资料目录</span><code>docs/</code></div>
      <section class="document-section">
        <div class="section-title-row"><div><span class="eyebrow">CORE ARCHITECTURE</span><h3>核心架构设计</h3></div><span class="section-count">${coreDocs.length} 篇</span></div>
        <p class="document-section-copy">Agent Harness、pi-durable 运行时、扩展边界与平台演进方案。</p>
        <div class="featured-doc-list">${coreDocs.map(node => `<button class="featured-doc" type="button" data-open-doc="${escapeHtml(node.path)}"><span>${icon("file")}</span><span>${escapeHtml(node.name.replace(/\.md$/i, ""))}</span>${icon("chevronRight", "pi-icon link-arrow")}</button>`).join("")}</div>
      </section>
      <section class="document-section">
        <div class="section-title-row"><div><span class="eyebrow">WORKSPACE DOCS</span><h3>其他资料目录</h3></div><span class="section-count">${categories.length} 个目录</span></div>
        <div class="document-category-list">${categories.filter(node => node.name !== "核心架构设计").map(node => node.kind === "directory" ? `<button class="document-category" type="button" data-doc-dir="${escapeHtml(node.path)}"><span>${icon("folder")}</span><strong>${escapeHtml(node.name)}</strong><span>${countDocFiles(node.children)} 篇</span>${icon("chevronRight", "pi-icon link-arrow")}</button>` : "").join("") || `<p class="muted-copy">其他文档以目录树形式呈现在左侧。</p>`}</div>
      </section>
      <p class="document-footnote">选择左侧文档标题，或从当前实现 / 架构 / 规划记录打开关联资料。</p>
    </div>`
}

function renderDocument(): void {
  if (state.activeDocPath === "") {
    renderDocumentHome()
    return
  }
  if (state.activeDocContent === null) {
    root.innerHTML = `<div class="document-loading">${icon("spinner")}<span>正在读取 ${escapeHtml(state.activeDocPath)}</span></div>`
    return
  }

  const rendered = renderMarkdown(state.activeDocContent, state.activeDocPath)
  const title = state.activeDocPath.split("/").at(-1)?.replace(/\.md$/i, "") ?? state.activeDocPath
  const outline = rendered.headings.filter(heading => heading.level <= 3)
  root.innerHTML = `
    <div class="document-reader">
      <div class="document-reader-header">
      <div class="document-pathline"><span class="readonly-badge"><span class="read-only-mark">RO</span>只读</span><code>${escapeHtml(state.activeDocPath)}</code></div>
        <div class="document-actions"><span>Markdown</span><button class="icon-button quiet" type="button" data-action="reload-document" aria-label="重新读取文档" title="重新读取">${icon("refresh")}</button></div>
      </div>
      <div class="document-reader-layout">
        <article class="markdown-body" aria-label="${escapeHtml(title)}">${rendered.html}</article>
        <aside class="document-outline" aria-label="本文目录">
          <div class="outline-heading">本文目录</div>
          ${outline.length === 0 ? `<p class="muted-copy">没有标题</p>` : `<nav>${outline.map(heading => `<button class="outline-link outline-level-${heading.level}" type="button" data-doc-heading="${escapeHtml(heading.id)}">${escapeHtml(heading.text)}</button>`).join("")}</nav>`}
        </aside>
      </div>
    </div>`
  window.PiIcons?.mount(root)
}

async function openDocument(path: string, hash = "", reload = false): Promise<void> {
  if (!path.startsWith("docs/") || !path.toLocaleLowerCase("en-US").endsWith(".md")) {
    showToast("只读文档中心仅支持 docs/ 中的 Markdown。", "error")
    return
  }
  state.activeView = "document"
  state.activeDocPath = path
  const cached = reload ? undefined : documentCache.get(path)
  state.activeDocContent = cached ?? null
  for (const directory of docAncestors(path)) state.expandedDocDirs.add(directory)
  renderDocTree()
  renderView()
  if (cached !== undefined) {
    scrollToDocHash(hash)
    return
  }
  try {
    const content = await window.piSubapp.workspace.readText(path)
    if (state.activeDocPath !== path) return
    state.activeDocContent = content
    documentCache.set(path, content)
    renderView()
    scrollToDocHash(hash)
  } catch (error) {
    if (state.activeDocPath !== path) return
    state.activeDocContent = `# 无法读取文档\n\n${error instanceof Error ? error.message : "文件可能已移动或读取权限已失效。"}`
    renderView()
    showToast("文档读取失败，请刷新目录后重试。", "error")
  }
}

const documentCache = new Map<string, string>()

function docAncestors(path: string): string[] {
  const segments = path.split("/")
  const ancestors: string[] = []
  for (let index = 1; index < segments.length - 1; index += 1) ancestors.push(segments.slice(0, index + 1).join("/"))
  return ancestors
}

function scrollToDocHash(hash: string): void {
  if (hash === "") return
  let decoded = hash
  try { decoded = decodeURIComponent(hash) } catch { /* keep the literal fragment */ }
  const normalized = decoded.normalize("NFKC").toLocaleLowerCase("zh-CN").replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "")
  const target = document.getElementById(normalized)
  target?.scrollIntoView({ behavior: "smooth", block: "start" })
}
