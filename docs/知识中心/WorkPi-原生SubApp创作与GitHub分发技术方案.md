# WorkPi 原生 SubApp 创作与 GitHub 分发技术方案

状态：草案
日期：2026-12-19

## 1. 结论

WorkPi 负责 SubApp 的创作、构建与运行；用户可选择将源码和 WorkPi 构建产物发布到 GitHub。其他用户从 GitHub Release 下载 `.wpi`，经完整性、签名、兼容性和权限校验后安装。

这是一条 WorkPi 原生应用的分发链路，不是通用插件市场：

- 安装端不克隆源码、不执行 npm install、不构建任意仓库。
- 首版只支持 WorkPi 构建器产出的 package，不提供自动更新、私有仓库或中央商店。
- 当前方案可行，但实现前必须先闭环 6 个 P0：发布签名与首次信任、正式版本来源与完整预检、构建快照排除 `.git`、`.wpi` 归档安全、GitHub 认证与发布事务、确认前仅 staging 不落库。

## 2. 流程

```mermaid
flowchart LR
  U[用户需求] --> A[Agent 生成源码]
  A --> S[subapps/packageId 项目]
  S --> B[WorkPi 构建与校验]
  B --> P[签名 + hash 安装包]
  P --> L[本机安装]
  S -->|用户确认| G[GitHub 源码仓库]
  P -->|用户确认| R[GitHub Release .wpi]
  R --> I[下载与预检]
  I --> C[信任、权限、兼容确认]
  C --> X[安装到隔离 Runtime]
```

### 2.1 创作与本机使用

- Agent 在 `<workspace>/subapps/<packageId>/` 生成源码，沿用现有 inspect、diagnose、构建、安装候选和 capability 授权流程。
- 源码目录、安装实例和不可变 package 分离管理。
- Agent 不能绕过 manifest 校验、隔离构建和安装确认。

### 2.2 发布到 GitHub

- 一个公开仓库对应一个 `packageId`；仓库根目录含 `manifest.json`、`ui/`、`service/` 和项目说明。
- 发布源码必须基于与本次构建相同的冻结快照，不能直接推送工作区最新状态。
- 构建快照需排除 `.git`、`.DS_Store`、编辑器缓存等；当前快照工具会复制全部普通文件，`.git` 容易触发 20 MB / 10000 文件上限。
- 发布前展示文件清单，并检查 `.env`、私钥、token、本地数据库、日志等敏感内容。
- 认证采用 OAuth Device Flow 或 PAT；token 存入 `safeStorage`，不进入日志、remote URL 或命令行参数。
- 发布顺序：本地校验与确认 → 创建/确认仓库 → 推送源码 → 上传 `.wpi` → 创建 Release；失败可重试，不留下不完整资产。
- Release tag 使用 `v<packageVersion>`；同一版本不允许不同 hash。
- GitHub Release 资产可删除重传，并非天然不可变。建议开启 Immutable Releases；安装端始终以本地重算 hash 和已 pin 签名为准。
- 未登录 GitHub API 约 60 次/小时限流，需给出明确提示；下载重定向仅允许受支持域名（如 `objects.githubusercontent.com`）。

### 2.3 从 GitHub 安装

安装入口接受公开仓库或明确 Release 地址，只下载 `.wpi` 附件。

**归档规范 `.wpi archive v1`：**

- ZIP 容器，根目录即 package 根目录，固定包含 `manifest.json`、`ui/`、`service/` 及允许的静态资源。
- 拒绝绝对路径、`..` 越界、重复路径、大小写/Unicode 冲突、符号链接、硬链接、设备文件、嵌套压缩包。
- 限制下载大小、单文件与解压总大小（≤ 20 MB）、文件数、目录深度，防压缩炸弹。
- 解压到隔离 staging 目录后校验，禁止直接解压到 package store 或安装目录。
- 元数据文件（`.package-hash`、`.package-hash-version`、`.package-signature.json`）的处理方式在协议中固定。
- Release asset 命名建议 `<packageId>-<packageVersion>.wpi`。

**预检顺序：**

1. 校验来源与下载约束。
2. 解压到 staging，校验 manifest、入口和文件安全。
3. 本机重算 package hash 并验证签名，不信任 Release 声明的 hash。
4. 校验 Host 版本、`formatVersion`、`apiVersion`、共享模块、capability；升级时校验 schema 与迁移连续性。
5. 展示仓库、Release、package id/version/hash、公钥指纹与信任状态、源码链接、请求权限。
6. 用户确认首次信任与权限后，才原子写入不可变 package store 并创建/消费安装候选，复用安装记录与隔离 Runtime。

**事务边界：** 用户确认前远程包只能存在于带过期清理的 staging 目录，不得先 `publish` 到不可变 store；拒绝或过期后清理 staging。

没有有效 Release 包的仓库直接提示不可安装，不自动克隆或猜测构建。

安装记录额外保存 `owner/repo`、`releaseId`、`tag`、`assetId`、附件名与下载来源。`packageId` 不是全局唯一命名空间；升级关系绑定 `packageId + 已 pin 发布者密钥 + GitHub 来源`，来源或密钥变化必须单独确认。

### 2.4 更新

- 首版仅手动检查更新和确认安装，不静默升级。
- 使用严格 semver 比较（含 prerelease 规则）。
- 新增 capability/scope、迁移、密钥变化、来源变化需单独说明；授权不能静默扩大。
- 同版本不同 hash 视为发布冲突拒绝。
- 升级失败保留旧版本、旧数据和回滚路径。

## 3. 兼容性契约

安装和升级共用统一 `preflightSubappPackage()`，检查顺序：归档安全 → manifest → hash → 签名/信任 → Host/API/共享模块版本 → capability → 存储迁移 → 升级来源关系。

关键契约：

- `formatVersion`：不认识的格式拒绝。
- `apiVersion`：不兼容变更提高版本并拒绝或迁移。
- `minimumHostVersion`：首次安装和升级都检查。当前 `package.json` 与 `platform.ts` 默认 Host 版本为 `0.0.0`，实现前必须改为正式版本来源。
- `capabilities`：只允许显式声明且用户授权的能力；新宿主能力不自动授予旧安装。
- `storageSchemaVersion` / `storageMigrations`：迁移缺失、不连续或不支持时拒绝升级。
- 共享模块需校验最低版本；UI 不得依赖宿主内部文件或 Node/Electron API。

现有 `upgrade-compatibility.ts` 只检查 `packageId`、`apiVersion` 严格相等、`minimumHostVersion` 和 schema 下限，尚缺 `formatVersion`、迁移连续性、capability 差异、目标签名与来源、目标 hash 校验，需由 preflight 补齐。

## 4. 签名与信任

- 远程 Release 必须签名；发布签名密钥与本机开发签名密钥分离。
- 当前本机密钥由 `safeStorage` 加密，仅本机可解密，`keyId` 为 `local-...`，不能直接作为跨设备发布身份。
- 签名信封包含 `algorithm`、`keyId`、`publicKey`、`signature`；签名覆盖 packageHash 以及 `packageId`、`packageVersion`；`keyId` 由公钥哈希派生以便核对指纹。
- 现有签名文件没有公钥字段，`SubappPackageTrustStore.verify()` 遇到未知 key 直接报错，不能支撑“未信任候选等待 pin”，需新增远程预检路径。
- 首次安装展示公钥指纹和仓库来源，由用户明确信任并 pin；不能因附件自带公钥就自动信任。
- 后续版本必须匹配已 pin 公钥；密钥轮换需原密钥签署声明或用户重新确认。
- 仓库地址与 package 无密码学绑定，包可被复制到其他仓库；来源变化靠安装记录与确认提示。
- 签名只证明内容与密钥匹配，不代表安全审查；权限仍由用户授权。

## 5. 现有实现与待补工作

| 能力 | 现状 | 待补 |
|---|---|---|
| Agent 创建源码 | 模板、检查、诊断、安装候选已有 | 发布前文件审阅与敏感检查 |
| 源码构建 | 隔离构建、manifest、hash、不可变存储已有 | 归档导出；快照排除 `.git`；基于构建快照发布 |
| 安装与授权 | 候选确认、安装记录、capability grant 已有 | 远程包 staging 与确认后落库 |
| 签名信任 | Ed25519、本机发布者注册表已有 | 发布公钥、首次 pin、来源绑定、密钥轮换 |
| 版本兼容 | 字段与基础升级检查已有；Host 版本为 `0.0.0` | 正式版本来源、统一 preflight、迁移与授权差异 |
| GitHub 发布 | 无 | 认证、token 存储、发布流程与失败恢复 |
| GitHub 安装 | 无 | Release 查询、下载、归档解压与预检 |
| 更新来源 | 仅 package id/version/hash | GitHub 来源记录、手动检查更新 |

相关文件：`apps/desktop/src/main/subapps/authoring-tool.ts`、`package-store.ts`、`package-trust.ts`、`publisher-registry.ts`、`local-signing.ts`、`upgrade-compatibility.ts`、`packages/shared-types/src/subapps.ts`、`apps/desktop/build/subapp-snapshot.c`。

## 6. 实施顺序

1. **协议基线**：冻结 `.wpi archive v1`、签名信封、preflight 契约和错误码；统一 WorkPi 版本来源；补充威胁模型。
2. **本地归档**：快照排除规则、归档导出/导入、签名 pin、恶意归档测试。
3. **信任与预检**：`preflightSubappPackage()`、未信任候选、撤销/轮换、staging 清理与确认后落库。
4. **GitHub 发布**：认证与 token 存储、快照发布、敏感文件检查、Release 创建与重试。
5. **远程安装与更新**：Release 下载、来源记录、手动更新、权限/迁移差异确认与回滚。

验收重点：跨设备 `.wpi` 首次信任安装、恶意归档被拒、同版本异 hash 被拒、来源/密钥变化需确认、用户拒绝后无残留 package、升级失败可恢复。
