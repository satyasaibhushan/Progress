import { getPaginatedWindow, normalizeCursorPagination } from "@/lib/server/pagination/cursor"

const STATUSES = ["active", "future", "completed"] as const

/**
 * Applies the `status`, `paginate`, `limit`, `cursor` and `highlightId` query
 * parameters to a ranked list. An item's rank is its index in STATUSES.
 * With `isArchived`, archived items show up only under the `archived` status.
 */
export function listResponse<T>(
  items: T[],
  searchParams: URLSearchParams,
  { rankOf, isArchived: archivedOf, contains, serialize }: {
    rankOf: (item: T) => number
    isArchived?: (item: T) => boolean
    contains: (item: T, id: string) => boolean
    serialize: (item: T) => unknown
  }
): Record<string, unknown> {
  const tracksArchive = archivedOf !== undefined
  const isArchived = (item: T) => archivedOf?.(item) ?? false
  const status = STATUSES.findIndex((name) => name === searchParams.get("status"))
  const wantsArchived = tracksArchive && searchParams.get("status") === "archived"
  const paginate = searchParams.get("paginate") === "true"
  const live = items.filter((item) => !isArchived(item))
  if (!paginate && status === -1 && !wantsArchived) return { data: live.map(serialize) }

  const statusCounts = {
    ...Object.fromEntries(
      STATUSES.map((name, rank) => [name, live.filter((item) => rankOf(item) === rank).length])
    ),
    ...(tracksArchive && { archived: items.length - live.length }),
  }
  const matching = wantsArchived
    ? items.filter(isArchived)
    : status === -1 ? live : live.filter((item) => rankOf(item) === status)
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
