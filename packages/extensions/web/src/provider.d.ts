/** 固定版本的上游搜索接口。 */
export type SearchProvider = string
export const SEARCH_PROVIDERS: readonly string[]
export function search(query: string, options?: {
  provider?: SearchProvider
  numResults?: number
  recencyFilter?: "day" | "week" | "month" | "year"
  domainFilter?: string[]
  signal?: AbortSignal
}): Promise<{
  provider: string
  answer: string
  results: Array<{ title: string; url: string; snippet: string }>
  providerResponses?: Array<{ provider: string; answer: string }>
  providerErrors?: Array<{ provider: string; error: string }>
}>
