import { collectionRoute, json, readBody } from "@/lib/server/domain/http"
import { createTask, listTasks } from "@/lib/server/domain/tasks"

export const dynamic = "force-dynamic"

// GET /api/tasks - List tasks: parentId, groupId, include=children, includeHabits, status, paginate
export const GET = collectionRoute(async ({ userId, searchParams }) =>
  json(await listTasks(userId, searchParams))
)

// POST /api/tasks - Create a task
export const POST = collectionRoute(async ({ userId, request }) =>
  json({ data: await createTask(userId, await readBody(request)) }, 201)
)
