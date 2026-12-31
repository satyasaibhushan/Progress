import type { Prisma } from "@prisma/client"
import { deriveEffectiveTaskBounds, UNBOUNDED, type EffectiveDateBounds } from "@/lib/hierarchy-bounds"
import { invalid, notFound } from "@/lib/server/domain/domain-error"
import {
  lineageOf,
  type HierarchyScope,
  type ScopeHabit,
  type ScopeTask,
} from "@/lib/server/domain/hierarchy-scope"

/** Validation and label/group rules shared by tasks and habits. */

type ItemNoun = { item: "task" | "habit"; start: string; end: string }

export const TASK_NOUN: ItemNoun = { item: "task", start: "Child task start date", end: "Child task deadline" }
export const HABIT_NOUN: ItemNoun = { item: "habit", start: "Habit start date", end: "Habit end date" }

export function effectiveBounds(scope: HierarchyScope, taskId: string): EffectiveDateBounds {
  const lineage = lineageOf(scope, taskId).map(({ row }) => row)
  return deriveEffectiveTaskBounds(lineage).get(taskId) ?? UNBOUNDED
}

export function assertWithinBounds(
  noun: ItemNoun,
  start: Date | null,
  end: Date | null,
  { minStartDate, maxEndDate }: EffectiveDateBounds
): void {
  if (start && minStartDate && start < minStartDate) {
    throw invalid(`${noun.start} must be on or after parent task start date`)
  }
  if (end && maxEndDate && end > maxEndDate) {
    throw invalid(`${noun.end} must be on or before parent task deadline`)
  }
  if (start && maxEndDate && start > maxEndDate) {
    throw invalid(`${noun.start} must be on or before its ancestor deadline`)
  }
  if (end && minStartDate && end < minStartDate) {
    throw invalid(`${noun.end} must be on or after its ancestor start date`)
  }
}

export function groupIsInherited(noun: ItemNoun, inheritedGroupId: string, existing: boolean) {
  return invalid(
    `Cannot change group. This ${noun.item} inherits its group from a parent task.` +
      (existing ? " Unlink it from the parent task to change the group." : ""),
    { inheritedGroupId }
  )
}

/** An archived tree does not change shape until it is restored. */
export function assertParentLive(parent: ScopeTask | undefined): void {
  if (parent?.row.archivedAt) throw invalid("The parent task is archived. Restore it first.")
}

/** A requested group, including null, may not contradict the parent's group. */
export function assertGroupMatchesParent(
  noun: ItemNoun,
  parentGroupId: string | null,
  requestedGroupId: string | null | undefined,
  existing: boolean
): void {
  if (parentGroupId !== null && requestedGroupId !== undefined && requestedGroupId !== parentGroupId) {
    throw groupIsInherited(noun, parentGroupId, existing)
  }
}

/**
 * The parent's group wins; otherwise a request sets the direct group, and a move
 * falls back to it. A group already inherited is not written again, because that
 * would advance updatedAt, which ranking uses.
 */
export function groupUpdate(
  existing: { groupId: string | null; directGroupId: string | null },
  parentGroupId: string | null,
  requestedGroupId: string | null | undefined,
  parentChanged: boolean
): { groupId?: string | null; directGroupId?: string | null } {
  if (parentGroupId) return parentGroupId === existing.groupId ? {} : { groupId: parentGroupId }
  if (requestedGroupId !== undefined) return { groupId: requestedGroupId, directGroupId: requestedGroupId }
  return parentChanged ? { groupId: existing.directGroupId } : {}
}

export async function requireGroup(
  tx: Prisma.TransactionClient,
  scope: HierarchyScope,
  groupId: string
): Promise<void> {
  if (scope.groups.has(groupId)) return
  const group = await tx.group.findFirst({
    where: { id: groupId, userId: scope.userId },
    select: { id: true, name: true, color: true },
  })
  if (!group) throw notFound("Group not found")
  scope.groups.set(group.id, group)
}

/**
 * Makes `requested` the item's direct labels. Labels the parent already
 * provides stay inherited, and a label that was only inherited until this
 * request does not turn into a direct one when the item is moved away.
 * Labels the user does not own are ignored.
 */
export async function setDirectLabels(
  tx: Prisma.TransactionClient,
  scope: HierarchyScope,
  item: ScopeTask | ScopeHabit,
  parentTaskId: string | null,
  requested: string[]
): Promise<void> {
  const inherited = new Set([
    ...lineageOf(scope, parentTaskId).flatMap(({ labels }) => labels.map((link) => link.labelId)),
    ...item.labels.filter((link) => link.inheritedFromTaskId !== null).map((link) => link.labelId),
  ])
  const direct = [...new Set(requested)].filter((labelId) => !inherited.has(labelId))
  const unknown = direct.filter((labelId) => !scope.labels.has(labelId))
  if (unknown.length > 0) {
    const labels = await tx.label.findMany({
      where: { id: { in: unknown }, userId: scope.userId },
      select: { id: true, name: true, color: true },
    })
    for (const label of labels) scope.labels.set(label.id, label)
  }
  item.labels = [
    ...item.labels.filter((link) => link.inheritedFromTaskId !== null),
    ...direct
      .filter((labelId) => scope.labels.has(labelId))
      .map((labelId) => ({ labelId, inheritedFromTaskId: null })),
  ]
}
