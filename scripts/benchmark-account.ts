import { db } from "../tests/support/api-client"

export const TREES = 20
const TASKS_PER_TREE = 25
const HABITS = 100
const LOGS_PER_HABIT = 10
const day = (offset: number) => new Date(Date.UTC(2026, 0, 1 + offset))

export async function seed(userId: string) {
  const key = userId.slice(-8)
  const groupIds = Array.from({ length: 5 }, (_, i) => `g${i}-${key}`)
  const labelIds = Array.from({ length: 10 }, (_, i) => `l${i}-${key}`)
  await db.group.createMany({ data: groupIds.map((id, i) => ({ id, name: `Group ${i}`, userId })) })
  await db.label.createMany({ data: labelIds.map((id, i) => ({ id, name: `Label ${i}`, userId })) })

  // 1 root > 3 areas > 9 projects > 12 leaves
  const taskId = (tree: number, node: number) => `t${tree}-${node}-${key}`
  const parentNode = (node: number) => (node === 0 ? null : node <= 3 ? 0 : node <= 12 ? 1 + ((node - 4) % 3) : 4 + ((node - 13) % 9))
  const nodes = Array.from({ length: TASKS_PER_TREE }, (_, node) => node)
  for (const level of [nodes.slice(0, 1), nodes.slice(1, 4), nodes.slice(4, 13), nodes.slice(13)]) {
    await db.task.createMany({
      data: Array.from({ length: TREES }, (_, tree) => level.map((node) => {
        const parent = parentNode(node)
        const direct = node === 0 ? groupIds[tree % 5] : null
        return {
          id: taskId(tree, node), title: `Task ${tree}.${node}`, userId,
          parentId: parent === null ? null : taskId(tree, parent),
          importance: 10 + ((tree * 7 + node * 13) % 90), progress: (tree * 3 + node * 11) % 101,
          groupId: direct, directGroupId: direct,
          ...(node === 0 ? { startDate: day(0), deadline: day(3650) } : {}),
        }
      })).flat(),
    })
  }
  await db.taskLabel.createMany({
    data: Array.from({ length: TREES }, (_, tree) => [
      { taskId: taskId(tree, 0), labelId: labelIds[tree % 10] },
      { taskId: taskId(tree, 1), labelId: labelIds[(tree + 1) % 10] },
    ]).flat(),
  })
  const habitId = (i: number) => `h${i}-${key}`
  await db.habit.createMany({
    data: Array.from({ length: HABITS }, (_, i) => ({
      id: habitId(i), title: `Habit ${i}`, userId, targetCount: 1_000, maxCountPerDay: 100_000,
      importance: 10 + (i % 90), parentTaskId: i < 80 ? taskId(i % TREES, 4 + Math.floor(i / TREES)) : null,
    })),
  })
  await db.habitLog.createMany({
    data: Array.from({ length: HABITS }, (_, i) =>
      Array.from({ length: LOGS_PER_HABIT }, (_, log) => ({ habitId: habitId(i), date: day(log), count: 1 + ((i + log) % 5) }))
    ).flat(),
  })
  return { taskId, habitId, labelIds }
}
