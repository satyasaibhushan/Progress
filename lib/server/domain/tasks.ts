import type { Prisma } from "@prisma/client"
import { parseDateInputToUTCDate } from "@/lib/date-only"
import { combineDateBounds, UNBOUNDED } from "@/lib/hierarchy-bounds"
import { calculateHabitProgress } from "@/lib/progress-model"
import { prisma } from "@/lib/prisma"
import { mutateAccount } from "@/lib/server/domain/account-transaction"
import { DomainError, invalid, notFound } from "@/lib/server/domain/domain-error"
import type { RequestBody } from "@/lib/server/domain/http"
import {
  clampDescendants,
  deriveScopeProgress,
  reconcileScope,
} from "@/lib/server/domain/hierarchy-reconcile"
import {
  emptyScope,
  extendScope,
  lineageOf,
  loadScope,
  subtreeIds,
  trackTask,
} from "@/lib/server/domain/hierarchy-scope"
import { listResponse } from "@/lib/server/domain/item-list"
import {
  assertGroupMatchesParent,
  assertParentLive,
  assertWithinBounds,
  effectiveBounds,
  groupIsInherited,
  groupUpdate,
  requireGroup,
  setDirectLabels,
  TASK_NOUN,
} from "@/lib/server/domain/item-rules"
import { TASK_INCLUDE, viewTask } from "@/lib/server/domain/item-views"
import {
  attachHabitProgress,
  attachPeriodMetrics,
  loadLogsByHabitIds,
} from "@/lib/server/habits/log-metrics"
import { calculateHabitPeriodMetrics } from "@/lib/habit-period-metrics"
import { attachDerivedTaskProgress } from "@/lib/server/progress/apply"
import { createTaskComparator } from "@/lib/server/ranking/task-ranking"
import { buildTaskTree, groupTasksByParentId, treeContainsTaskId } from "@/lib/server/tree/task-tree"
import { getDateKeyInTimeZone, getUserTimezone } from "@/lib/user-timezone"
import { serializeTask } from "@/lib/utils"
import { archiveTaskSchema, createTaskSchema, updateTaskSchema } from "@/lib/validations/task"
import { validateUniqueHabitTitle, validateUniqueTaskTitle } from "@/lib/validations/uniqueness"

export async function listTasks(userId: string, searchParams: URLSearchParams) {
  const parentId = searchParams.get("parentId")
  const groupId = searchParams.get("groupId")
  const nested = searchParams.get("include") === "children"
  const includeHabits = searchParams.get("includeHabits") !== "false"
  const parentFilter = parentId === "null" ? null : parentId

  const tasks = await prisma.task.findMany({
    where: {
      userId,
      ...(groupId && { groupId }),
      // A nested list needs every level; its parent filter picks the starting level below.
      ...(!nested && parentId !== null && { parentId: parentFilter }),
    },
    include: {
      ...TASK_INCLUDE,
      ...(includeHabits && { habits: { include: { habitLabels: { include: { label: true } } } } }),
    },
    orderBy: [{ importance: "desc" }, { createdAt: "desc" }],
  })

  if (includeHabits) {
    const habits = tasks.flatMap((task) => task.habits ?? [])
    const [timeZone, logs] = await Promise.all([
      getUserTimezone(userId),
      loadLogsByHabitIds(prisma, habits.map((habit) => habit.id)),
    ])
    attachHabitProgress(habits, logs)
    attachPeriodMetrics(habits, logs, timeZone)
    if (nested) attachDerivedTaskProgress(tasks, habits)
  }

  const { compare, getMeta } = createTaskComparator<(typeof tasks)[number]>()
  const options = {
    rankOf: (task: (typeof tasks)[number]) => getMeta(task).rank,
    isArchived: (task: (typeof tasks)[number]) => task.archivedAt !== null,
    serialize: serializeTask,
  }
  if (nested) {
    // Trees keep the query's importance order at every level; only flat lists are ranked.
    return listResponse(buildTaskTree(groupTasksByParentId(tasks), parentFilter), searchParams, {
      ...options,
      contains: treeContainsTaskId,
    })
  }
  return listResponse(tasks.sort(compare), searchParams, {
    ...options,
    contains: (task, id) => task.id === id,
  })
}

export async function getTask(userId: string, id: string, searchParams: URLSearchParams) {
  const children = searchParams.get("include") === "children"
  const [timeZone, scope] = await Promise.all([
    getUserTimezone(userId),
    loadScope(prisma, userId, { taskIds: [id] }),
  ])
  if (!scope.tasks.has(id)) throw notFound("Task not found")

  const progress = deriveScopeProgress(scope)
  for (const { row } of scope.tasks.values()) {
    const derived = progress.tasks.get(row.id)!
    row.progress = derived.progress
    row.total_weight = derived.isLeaf ? null : BigInt(derived.totalWeight)
    row.weighted_progress = derived.isLeaf ? null : BigInt(derived.weightedProgress)
  }

  const shownTasks = children ? subtreeIds(scope, id) : new Set([id])
  const shownHabits = [...scope.habits.values()].filter(({ row }) => shownTasks.has(row.parentTaskId ?? ""))
  const logs = await loadLogsByHabitIds(prisma, shownHabits.map(({ row }) => row.id))
  return viewTask(scope, id, {
    habits: true,
    children,
    habitMetrics: ({ row, logTotal }) => ({
      currentCount: logTotal,
      progress: calculateHabitProgress(logTotal, row.targetCount),
      ...calculateHabitPeriodMetrics(row, logs.get(row.id) ?? [], { timeZone }),
    }),
  })
}

function assertDeadlineNotPast(deadline: Date | null, timeZone: string, message: string): void {
  if (deadline && deadline.toISOString().slice(0, 10) < getDateKeyInTimeZone(new Date(), timeZone)) {
    throw invalid(message)
  }
}

function assertOrdered(startDate: Date | null, deadline: Date | null): void {
  if (startDate && deadline && startDate > deadline) {
    throw invalid("Task start date must be on or before its deadline")
  }
}

/** With an `id` chosen by the caller, a repeated request finds the task it already made. */
export async function createTask(userId: string, body: RequestBody, id?: string) {
  const { labelIds, ...input } = createTaskSchema.parse(body())
  const startDate = parseDateInputToUTCDate(input.startDate)
  const deadline = parseDateInputToUTCDate(input.deadline)
  if (input.deadline && !deadline) throw invalid("Invalid deadline")
  if (input.startDate && !startDate) throw invalid("Invalid startDate")
  assertOrdered(startDate, deadline)

  return mutateAccount(userId, async (tx, timeZone) => {
    if (id) {
      const existing = await tx.task.findUnique({ where: { id }, select: { userId: true } })
      if (existing && existing.userId !== userId) throw new DomainError(409, "This id is taken")
      if (existing) return viewTask(await loadScope(tx, userId, { taskIds: [id] }), id)
    }
    assertDeadlineNotPast(deadline, timeZone, "Cannot create task with deadline in the past")
    await validateUniqueTaskTitle(userId, input.title, input.parentId || null, undefined, tx)

    const scope = input.parentId
      ? await loadScope(tx, userId, { taskIds: [input.parentId] })
      : emptyScope(userId)
    const parent = input.parentId ? scope.tasks.get(input.parentId) : undefined
    if (input.parentId && !parent) throw notFound("Parent task not found")
    assertParentLive(parent)
    const parentGroupId = parent?.row.groupId ?? null
    if (parent) {
      assertWithinBounds(TASK_NOUN, startDate, deadline, effectiveBounds(scope, parent.row.id))
      assertGroupMatchesParent(TASK_NOUN, parentGroupId, input.groupId, false)
    }
    const groupId = parentGroupId || (input.groupId ?? null)
    if (groupId) await requireGroup(tx, scope, groupId)

    const task = trackTask(await tx.task.create({
      data: {
        id,
        title: input.title,
        description: input.description ?? null,
        importance: input.importance,
        progress: input.progress ?? 0,
        startDate,
        deadline,
        groupId,
        directGroupId: parentGroupId ? null : input.groupId ?? null,
        parentId: input.parentId ?? null,
        userId,
      },
    }))
    scope.tasks.set(task.row.id, task)
    if (labelIds) await setDirectLabels(tx, scope, task, task.row.parentId, labelIds)
    await reconcileScope(tx, scope)
    return viewTask(scope, task.row.id)
  })
}

const time = (date: Date | null) => date?.getTime() ?? null

export async function updateTask(userId: string, id: string, body: RequestBody) {
  return mutateAccount(userId, async (tx, timeZone) => {
    const scope = await loadScope(tx, userId, { taskIds: [id] })
    const task = scope.tasks.get(id)
    if (!task) throw notFound("Task not found")
    const existing = task.row

    const { startDate: startInput, deadline: deadlineInput, groupId: groupInput, labelIds, ...fields } =
      updateTaskSchema.parse(body())
    const parsedStart = parseDateInputToUTCDate(startInput)
    const parsedDeadline = parseDateInputToUTCDate(deadlineInput)
    if (startInput !== undefined && startInput !== null && !parsedStart) throw invalid("Invalid startDate")
    if (deadlineInput !== undefined && deadlineInput !== null && !parsedDeadline) throw invalid("Invalid deadline")
    assertDeadlineNotPast(parsedDeadline, timeZone, "Cannot set task deadline to a past date")

    const startDate = startInput === undefined ? existing.startDate : parsedStart
    const deadline = deadlineInput === undefined ? existing.deadline : parsedDeadline
    assertOrdered(startDate, deadline)

    const parentId = fields.parentId === undefined ? existing.parentId : fields.parentId
    const parentChanged = parentId !== existing.parentId
    if (parentChanged && existing.archivedAt) throw invalid("Restore this task before moving it")
    if ((fields.title && fields.title !== existing.title) || parentChanged) {
      await validateUniqueTaskTitle(userId, fields.title ?? existing.title, parentId, id, tx)
    }

    if (fields.parentId !== undefined && fields.parentId !== null) {
      if (fields.parentId === id) throw invalid("Task cannot be its own parent")
      if (!scope.tasks.has(fields.parentId)) await extendScope(tx, scope, { taskIds: [fields.parentId] })
      if (!scope.tasks.has(fields.parentId)) throw notFound("Parent task not found")
      if (lineageOf(scope, fields.parentId).some(({ row }) => row.id === id)) {
        throw invalid("Cannot set a descendant task as parent (circular reference)")
      }
    }

    const parent = parentId ? scope.tasks.get(parentId) : undefined
    const parentGroupId = parent?.row.groupId ?? null
    if (parentChanged) assertParentLive(parent)
    const parentBounds = parent ? effectiveBounds(scope, parent.row.id) : UNBOUNDED
    if (parent) {
      assertGroupMatchesParent(TASK_NOUN, parentGroupId, groupInput, true)
      assertWithinBounds(TASK_NOUN, startDate, deadline, parentBounds)
    }
    const requestedGroupId = parentGroupId ?? groupInput
    if (requestedGroupId !== undefined && requestedGroupId !== null) {
      await requireGroup(tx, scope, requestedGroupId)
    }
    if (requestedGroupId !== undefined && requestedGroupId !== existing.groupId && !parentChanged && !parentGroupId) {
      const inheritedGroupId = lineageOf(scope, parentId).find(({ row }) => row.groupId)?.row.groupId
      if (inheritedGroupId) throw groupIsInherited(TASK_NOUN, inheritedGroupId, true)
    }

    if (fields.progress !== undefined && (
      [...scope.tasks.values()].some(({ row }) => row.parentId === id) ||
      [...scope.habits.values()].some(({ row }) => row.parentTaskId === id)
    )) {
      throw invalid("Cannot set progress for tasks with child tasks or linked habits. Progress is automatically calculated.")
    }

    const data: Prisma.TaskUncheckedUpdateInput = {
      ...fields,
      ...(startInput !== undefined && { startDate }),
      ...(deadlineInput !== undefined && { deadline }),
      ...groupUpdate(existing, parentGroupId, requestedGroupId, parentChanged),
    }
    Object.assign(task, trackTask(await tx.task.update({ where: { id }, data }), task.labels))

    const startTightened = startDate !== null && time(startDate) !== time(existing.startDate)
    const deadlineTightened = deadline !== null && time(deadline) !== time(existing.deadline)
    if (startTightened || deadlineTightened || parentChanged) {
      clampDescendants(scope, id, combineDateBounds(parentBounds, startDate, deadline))
    }
    if (labelIds !== undefined) await setDirectLabels(tx, scope, task, parentId, labelIds)
    await reconcileScope(tx, scope)
    return viewTask(scope, id, { habits: true, children: true })
  })
}

/**
 * Hides or brings back a whole tree. Progress, dates, labels and logs stay as they are.
 * `changed` is false when it already was as asked.
 */
export async function changeTaskArchived(userId: string, id: string, body: RequestBody) {
  return mutateAccount(userId, async (tx) => {
    const scope = await loadScope(tx, userId, { taskIds: [id] })
    const task = scope.tasks.get(id)
    if (!task) throw notFound("Task not found")
    const { archived } = archiveTaskSchema.parse(body())
    if (task.row.parentId) throw invalid("Only a top-level task can be archived or restored")

    const changed = archived !== (task.row.archivedAt !== null)
    if (changed) {
      // Titles may have been taken by new items while these were archived.
      if (!archived) {
        await validateUniqueTaskTitle(userId, task.row.title, null, id, tx)
        for (const { row } of scope.habits.values()) await validateUniqueHabitTitle(userId, row.title, row.id, tx)
      }
      const archivedAt = archived ? new Date() : null
      // Ranking uses updatedAt, which a Prisma update would advance.
      await tx.$executeRaw`
        UPDATE "tasks" SET "archivedAt" = ${archivedAt?.toISOString() ?? null}::text::timestamp
        WHERE "userId" = ${userId} AND "id" = ANY(${[...scope.tasks.keys()]}::text[])`
      for (const { row } of scope.tasks.values()) row.archivedAt = archivedAt
    }
    return { changed, task: viewTask(scope, id, { habits: true, children: true }) }
  })
}

export const setTaskArchived = async (userId: string, id: string, body: RequestBody) =>
  (await changeTaskArchived(userId, id, body)).task

export async function deleteTask(userId: string, id: string): Promise<void> {
  await mutateAccount(userId, async (tx) => {
    const task = await tx.task.findFirst({ where: { id, userId }, select: { parentId: true } })
    if (!task) throw notFound("Task not found")
    // Descendants, linked habits and their logs go with it (onDelete: Cascade).
    await tx.task.delete({ where: { id }, select: { id: true } })
    if (task.parentId) {
      await reconcileScope(tx, await loadScope(tx, userId, { taskIds: [task.parentId] }))
    }
  })
}
