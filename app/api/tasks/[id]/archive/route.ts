import { itemRoute, json, readBody } from "@/lib/server/domain/http"
import { setTaskArchived } from "@/lib/server/domain/tasks"

export const dynamic = "force-dynamic"

// PUT /api/tasks/[id]/archive - Archive or restore a top-level task and everything below it
export const PUT = itemRoute(async ({ userId, id, request }) =>
  json({ data: await setTaskArchived(userId, id, await readBody(request)) })
)
