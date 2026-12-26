import type { PreloadExtensionInvoke } from "./types.ts"
import { createYachPreloadExtension } from "./yach.ts"

/** 可选扩展 API 的 preload 组合入口；新增业务扩展在这里挂载，不修改 preload 核心。 */
export function createPreloadExtensions(invoke: PreloadExtensionInvoke): { features: readonly string[]; api: Record<string, unknown> } {
  const extensions = [createYachPreloadExtension(invoke)]
  return {
    features: extensions.flatMap(extension => extension.features),
    api: Object.assign({}, ...extensions.map(extension => extension.api)) as Record<string, unknown>,
  }
}
