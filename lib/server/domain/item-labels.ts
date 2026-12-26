import { z } from "zod"
import { mutateAccount } from "@/lib/server/domain/account-transaction"
import { invalid, notFound } from "@/lib/server/domain/domain-error"
import { reconcileScope } from "@/lib/server/domain/hierarchy-reconcile"
import { lineageOf, loadScope, type HierarchyScope } from "@/lib/server/domain/hierarchy-scope"
import type { RequestBody } from "@/lib/server/domain/http"
import { viewHabit, viewTask } from "@/lib/server/domain/item-views"

const labelSchema = z.object({ labelId: z.string().min(1, "Label ID is required") })

type ItemKind = "task" | "habit"

function findItem(scope: HierarchyScope, kind: ItemKind, id: string) {
  const task = kind === "task" ? scope.tasks.get(id) : undefined
  if (task) return { item: task, parentTaskId: task.row.parentId, view: () => viewTask(scope, id) }
  const habit = kind === "habit" ? scope.habits.get(id) : undefined
  if (habit) return { item: habit, parentTaskId: habit.row.parentTaskId, view: () => viewHabit(scope, habit) }
  throw notFound(kind === "task" ? "Task not found" : "Habit not found")
}

const selectItem = (kind: ItemKind, id: string) => (kind === "task" ? { taskIds: [id] } : { habitIds: [id] })

export async function addItemLabel(userId: string, kind: ItemKind, id: string, body: RequestBody) {
  return mutateAccount(userId, async (tx) => {
    const scope = await loadScope(tx, userId, selectItem(kind, id))
    const { item, view } = findItem(scope, kind, id)
    const { labelId } = labelSchema.parse(body())
    const label = scope.labels.get(labelId) ?? await tx.label.findFirst({
      where: { id: labelId, userId },
      select: { id: true, name: true, color: true },
    })
    if (!label) throw notFound("Label not found")
    if (item.labels.some((link) => link.labelId === labelId && link.inheritedFromTaskId === null)) {
      throw invalid(`Label already associated with this ${kind}`)
    }
    scope.labels.set(label.id, label)
    item.labels = [
      ...item.labels.filter((link) => link.labelId !== labelId),
      { labelId, inheritedFromTaskId: null },
    ]
    await reconcileScope(tx, scope)
    return view()
  })
}

export async function removeItemLabel(
  userId: string,
  kind: ItemKind,
  id: string,
  body: RequestBody,
  searchParams: URLSearchParams
) {
  return mutateAccount(userId, async (tx) => {
    const scope = await loadScope(tx, userId, selectItem(kind, id))
    const { item, parentTaskId, view } = findItem(scope, kind, id)
    const { labelId } = labelSchema.parse({
      labelId: labelIdFrom(body) ?? searchParams.get("labelId") ?? undefined,
    })
    if (!item.labels.some((link) => link.labelId === labelId)) {
      throw notFound(`Label not associated with this ${kind}`)
    }
    const inherited = lineageOf(scope, parentTaskId).some(({ labels }) =>
      labels.some((link) => link.labelId === labelId)
    )
    if (inherited) {
      const parent = kind === "task" ? "its parent" : "its parent task"
      throw invalid(
        `Cannot remove label. This label is inherited from a parent task. Unlink this ${kind} from ${parent} to remove the label.`
      )
    }
    item.labels = item.labels.filter((link) => link.labelId !== labelId)
    await reconcileScope(tx, scope)
    return view()
  })
}

/** DELETE bodies are optional; the label may be named in the query string instead. */
function labelIdFrom(body: RequestBody): unknown {
  try {
    return (body() as { labelId?: unknown } | null)?.labelId
  } catch {
    return undefined
  }
}
