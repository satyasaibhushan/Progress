import {
  deleteHabitLog,
  listHabitLogs,
  recordHabitLog,
  updateHabitLog,
} from "@/lib/server/domain/habit-logs"
import { itemRoute, json, readBody } from "@/lib/server/domain/http"

export const dynamic = "force-dynamic"

// POST /api/habits/[id]/log - Add to a day's count; 201 when it is the day's first log
export const POST = itemRoute(async ({ userId, id, request }) => {
  const { created, response } = await recordHabitLog(userId, id, await readBody(request))
  return json(response, created ? 201 : 200)
})

// GET /api/habits/[id]/log - List logs, optionally between startDate and endDate
export const GET = itemRoute(async ({ userId, id, searchParams }) =>
  json({ data: await listHabitLogs(userId, id, searchParams) })
)

// PATCH /api/habits/[id]/log - Replace a log's count; zero or less deletes it
export const PATCH = itemRoute(async ({ userId, id, request }) =>
  json(await updateHabitLog(userId, id, await readBody(request)))
)

// DELETE /api/habits/[id]/log - Delete a log
export const DELETE = itemRoute(async ({ userId, id, request }) =>
  json(await deleteHabitLog(userId, id, await readBody(request)))
)
