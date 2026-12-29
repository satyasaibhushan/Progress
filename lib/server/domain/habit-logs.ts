import type { Prisma } from "@prisma/client"
import { parseDateInputToUTCDate, toDateOnlyString } from "@/lib/date-only"
import { calculateHabitPeriodMetrics } from "@/lib/habit-period-metrics"
import { calculateHabitProgress } from "@/lib/progress-model"
import { prisma } from "@/lib/prisma"
import { mutateAccount } from "@/lib/server/domain/account-transaction"
import { DomainError, invalid, notFound } from "@/lib/server/domain/domain-error"
import { reconcileScope } from "@/lib/server/domain/hierarchy-reconcile"
import { loadScope, type HierarchyScope, type ScopeHabit } from "@/lib/server/domain/hierarchy-scope"
import type { RequestBody } from "@/lib/server/domain/http"
import { getDateKeyFromInput, getDateKeyInTimeZone } from "@/lib/user-timezone"
import { logHabitSchema } from "@/lib/validations/habit"

async function loadHabit(tx: Prisma.TransactionClient, userId: string, id: string) {
  const scope = await loadScope(tx, userId, { habitIds: [id] })
  const habit = scope.habits.get(id)
  if (!habit) throw notFound("Habit not found")
  return { scope, habit }
}

function findLog({ logs }: ScopeHabit, logId: unknown) {
  const log = logs.find(({ id }) => id === logId)
  if (!log) throw notFound("Log not found")
  return log
}

function assertWithinDayLimit({ row }: ScopeHabit, count: number): void {
  const limit = Math.max(1, row.maxCountPerDay || 1)
  if (count > limit) throw invalid(`Max count per day is ${limit}`)
}

/** Sets the day's count, reconciles the habit's tree, and reports the habit's new totals. */
async function setDayCount(
  tx: Prisma.TransactionClient,
  scope: HierarchyScope,
  habit: ScopeHabit,
  date: Date,
  count: number,
  timeZone: string
) {
  const otherDays = habit.logs.filter((log) => log.date.getTime() !== date.getTime())
  habit.logTotal = otherDays.reduce((total, log) => total + log.count, count)
  const log = await reconcileScope(tx, scope, { dayCount: { habitId: habit.row.id, date, count } })
  habit.logs = log ? [log, ...otherDays] : otherDays
  return {
    log,
    totals: {
      currentCount: habit.logTotal,
      progress: calculateHabitProgress(habit.logTotal, habit.row.targetCount),
      ...calculateHabitPeriodMetrics(habit.row, habit.logs, { timeZone }),
    },
  }
}

/** Loads the habit, checks the day is one it can be logged on, and stores the count `next` picks from the current one. */
function changeDay(userId: string, id: string, input: string | undefined, next: (current: number) => number) {
  return mutateAccount(userId, async (tx, timeZone) => {
    const today = getDateKeyInTimeZone(new Date(), timeZone)
    const day = input === undefined ? today : getDateKeyFromInput(input, timeZone)
    if (!day) throw invalid("Invalid date")
    if (day > today) throw invalid("Cannot log habit for future dates")

    const { scope, habit } = await loadHabit(tx, userId, id)
    const startDay = toDateOnlyString(habit.row.startDate)
    if (startDay && day < startDay) throw invalid(`Cannot log habit before start date (${startDay})`)
    const endDay = toDateOnlyString(habit.row.endDate)
    if (endDay && day > endDay) throw invalid(`Cannot log habit after end date (${endDay})`)

    const date = new Date(`${day}T00:00:00.000Z`)
    const existing = habit.logs.find((log) => log.date.getTime() === date.getTime())
    const previous = existing?.count ?? 0
    const count = next(previous)
    assertWithinDayLimit(habit, count)
    const { log, totals } = await setDayCount(tx, scope, habit, date, count, timeZone)
    return { day, previous, count, log, totals }
  }, { lockHabitId: id })
}

export async function recordHabitLog(userId: string, id: string, body: RequestBody) {
  const input = logHabitSchema.parse(body())
  const { previous, log, totals } = await changeDay(userId, id, input.date, (current) => current + input.count)
  return { created: previous === 0, response: { data: log, ...totals } }
}

/**
 * Sets the day's count, so a repeated request changes nothing more. With
 * `expectedCount` it refuses a day that was changed in the meantime.
 */
export async function setHabitDay(
  userId: string,
  input: { id: string; date: string; count: number; expectedCount?: number }
) {
  const { day, previous, count, totals } = await changeDay(userId, input.id, input.date, (current) => {
    if (input.expectedCount !== undefined && current !== input.expectedCount) {
      throw new DomainError(409, `This day changed in the meantime and is now at ${current}`)
    }
    return input.count
  })
  return { habitId: input.id, date: day, previousCount: previous, count, currentCount: totals.currentCount, progress: totals.progress }
}

export async function listHabitLogs(userId: string, id: string, searchParams: URLSearchParams) {
  const habit = await prisma.habit.findFirst({ where: { id, userId }, select: { id: true } })
  if (!habit) throw notFound("Habit not found")

  const bound = (name: "startDate" | "endDate") => {
    const input = searchParams.get(name)
    if (!input) return undefined
    const date = parseDateInputToUTCDate(input)
    if (!date) throw invalid(`Invalid ${name}`)
    return date
  }
  return prisma.habitLog.findMany({
    where: { habitId: id, date: { gte: bound("startDate"), lte: bound("endDate") } },
    orderBy: { date: "desc" },
  })
}

export async function updateHabitLog(userId: string, id: string, body: RequestBody) {
  const { logId, count } = body() as { logId?: unknown; count?: unknown }
  if (!logId || count === undefined) throw invalid("logId and count are required")
  if (!Number.isInteger(count)) throw invalid("count must be an integer")
  const requested = Math.max(0, count as number)

  return mutateAccount(userId, async (tx, timeZone) => {
    const { scope, habit } = await loadHabit(tx, userId, id)
    const { date } = findLog(habit, logId)
    assertWithinDayLimit(habit, requested)
    const { log, totals } = await setDayCount(tx, scope, habit, date, requested, timeZone)
    return { message: "Log updated successfully", data: log, ...totals }
  }, { lockHabitId: id })
}

export async function deleteHabitLog(userId: string, id: string, body: RequestBody) {
  const { logId } = body() as { logId?: unknown }
  if (!logId) throw invalid("logId is required")

  return mutateAccount(userId, async (tx, timeZone) => {
    const { scope, habit } = await loadHabit(tx, userId, id)
    const { date } = findLog(habit, logId)
    const { totals } = await setDayCount(tx, scope, habit, date, 0, timeZone)
    return { message: "Log deleted successfully", ...totals }
  }, { lockHabitId: id })
}
