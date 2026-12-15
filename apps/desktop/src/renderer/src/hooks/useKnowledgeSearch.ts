import { useEffect, useState } from "react"
import type { KnowledgeSearchItem } from "@pi/shared-types"
import { invoke } from "../ipc.ts"

/** 搜索结果独立于侧栏文档树，避免输入时改变导航内容。 */
export function useKnowledgeSearch(query: string) {
  const [state, setState] = useState<{ query: string; results: readonly KnowledgeSearchItem[]; truncated: boolean; error?: string }>()
  const value = query.trim()
  useEffect(() => {
    if (!value) return
    let active = true
    const timer = window.setTimeout(() => {
      void invoke("knowledge.search", { query: value }).then(result => {
        if (active) setState({ query: value, results: result.results, truncated: result.truncated })
      }, error => {
        if (active) setState({ query: value, results: [], truncated: false, error: error instanceof Error ? error.message : "搜索失败，请重试。" })
      })
    }, 200)
    return () => { active = false; window.clearTimeout(timer) }
  }, [value])
  return { results: state?.query === value ? state.results : [], truncated: state?.query === value && state.truncated, error: state?.query === value ? state.error : undefined, loading: Boolean(value) && state?.query !== value }
}
