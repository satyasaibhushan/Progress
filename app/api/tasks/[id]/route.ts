import { itemRoute, json, readBody } from "@/lib/server/domain/http"
import { deleteTask, getTask, updateTask } from "@/lib/server/domain/tasks"

export const dynamic = "force-dynamic"

// GET /api/tasks/[id] - Get a task, with its whole subtree when include=children
export const GET = itemRoute(async ({ userId, id, searchParams }) =>
  json({ data: await getTask(userId, id, searchParams) })
)

// PUT /api/tasks/[id] - Update a task
export const PUT = itemRoute(async ({ userId, id, request }) =>
  json({ data: await updateTask(userId, id, await readBody(request)) })
)

// DELETE /api/tasks/[id] - Delete a task and everything below it
export const DELETE = itemRoute(async ({ userId, id }) => {
  await deleteTask(userId, id)
  return json({ message: "Task deleted successfully" })
})
