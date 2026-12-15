import { useCallback, useEffect, useRef, useState } from "react"
import type { KnowledgeCard } from "@pi/shared-types"
import { invoke } from "../ipc.ts"

export function useKnowledgeCards(refreshKey: string) {
  const [cards, setCards] = useState<readonly KnowledgeCard[]>([])
  const [nextOffset, setNextOffset] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>()
  const generation = useRef(0)
  const load = useCallback(async (offset: number) => {
    const current = ++generation.current
    setLoading(true); setError(undefined)
    try {
      const result = await invoke("knowledge.cards", { offset })
      if (current !== generation.current) return
      setCards(previous => offset === 0 ? result.cards : [...previous, ...result.cards])
      setNextOffset(result.nextOffset)
    } catch (cause) { if (current === generation.current) setError(cause instanceof Error ? cause.message : "无法读取知识卡片。") }
    finally { if (current === generation.current) setLoading(false) }
  }, [])
  useEffect(() => { void load(0); return () => { generation.current += 1 } }, [load, refreshKey])
  return { cards, nextOffset, loading, error, load }
}
