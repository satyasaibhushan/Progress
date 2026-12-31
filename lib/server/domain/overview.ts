import { toDateOnlyString } from "@/lib/date-only"
import { calculateHabitPeriodMetrics } from "@/lib/habit-period-metrics"
import { prisma } from "@/lib/prisma"
import { deriveProgressModel } from "@/lib/progress-model"
import { progressTask, progressHabit } from "@/lib/server/labels-groups/progress"
import { LIVE_HABIT, LIVE_TASK } from "@/lib/server/domain/archive"
import { summarizeGroups, summarizeLabels } from "@/lib/server/labels-groups/summaries"
import { createHabitComparator, wholePercent } from "@/lib/server/ranking/habit-ranking"
import { getUserTimezone } from "@/lib/user-timezone"

const named = { id: true, name: true, color: true } as const

/** The two overview pages share the same account graph and lifetime log history. */
export async function loadOverview(userId: string) {
  const [tasks, habits, groups, labels, timeZone] = await Promise.all([
    prisma.task.findMany({
      where: { userId, ...LIVE_TASK },
      select: {
        ...progressTask, groupId: true, deadline: true,
        taskLabels: { select: { labelId: true } },
      },
      orderBy: [{ importance: "desc" }, { createdAt: "desc" }],
    }),
    prisma.habit.findMany({
      where: { userId, ...LIVE_HABIT },
      select: {
        ...progressHabit, title: true, groupId: true, type: true, activeDays: true,
        startDate: true, endDate: true, createdAt: true, updatedAt: true,
        countPerPeriod: true, maxCountPerDay: true,
        habitLabels: { select: { labelId: true } },
        habitLogs: { select: { date: true, count: true } },
      },
      orderBy: { createdAt: "desc" },
    }),
    prisma.group.findMany({ where: { userId }, select: named, orderBy: { createdAt: "desc" } }),
    prisma.label.findMany({ where: { userId }, select: named, orderBy: { name: "asc" } }),
    getUserTimezone(userId),
  ])

  const model = deriveProgressModel(tasks, habits)
  const membership = summarizeLabels(labels, tasks, habits, model)
  const leafTasks = tasks.flatMap((task) => {
    const derived = model.tasks.get(task.id)!
    if (!derived.isLeaf) return []
    return [{
      progress: derived.progress,
      deadline: toDateOnlyString(task.deadline),
      labelIds: [...membership.taskLabels.get(task.id)!],
    }]
  })
  const ranked = habits.map((habit) => {
    const { currentCount } = model.habits.get(habit.id)!
    return { ...habit, currentCount, progress: wholePercent(currentCount, habit.targetCount) }
  })
  const { compare } = createHabitComparator<(typeof ranked)[number]>()

  return {
    leafTasks,
    groups: summarizeGroups(groups, tasks, habits, model),
    labels: membership.labels,
    habits: ranked.sort(compare).map((habit) => {
      const { streak, currentPeriodComplete } = calculateHabitPeriodMetrics(habit, habit.habitLogs, { timeZone })
      return {
        id: habit.id, title: habit.title, type: habit.type, importance: habit.importance,
        groupId: habit.groupId, startDate: toDateOnlyString(habit.startDate),
        currentCount: habit.currentCount, targetCount: habit.targetCount, progress: habit.progress,
        labelIds: [...membership.habitLabels.get(habit.id)!],
        streak, currentPeriodComplete,
      }
    }),
  }
}
