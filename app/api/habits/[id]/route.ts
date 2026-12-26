import { deleteHabit, getHabit, updateHabit } from "@/lib/server/domain/habits"
import { itemRoute, json, readBody } from "@/lib/server/domain/http"

export const dynamic = "force-dynamic"

// GET /api/habits/[id] - Get a habit with its 30 latest logs
export const GET = itemRoute(async ({ userId, id }) => json({ data: await getHabit(userId, id) }))

// PUT /api/habits/[id] - Update a habit
export const PUT = itemRoute(async ({ userId, id, request }) =>
  json({ data: await updateHabit(userId, id, await readBody(request)) })
)

// DELETE /api/habits/[id] - Delete a habit and its logs
export const DELETE = itemRoute(async ({ userId, id }) => {
  await deleteHabit(userId, id)
  return json({ message: "Habit deleted successfully" })
})
