import { prisma } from "@/lib/prisma"
import { deriveProgressModel, type ProgressHabit, type ProgressTask } from "@/lib/progress-model"

export const progressTask = { id: true, parentId: true, importance: true, progress: true } as const
export const progressHabit = { id: true, parentTaskId: true, importance: true, targetCount: true } as const

/** Summary lists need lifetime totals, even when the cached count has drifted. */
export async function summaryProgress(tasks: ProgressTask[], habits: ProgressHabit[]) {
  if (!habits.length) return deriveProgressModel(tasks, habits)
  const sums = await prisma.habitLog.groupBy({
    by: ["habitId"],
    where: { habitId: { in: habits.map(({ id }) => id) } },
    _sum: { count: true },
  })
  const totals = new Map(sums.map(({ habitId, _sum }) => [habitId, _sum.count ?? 0]))
  return deriveProgressModel(tasks, habits.map((habit) => ({
    ...habit, currentCount: totals.get(habit.id) ?? 0,
  })))
}
