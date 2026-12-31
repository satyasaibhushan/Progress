import { HabitType, type Prisma } from "@prisma/client"
import { parseDateInputToUTCDate } from "@/lib/date-only"
import { calculateHabitPeriodMetrics } from "@/lib/habit-period-metrics"
import { calculateHabitProgress, sumHabitLogCounts } from "@/lib/progress-model"
import { prisma } from "@/lib/prisma"
import { mutateAccount } from "@/lib/server/domain/account-transaction"
import { LIVE_HABIT } from "@/lib/server/domain/archive"
import { DomainError, invalid, notFound } from "@/lib/server/domain/domain-error"
import { reconcileScope } from "@/lib/server/domain/hierarchy-reconcile"
import {
  emptyScope,
  extendScope,
  lineageOf,
  loadScope,
  trackHabit,
} from "@/lib/server/domain/hierarchy-scope"
import type { RequestBody } from "@/lib/server/domain/http"
import { listResponse } from "@/lib/server/domain/item-list"
import {
  assertGroupMatchesParent,
  assertParentLive,
  assertWithinBounds,
  effectiveBounds,
  groupIsInherited,
  groupUpdate,
  HABIT_NOUN,
  requireGroup,
  setDirectLabels,
} from "@/lib/server/domain/item-rules"
import { HABIT_INCLUDE, viewHabit } from "@/lib/server/domain/item-views"
import {
  attachHabitProgress,
  attachPeriodMetrics,
  loadLogsByHabitIds,
  mapLogsByHabitId,
} from "@/lib/server/habits/log-metrics"
import { createHabitComparator, wholePercent } from "@/lib/server/ranking/habit-ranking"
import { getUserTimezone } from "@/lib/user-timezone"
import { serializeHabit } from "@/lib/utils"
import { createHabitSchema, updateHabitSchema } from "@/lib/validations/habit"
import { validateUniqueHabitTitle } from "@/lib/validations/uniqueness"

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6]

export async function listHabits(userId: string, searchParams: URLSearchParams) {
  const groupId = searchParams.get("groupId")
  const parentTaskId = searchParams.get("parentTaskId")
  const type = searchParams.get("type")
  const includeLogs = searchParams.get("includeLogs") === "true"
  if (type && !Object.values(HabitType).includes(type as HabitType)) {
    throw invalid("Invalid type. Expected DAILY, WEEKLY, MONTHLY, or YEARLY.")
  }

  const habits = await prisma.habit.findMany({
    where: {
      userId,
      ...LIVE_HABIT,
      ...(groupId && { groupId }),
      ...(parentTaskId !== null && { parentTaskId: parentTaskId === "null" ? null : parentTaskId }),
      ...(type && { type: type as HabitType }),
    },
    include: {
      ...HABIT_INCLUDE,
      ...(includeLogs && { habitLogs: { orderBy: { date: "desc" } } }),
    },
    orderBy: { createdAt: "desc" },
  })
  const [timeZone, logs] = await Promise.all([
    getUserTimezone(userId),
    includeLogs
      ? mapLogsByHabitId(habits.flatMap((habit) => habit.habitLogs ?? []))
      : loadLogsByHabitIds(prisma, habits.map((habit) => habit.id)),
  ])
  attachHabitProgress(habits, logs)
  attachPeriodMetrics(habits, logs, timeZone)

  const ranked = habits.map((habit) => ({
    ...habit,
    progress: wholePercent(habit.currentCount, habit.targetCount),
  }))
  const { compare, getMeta } = createHabitComparator<(typeof ranked)[number]>()
  return listResponse(ranked.sort(compare), searchParams, {
    rankOf: (habit) => getMeta(habit).rank,
    contains: (habit, id) => habit.id === id,
    serialize: serializeHabit,
  })
}

export async function getHabit(userId: string, id: string) {
  const [timeZone, habit] = await Promise.all([
    getUserTimezone(userId),
    prisma.habit.findFirst({
      where: { id, userId },
      include: { ...HABIT_INCLUDE, habitLogs: { orderBy: { date: "desc" } } },
    }),
  ])
  if (!habit) throw notFound("Habit not found")
  const currentCount = sumHabitLogCounts(habit.habitLogs)
  return serializeHabit({
    ...habit,
    habitLogs: habit.habitLogs.slice(0, 30),
    currentCount,
    progress: calculateHabitProgress(currentCount, habit.targetCount),
    ...calculateHabitPeriodMetrics(habit, habit.habitLogs, { timeZone }),
  })
}

function normalizeActiveDays(activeDays: number[] | null | undefined): number[] {
  return [...new Set(activeDays ?? [])]
    .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
    .sort((left, right) => left - right)
}

/** Only daily habits have active days, and one with none selected runs every day. */
function activeDaysFor(type: HabitType, activeDays: number[] | null | undefined): number[] {
  if (type !== "DAILY") return []
  const days = normalizeActiveDays(activeDays)
  return days.length > 0 ? days : ALL_DAYS
}

/** Compares stored days with normalized ones, ignoring order and repeats. */
function sameDays(stored: number[], days: number[]): boolean {
  const normalized = normalizeActiveDays(stored)
  return normalized.length === days.length && normalized.every((day, index) => day === days[index])
}

function assertOrdered(startDate: Date | null, endDate: Date | null): void {
  if (startDate && endDate && startDate > endDate) {
    throw invalid("Habit start date must be on or before its end date")
  }
}

/** With an `id` chosen by the caller, a repeated request finds the habit it already made. */
export async function createHabit(userId: string, body: RequestBody, id?: string) {
  const { labelIds, ...input } = createHabitSchema.parse(body())
  const startDate = parseDateInputToUTCDate(input.startDate)
  const endDate = parseDateInputToUTCDate(input.endDate)
  if (input.startDate && !startDate) throw invalid("Invalid startDate")
  if (input.endDate && !endDate) throw invalid("Invalid endDate")
  assertOrdered(startDate, endDate)

  return mutateAccount(userId, async (tx) => {
    if (id) {
      const existing = await tx.habit.findUnique({ where: { id }, select: { userId: true } })
      if (existing && existing.userId !== userId) throw new DomainError(409, "This id is taken")
      if (existing) {
        const made = await loadScope(tx, userId, { habitIds: [id] })
        return viewHabit(made, made.habits.get(id)!)
      }
    }
    await validateUniqueHabitTitle(userId, input.title, undefined, tx)

    const scope = input.parentTaskId
      ? await loadScope(tx, userId, { taskIds: [input.parentTaskId] })
      : emptyScope(userId)
    const parent = input.parentTaskId ? scope.tasks.get(input.parentTaskId) : undefined
    if (input.parentTaskId && !parent) throw notFound("Parent task not found")
    assertParentLive(parent)
    const parentGroupId = parent?.row.groupId ?? null
    if (parent) {
      assertWithinBounds(HABIT_NOUN, startDate, endDate, effectiveBounds(scope, parent.row.id))
      assertGroupMatchesParent(HABIT_NOUN, parentGroupId, input.groupId, false)
    }
    const groupId = parentGroupId || (input.groupId ?? null)
    if (groupId) await requireGroup(tx, scope, groupId)

    const habit = trackHabit(await tx.habit.create({
      data: {
        id,
        title: input.title,
        description: input.description ?? null,
        type: input.type,
        targetCount: input.targetCount,
        countPerPeriod: input.type === "DAILY" ? 1 : input.countPerPeriod ?? 1,
        maxCountPerDay: input.maxCountPerDay ?? 1,
        importance: input.importance,
        groupId,
        directGroupId: parentGroupId ? null : input.groupId ?? null,
        parentTaskId: input.parentTaskId ?? null,
        startDate,
        endDate,
        activeDays: activeDaysFor(input.type, input.activeDays),
        userId,
      },
    }))
    scope.habits.set(habit.row.id, habit)
    if (labelIds) await setDirectLabels(tx, scope, habit, habit.row.parentTaskId, labelIds)
    await reconcileScope(tx, scope)
    return viewHabit(scope, habit)
  })
}

export async function updateHabit(userId: string, id: string, body: RequestBody) {
  return mutateAccount(userId, async (tx, timeZone) => {
    const scope = await loadScope(tx, userId, { habitIds: [id] })
    const habit = scope.habits.get(id)
    if (!habit) throw notFound("Habit not found")
    const existing = habit.row

    const { labelIds, startDate: startInput, endDate: endInput, groupId: groupInput, activeDays, ...fields } =
      updateHabitSchema.parse(body())
    const parsedStart = parseDateInputToUTCDate(startInput)
    const parsedEnd = parseDateInputToUTCDate(endInput)
    if (startInput !== undefined && startInput !== null && !parsedStart) throw invalid("Invalid startDate")
    if (endInput !== undefined && endInput !== null && !parsedEnd) throw invalid("Invalid endDate")
    const startDate = startInput === undefined ? existing.startDate : parsedStart
    const endDate = endInput === undefined ? existing.endDate : parsedEnd
    assertOrdered(startDate, endDate)
    if (fields.title) await validateUniqueHabitTitle(userId, fields.title, id, tx)

    const targetCount = fields.targetCount ?? existing.targetCount
    if (!targetCount || targetCount < 1) throw invalid("targetCount is required and must be positive.")

    const parentTaskId = fields.parentTaskId === undefined ? existing.parentTaskId : fields.parentTaskId
    const parentChanged = parentTaskId !== existing.parentTaskId
    if (parentTaskId && !scope.tasks.has(parentTaskId)) {
      await extendScope(tx, scope, { taskIds: [parentTaskId] })
    }
    const parent = parentTaskId ? scope.tasks.get(parentTaskId) : undefined
    if (parentTaskId && !parent) throw notFound("Parent task not found")
    if (parentChanged) assertParentLive(parent)
    const parentGroupId = parent?.row.groupId ?? null
    if (parent) {
      assertWithinBounds(HABIT_NOUN, startDate, endDate, effectiveBounds(scope, parent.row.id))
      assertGroupMatchesParent(HABIT_NOUN, parentGroupId, groupInput, true)
    }
    const requestedGroupId = parentGroupId ?? groupInput
    if (requestedGroupId !== undefined && requestedGroupId !== null) {
      await requireGroup(tx, scope, requestedGroupId)
    }
    if (requestedGroupId !== undefined && requestedGroupId !== existing.groupId && !parentChanged && !parentGroupId) {
      const inheritedGroupId = lineageOf(scope, parentTaskId).find(({ row }) => row.groupId)?.row.groupId
      if (inheritedGroupId) throw groupIsInherited(HABIT_NOUN, inheritedGroupId, true)
    }

    const { title, description, type, importance } = fields
    const next = {
      targetCount,
      countPerPeriod: (type ?? existing.type) === "DAILY" ? 1 : fields.countPerPeriod ?? existing.countPerPeriod,
      maxCountPerDay: fields.maxCountPerDay ?? existing.maxCountPerDay,
      activeDays: activeDaysFor(type ?? existing.type, activeDays ?? existing.activeDays),
    }
    // Ranking uses updatedAt, so a value that stays the same must not be written.
    const data: Prisma.HabitUncheckedUpdateInput = {
      title,
      description,
      type,
      importance,
      parentTaskId: fields.parentTaskId,
      ...(next.targetCount !== existing.targetCount && { targetCount: next.targetCount }),
      ...(next.countPerPeriod !== existing.countPerPeriod && { countPerPeriod: next.countPerPeriod }),
      ...(next.maxCountPerDay !== existing.maxCountPerDay && { maxCountPerDay: next.maxCountPerDay }),
      ...((activeDays !== undefined || type !== undefined || !sameDays(existing.activeDays, next.activeDays)) && {
        activeDays: next.activeDays,
      }),
      ...(startInput !== undefined && { startDate }),
      ...(endInput !== undefined && { endDate }),
      ...groupUpdate(existing, parentGroupId, requestedGroupId, parentChanged),
    }
    const { row, saved } = trackHabit(await tx.habit.update({ where: { id }, data }))
    Object.assign(habit, { row, saved })

    if (labelIds !== undefined) await setDirectLabels(tx, scope, habit, parentTaskId, labelIds)
    await reconcileScope(tx, scope)
    return viewHabit(scope, habit, {
      progress: calculateHabitProgress(habit.logTotal, habit.row.targetCount),
      ...calculateHabitPeriodMetrics(habit.row, habit.logs, { timeZone }),
    })
  }, { lockHabitId: id })
}

export async function deleteHabit(userId: string, id: string): Promise<void> {
  await mutateAccount(userId, async (tx) => {
    const habit = await tx.habit.findFirst({ where: { id, userId }, select: { parentTaskId: true } })
    if (!habit) throw notFound("Habit not found")
    // Its logs go with it (onDelete: Cascade).
    await tx.habit.delete({ where: { id }, select: { id: true } })
    if (habit.parentTaskId) {
      await reconcileScope(tx, await loadScope(tx, userId, { taskIds: [habit.parentTaskId] }))
    }
  })
}
