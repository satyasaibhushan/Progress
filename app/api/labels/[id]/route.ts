export const dynamic = "force-dynamic"

import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { updateLabelSchema } from "@/lib/validations/label"
import { getAuthenticatedUser, handleApiError } from "@/lib/api-helpers"
import { mutateAccount } from "@/lib/server/domain/account-transaction"
import { invalid, notFound } from "@/lib/server/domain/domain-error"
import { readBody } from "@/lib/server/domain/http"
import { serializeTask } from "@/lib/utils"

// GET /api/labels/[id] - Get a specific label with its associated items
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const { userId } = await getAuthenticatedUser()

    const label = await prisma.label.findFirst({
      where: {
        id: id,
        userId, // Security: only user's own labels
      },
      include: {
        taskLabels: {
          include: {
            task: {
              include: {
                group: {
                  select: {
                    id: true,
                    name: true,
                    color: true,
                  },
                },
              },
            },
          },
        },
        habitLabels: {
          include: {
            habit: {
              include: {
                group: {
                  select: {
                    id: true,
                    name: true,
                    color: true,
                  },
                },
              },
            },
          },
        },
        _count: {
          select: {
            taskLabels: true,
            habitLabels: true,
          },
        },
      },
    })

    if (!label) {
      return NextResponse.json({ error: "Label not found" }, { status: 404 })
    }

    // Serialize BigInt fields in nested tasks
    const serializedLabel = {
      ...label,
      taskLabels: label.taskLabels.map((taskLabel) => ({
        ...taskLabel,
        task: serializeTask(taskLabel.task),
      })),
    }

    return NextResponse.json({ data: serializedLabel })
  } catch (error) {
    return handleApiError(error)
  }
}

// PUT /api/labels/[id] - Update a label
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const { userId } = await getAuthenticatedUser()
    const body = await readBody(request)

    const label = await mutateAccount(userId, async (tx) => {
      const existing = await tx.label.findFirst({ where: { id, userId }, select: { name: true } })
      if (!existing) throw notFound("Label not found")

      const validatedData = updateLabelSchema.parse(body())
      if (validatedData.name && validatedData.name !== existing.name) {
        const duplicate = await tx.label.findFirst({
          where: { userId, name: { equals: validatedData.name, mode: "insensitive" }, id: { not: id } },
          select: { id: true },
        })
        if (duplicate) throw invalid("Label with this name already exists")
      }
      return tx.label.update({
        where: { id },
        data: validatedData,
        include: { _count: { select: { taskLabels: true, habitLabels: true } } },
      })
    })

    return NextResponse.json({ data: label })
  } catch (error) {
    return handleApiError(error)
  }
}

// DELETE /api/labels/[id] - Delete a label
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const { userId } = await getAuthenticatedUser()

    await mutateAccount(userId, async (tx) => {
      const existing = await tx.label.findFirst({ where: { id, userId }, select: { id: true } })
      if (!existing) throw notFound("Label not found")
      // Its task and habit links go with it (onDelete: Cascade).
      await tx.label.delete({ where: { id }, select: { id: true } })
    })

    return NextResponse.json({ message: "Label deleted successfully" })
  } catch (error) {
    return handleApiError(error)
  }
}
