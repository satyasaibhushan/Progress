export const dynamic = "force-dynamic"

import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { createGroupSchema } from "@/lib/validations/group"
import { getAuthenticatedUser, handleApiError } from "@/lib/api-helpers"
import { mutateAccount } from "@/lib/server/domain/account-transaction"
import { LIVE_HABIT, LIVE_TASK } from "@/lib/server/domain/archive"
import { validateUniqueGroupName } from "@/lib/validations/uniqueness"
import { summarizeGroups } from "@/lib/server/labels-groups/summaries"
import { progressTask, progressHabit, summaryProgress } from "@/lib/server/labels-groups/progress"
import { parseStrictIntegerParam } from "@/lib/server/pagination/cursor"

// GET /api/groups - Get all groups for the authenticated user with optional limit
export async function GET(request: Request) {
  try {
    const { userId } = await getAuthenticatedUser()
    const { searchParams } = new URL(request.url)
    const limitParam = searchParams.get("limit")
    let limit: number | undefined
    if (limitParam !== null) {
      const parsedLimit = parseStrictIntegerParam(limitParam)
      if (parsedLimit === null || parsedLimit <= 0) {
        return NextResponse.json(
          { error: "Invalid limit. Expected a positive integer." },
          { status: 400 }
        )
      }
      limit = Math.min(parsedLimit, 100)
    }

    const groups = await prisma.group.findMany({
      where: { userId },
      include: {
        _count: {
          select: {
            tasks: true,
            habits: true,
          },
        },
      },
      orderBy: {
        createdAt: "desc",
      },
    })

    if (!groups.length) return NextResponse.json({ data: groups })

    const [tasks, habits] = await Promise.all([
      prisma.task.findMany({ where: { userId, ...LIVE_TASK }, select: { ...progressTask, groupId: true } }),
      prisma.habit.findMany({ where: { userId, ...LIVE_HABIT }, select: { ...progressHabit, groupId: true } }),
    ])
    const sortedGroups = summarizeGroups(groups, tasks, habits, await summaryProgress(tasks, habits))

    // `progress` and incomplete counts are derived from all of the user's
    // tasks/habits, so the database's createdAt order cannot be used to apply
    // the requested limit.  Slice only after computing and sorting the
    // derived values; otherwise `?limit=N` can omit the most relevant groups.
    return NextResponse.json({ data: limit === undefined ? sortedGroups : sortedGroups.slice(0, limit) })
  } catch (error) {
    return handleApiError(error)
  }
}

// POST /api/groups - Create a new group
export async function POST(request: Request) {
  try {
    const { userId } = await getAuthenticatedUser()

    const body = await request.json()
    const validatedData = createGroupSchema.parse(body)

    const group = await mutateAccount(userId, async (tx) => {
      await validateUniqueGroupName(userId, validatedData.name, undefined, tx)
      return tx.group.create({
        data: { ...validatedData, userId },
        include: { _count: { select: { tasks: true, habits: true } } },
      })
    })

    return NextResponse.json({ data: group }, { status: 201 })
  } catch (error) {
    return handleApiError(error)
  }
}
