export const dynamic = "force-dynamic"

import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { updateGroupSchema } from "@/lib/validations/group"
import { getAuthenticatedUser, handleApiError } from "@/lib/api-helpers"
import { mutateAccount } from "@/lib/server/domain/account-transaction"
import { notFound } from "@/lib/server/domain/domain-error"
import { reconcileScope } from "@/lib/server/domain/hierarchy-reconcile"
import { loadScope } from "@/lib/server/domain/hierarchy-scope"
import { readBody } from "@/lib/server/domain/http"
import { validateUniqueGroupName } from "@/lib/validations/uniqueness"

// GET /api/groups/[id] - Get a specific group
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { userId } = await getAuthenticatedUser()
    const { id } = await params

    const group = await prisma.group.findFirst({
      where: {
        id,
        userId, // Security: only user's own groups
      },
      include: {
        _count: {
          select: {
            tasks: true,
            habits: true,
          },
        },
      },
    })

    if (!group) {
      return NextResponse.json({ error: "Group not found" }, { status: 404 })
    }

    return NextResponse.json({ data: group })
  } catch (error) {
    return handleApiError(error)
  }
}

// PUT /api/groups/[id] - Update a group
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { userId } = await getAuthenticatedUser()
    const { id } = await params
    const body = await readBody(request)

    const group = await mutateAccount(userId, async (tx) => {
      const existing = await tx.group.findFirst({ where: { id, userId }, select: { id: true } })
      if (!existing) throw notFound("Group not found")

      const validatedData = updateGroupSchema.parse(body())
      if (validatedData.name) await validateUniqueGroupName(userId, validatedData.name, id, tx)
      return tx.group.update({
        where: { id },
        data: validatedData,
        include: { _count: { select: { tasks: true, habits: true } } },
      })
    })

    return NextResponse.json({ data: group })
  } catch (error) {
    return handleApiError(error)
  }
}

// DELETE /api/groups/[id] - Delete a group
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { userId } = await getAuthenticatedUser()
    const { id } = await params

    await mutateAccount(userId, async (tx) => {
      const existing = await tx.group.findFirst({ where: { id, userId }, select: { id: true } })
      if (!existing) throw notFound("Group not found")

      await tx.group.delete({ where: { id }, select: { id: true } })
      // Items below the deleted group fall back to their own direct group.
      await reconcileScope(tx, await loadScope(tx, userId, "account"), { aspects: ["groups"] })
    })

    return NextResponse.json({ message: "Group deleted successfully" })
  } catch (error) {
    return handleApiError(error)
  }
}
