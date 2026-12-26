import type { ProgressHabit, ProgressModel } from "@/lib/progress-model"
import { buildTaskGraph, hasGroupInTaskAncestry, type MembershipTask } from "./membership"

type Named = { id: string; name: string }
type GroupHabit = Pick<ProgressHabit, "id" | "importance" | "parentTaskId"> & { groupId: string | null }

export function summarizeGroups<T extends Named>(
  groups: T[], tasks: MembershipTask[], habits: GroupHabit[], model: ProgressModel
) {
  const { taskById } = buildTaskGraph(tasks)
  return groups.map((group) => {
    const memo = new Map<string, boolean>()
    const inGroup = (id: string) => hasGroupInTaskAncestry(id, group.id, taskById, memo)
    let taskCount = 0
    let habitCount = 0
    let incompleteTaskCount = 0
    let incompleteHabitCount = 0
    let totalWeight = 0
    let weightedProgress = 0

    // Descendants inherit membership. Count leaves, but weigh just the roots
    // since their derived totals already include every linked habit and child.
    for (const task of tasks) {
      if (!inGroup(task.id)) continue
      const derived = model.tasks.get(task.id)!
      if (derived.isLeaf) {
        taskCount++
        if (derived.progress < 100) incompleteTaskCount++
      }
      if ((!task.parentId || !inGroup(task.parentId)) && derived.totalWeight > 0) {
        totalWeight += derived.totalWeight
        weightedProgress += derived.weightedProgress
      }
    }

    for (const habit of habits) {
      const linked = habit.parentTaskId && inGroup(habit.parentTaskId)
      if (!linked && habit.groupId !== group.id) continue
      const { progress } = model.habits.get(habit.id)!
      habitCount++
      if (progress < 100) incompleteHabitCount++
      if (!linked) {
        totalWeight += habit.importance
        weightedProgress += progress * habit.importance
      }
    }

    return {
      ...group,
      progress: totalWeight > 0 ? Math.min(100, Math.max(0, Math.round(weightedProgress / totalWeight))) : 0,
      taskCount,
      habitCount,
      incompleteTaskCount,
      incompleteHabitCount,
      incompleteCount: incompleteTaskCount + incompleteHabitCount,
    }
  }).sort((a, b) =>
    b.incompleteCount - a.incompleteCount || b.progress - a.progress || a.name.localeCompare(b.name)
  )
}

type LabelTask = { id: string; parentId: string | null; taskLabels: { labelId: string }[] }
type LabelHabit = { id: string; parentTaskId: string | null; habitLabels: { labelId: string }[] }

export function summarizeLabels<T extends Named>(
  labels: T[], tasks: LabelTask[], habits: LabelHabit[], model: ProgressModel
) {
  const taskById = new Map(tasks.map((task) => [task.id, task]))
  const taskLabels = new Map<string, Set<string>>()
  const habitLabels = new Map<string, Set<string>>()
  const counts = new Map(labels.map(({ id }) => [id, { incompleteTaskCount: 0, incompleteHabitCount: 0 }]))

  function labelsOf(taskId: string): Set<string> {
    const cached = taskLabels.get(taskId)
    if (cached) return cached
    const task = taskById.get(taskId)
    if (!task) return new Set()
    const ids = new Set(task.taskLabels.map(({ labelId }) => labelId))
    if (task.parentId) labelsOf(task.parentId).forEach((id) => ids.add(id))
    taskLabels.set(taskId, ids)
    return ids
  }

  for (const task of tasks) {
    const derived = model.tasks.get(task.id)!
    if (!derived.isLeaf) continue
    const ids = labelsOf(task.id)
    if (derived.progress >= 100) continue
    for (const id of ids) {
      const count = counts.get(id)
      if (count) count.incompleteTaskCount++
    }
  }
  for (const habit of habits) {
    const ids = new Set(habit.habitLabels.map(({ labelId }) => labelId))
    if (habit.parentTaskId) labelsOf(habit.parentTaskId).forEach((id) => ids.add(id))
    habitLabels.set(habit.id, ids)
    if (model.habits.get(habit.id)!.progress >= 100) continue
    for (const id of ids) {
      const count = counts.get(id)
      if (count) count.incompleteHabitCount++
    }
  }

  const sorted = labels.map((label) => {
    const count = counts.get(label.id)!
    return { ...label, ...count, incompleteCount: count.incompleteTaskCount + count.incompleteHabitCount }
  }).sort((a, b) => b.incompleteCount - a.incompleteCount || a.name.localeCompare(b.name))
  return { labels: sorted, taskLabels, habitLabels }
}
