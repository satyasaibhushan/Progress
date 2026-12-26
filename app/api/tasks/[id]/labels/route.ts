import { itemRoute, json, readBody } from "@/lib/server/domain/http"
import { addItemLabel, removeItemLabel } from "@/lib/server/domain/item-labels"

export const dynamic = "force-dynamic"

// POST /api/tasks/[id]/labels - Add a direct label to a task
export const POST = itemRoute(async ({ userId, id, request }) =>
  json({ data: await addItemLabel(userId, "task", id, await readBody(request)) })
)

// DELETE /api/tasks/[id]/labels - Remove a direct label, named in the body or ?labelId=
export const DELETE = itemRoute(async ({ userId, id, request, searchParams }) =>
  json({ data: await removeItemLabel(userId, "task", id, await readBody(request), searchParams) })
)
