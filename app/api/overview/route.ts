import { collectionRoute, json } from "@/lib/server/domain/http"
import { loadOverview } from "@/lib/server/domain/overview"

export const dynamic = "force-dynamic"

export const GET = collectionRoute(async ({ userId }) => {
  const response = json({ data: await loadOverview(userId) })
  response.headers.set("Cache-Control", "private, no-store")
  return response
})
