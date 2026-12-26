import { createHabit, listHabits } from "@/lib/server/domain/habits"
import { collectionRoute, json, readBody } from "@/lib/server/domain/http"

export const dynamic = "force-dynamic"

// GET /api/habits - List habits: groupId, parentTaskId, type, includeLogs, status, paginate
export const GET = collectionRoute(async ({ userId, searchParams }) =>
  json(await listHabits(userId, searchParams))
)

// POST /api/habits - Create a habit
export const POST = collectionRoute(async ({ userId, request }) =>
  json({ data: await createHabit(userId, await readBody(request)) }, 201)
)
