import type { Prisma } from "@prisma/client"
import type { HierarchyScope, LabelLink, ScopeHabit, ScopeTask } from "@/lib/server/domain/hierarchy-scope"
import { serializeHabit, serializeTask } from "@/lib/utils"

const GROUP = { select: { id: true, name: true, color: true } } satisfies Prisma.GroupDefaultArgs
const TITLED_TASK = { select: { id: true, title: true } } satisfies Prisma.TaskDefaultArgs

export const TASK_INCLUDE = {
  group: GROUP,
  parent: TITLED_TASK,
  taskLabels: { include: { label: true } },
  _count: { select: { children: true, habits: true } },
} satisfies Prisma.TaskInclude

export const HABIT_INCLUDE = {
  group: GROUP,
  parentTask: TITLED_TASK,
  habitLabels: { include: { label: true } },
  _count: { select: { habitLogs: true } },
} satisfies Prisma.HabitInclude

function groupOf(scope: HierarchyScope, groupId: string | null) {
  return (groupId && scope.groups.get(groupId)) || null
}

function titledTask(scope: HierarchyScope, taskId: string | null) {
  const task = taskId ? scope.tasks.get(taskId) : undefined
  return task ? { id: task.row.id, title: task.row.title } : null
}

function labelsOf(scope: HierarchyScope, links: LabelLink[]) {
  return links.flatMap(({ labelId }) => scope.labels.get(labelId) ?? [])
}

type TaskViewOptions = {
  /** Nest linked habits, each with its own group. */
  habits?: boolean
  /** Nest child tasks recursively. */
  children?: boolean
  /** Extra response fields for a nested habit. */
  habitMetrics?: (habit: ScopeHabit) => Record<string, unknown>
}

/** Renders tasks from a scope without another query; a scope always holds whole trees. */
export function viewTask(scope: HierarchyScope, taskId: string, options: TaskViewOptions = {}): unknown {
  const childrenByParentId = Map.groupBy(
    [...scope.tasks.values()].sort((left, right) =>
      right.row.importance - left.row.importance ||
      right.row.createdAt.getTime() - left.row.createdAt.getTime()
    ),
    ({ row }) => row.parentId
  )
  const habitsByTaskId = Map.groupBy(scope.habits.values(), ({ row }) => row.parentTaskId)

  const view = ({ row, labels }: ScopeTask): Record<string, unknown> => {
    const children = childrenByParentId.get(row.id) ?? []
    const habits = habitsByTaskId.get(row.id) ?? []
    return {
      ...row,
      group: groupOf(scope, row.groupId),
      parent: titledTask(scope, row.parentId),
      _count: { children: children.length, habits: habits.length },
      labels: labelsOf(scope, labels),
      ...(options.habits && {
        habits: habits.map((habit) => ({
          ...habit.row,
          group: groupOf(scope, habit.row.groupId),
          labels: labelsOf(scope, habit.labels),
          ...options.habitMetrics?.(habit),
        })),
      }),
      ...(options.children && { children: children.map(view) }),
    }
  }
  return serializeTask(view(scope.tasks.get(taskId)!))
}

export function viewHabit(
  scope: HierarchyScope,
  { row, labels, logs }: ScopeHabit,
  metrics: Record<string, unknown> = {}
): unknown {
  return serializeHabit({
    ...row,
    group: groupOf(scope, row.groupId),
    parentTask: titledTask(scope, row.parentTaskId),
    labels: labelsOf(scope, labels),
    _count: { habitLogs: logs.length },
    ...metrics,
  })
}
