import { getPaginatedWindow, normalizeCursorPagination } from "@/lib/server/pagination/cursor"

const STATUSES = ["active", "future", "completed"] as const

/**
 * Applies the `status`, `paginate`, `limit`, `cursor` and `highlightId` query
 * parameters to a ranked list. An item's rank is its index in STATUSES.
 */
export function listResponse<T>(
  items: T[],
  searchParams: URLSearchParams,
  { rankOf, contains, serialize }: {
    rankOf: (item: T) => number
    contains: (item: T, id: string) => boolean
    serialize: (item: T) => unknown
  }
): Record<string, unknown> {
  const status = STATUSES.findIndex((name) => name === searchParams.get("status"))
  const paginate = searchParams.get("paginate") === "true"
  if (!paginate && status === -1) return { data: items.map(serialize) }

  const statusCounts = Object.fromEntries(
    STATUSES.map((name, rank) => [name, items.filter((item) => rankOf(item) === rank).length])
  )
  const matching = status === -1 ? items : items.filter((item) => rankOf(item) === status)
  if (!paginate) return { data: matching.map(serialize), statusCounts }

  const { limit, cursor } = normalizeCursorPagination({
    limitParam: searchParams.get("limit"),
    cursorParam: searchParams.get("cursor"),
  })
  const highlightId = searchParams.get("highlightId")
  const { pageItems, nextCursor } = getPaginatedWindow(matching, limit, cursor, {
    highlightIndex: highlightId ? matching.findIndex((item) => contains(item, highlightId)) : -1,
  })
  return {
    data: pageItems.map(serialize),
    pageInfo: { nextCursor, hasMore: nextCursor !== null },
    statusCounts,
  }
}
