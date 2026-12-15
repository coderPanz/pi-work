/** Only use a delta when both versions were fully available to the organizer. */
export function knowledgeChangeExcerpt(previous: string, current: string): { before: string; after: string } | undefined {
  if (previous.length > 24000 || current.length > 24000 || previous === current) return undefined
  let start = 0
  const limit = Math.min(previous.length, current.length)
  while (start < limit && previous[start] === current[start]) start++
  let oldEnd = previous.length
  let newEnd = current.length
  while (oldEnd > start && newEnd > start && previous[oldEnd - 1] === current[newEnd - 1]) { oldEnd--; newEnd-- }
  // Include surrounding text, and both sides of deletions and replacements.
  const contextStart = Math.max(0, start - 400)
  const before = previous.slice(contextStart, Math.min(previous.length, oldEnd + 400))
  const after = current.slice(contextStart, Math.min(current.length, newEnd + 400))
  if (before.length + after.length > 6000 || before.length + after.length >= current.length * 0.7) return undefined
  return { before, after }
}

/** Split without losing characters; prefer line boundaries without requiring them. */
export function knowledgeChunks(content: string, limit = 24000): string[] {
  if (!Number.isSafeInteger(limit) || limit < 2) throw new Error("分段大小无效。")
  const chunks: string[] = []
  let offset = 0
  while (offset < content.length) {
    let end = Math.min(offset + limit, content.length)
    if (end < content.length) {
      const newline = content.lastIndexOf("\n", end - 1)
      if (newline >= offset + Math.floor(limit / 2)) end = newline + 1
      else if (/[\uD800-\uDBFF]/u.test(content[end - 1]!) && /[\uDC00-\uDFFF]/u.test(content[end]!)) end--
    }
    chunks.push(content.slice(offset, end))
    offset = end
  }
  return chunks
}
