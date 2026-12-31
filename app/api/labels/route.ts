export const dynamic = "force-dynamic"

import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { createLabelSchema } from "@/lib/validations/label"
import { getAuthenticatedUser, handleApiError } from "@/lib/api-helpers"
import { summarizeLabels } from "@/lib/server/labels-groups/summaries"
import { progressTask, progressHabit, summaryProgress } from "@/lib/server/labels-groups/progress"
import { mutateAccount } from "@/lib/server/domain/account-transaction"
import { LIVE_HABIT, LIVE_TASK } from "@/lib/server/domain/archive"
import { invalid } from "@/lib/server/domain/domain-error"

// GET /api/labels - Get all labels for the authenticated user
export async function GET() {
  try {
    const { userId } = await getAuthenticatedUser()

    const labels = await prisma.label.findMany({
      where: { userId },
      include: {
        _count: {
          select: {
            taskLabels: true,
            habitLabels: true,
          },
        },
      },
      orderBy: {
        name: "asc",
      },
    })

    if (labels.length === 0) {
      return NextResponse.json({ data: labels })
    }

    const [tasks, habits] = await Promise.all([
      prisma.task.findMany({
        where: { userId, ...LIVE_TASK },
        select: { ...progressTask, taskLabels: { select: { labelId: true } } },
      }),
      prisma.habit.findMany({
        where: { userId, ...LIVE_HABIT },
        select: { ...progressHabit, habitLabels: { select: { labelId: true } } },
      }),
    ])
    const { labels: sortedLabels } = summarizeLabels(labels, tasks, habits, await summaryProgress(tasks, habits))
    return NextResponse.json({ data: sortedLabels })
  } catch (error) {
    return handleApiError(error)
  }
}

// POST /api/labels - Create a new label
export async function POST(request: Request) {
  try {
    const { userId } = await getAuthenticatedUser()

    const body = await request.json()
    const validatedData = createLabelSchema.parse(body)

    const label = await mutateAccount(userId, async (tx) => {
      const existing = await tx.label.findFirst({
        where: { userId, name: { equals: validatedData.name, mode: "insensitive" } },
        select: { id: true },
      })
      if (existing) throw invalid("Label with this name already exists")
      return tx.label.create({
        data: { ...validatedData, userId },
        include: { _count: { select: { taskLabels: true, habitLabels: true } } },
      })
    })

    return NextResponse.json({ data: label }, { status: 201 })
  } catch (error) {
    return handleApiError(error)
  }
}
