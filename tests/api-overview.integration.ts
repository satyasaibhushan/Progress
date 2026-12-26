import assert from "node:assert/strict"
import { after, test } from "node:test"
import { getAllLeafTasks } from "@/lib/item-metrics"
import type { Overview } from "@/lib/api/overview"
import type { Group, Habit, Label, Task } from "@/types"
import { createTestAccount, daysFromToday, db, expectStatus, queries, removeTestAccounts, resetQueries } from "./support/api-client"

after(removeTestAccounts)

test("overview matches the full lists without sending trees or log history", async () => {
  const api = await createTestAccount("overview")
  const userId = api.userId!
  const other = await createTestAccount("other")
  await db.task.create({ data: { userId: other.userId!, title: "Private" } })
  await db.habit.create({ data: { userId: other.userId!, title: "Private", targetCount: 1 } })
  const read = async (path: string) => (await expectStatus(200, api.get("/api/" + path))).data
  assert.deepEqual(await read("overview"), { groups: [], labels: [], leafTasks: [], habits: [] })

  const group = await db.group.create({ data: { userId, name: "Work" } })
  const label = await db.label.create({ data: { userId, name: "Inherited" } })
  const parent = await db.task.create({ data: {
    title: "Parent", userId, groupId: group.id, taskLabels: { create: { labelId: label.id } },
  } })
  const linked = await db.task.create({ data: { userId, title: "Linked", parentId: parent.id } })
  await db.task.create({ data: {
    userId, title: "Leaf", parentId: parent.id, deadline: new Date(daysFromToday(1)), progress: 72.25,
  } })
  const habit = await db.habit.create({ data: {
    userId, title: "Daily", targetCount: 41, parentTaskId: linked.id, groupId: group.id,
    habitLogs: { create: Array.from({ length: 40 }, (_, i) => ({ date: new Date(daysFromToday(-i)) })) },
  } })
  await db.habit.create({ data: {
    userId, title: "Upcoming", type: "WEEKLY", targetCount: 1, startDate: new Date(daysFromToday(3)),
  } })
  await db.habit.update({ where: { id: habit.id }, data: { currentCount: 0 } })

  const tasks: Task[] = await read("tasks?include=children")
  const habits: Habit[] = await read("habits?includeLogs=true")
  const groups: Group[] = await read("groups")
  const labels: Label[] = await read("labels")
  resetQueries()
  const overview: Overview = await read("overview")
  assert.ok(queries.statements <= 8)
  assert.deepEqual(overview.leafTasks, getAllLeafTasks(tasks).map(({ progress, deadline }) => ({
    progress, deadline, labelIds: [label.id],
  })))
  assert.deepEqual(overview.habits, habits.map((item) => ({
    id: item.id, title: item.title, type: item.type, importance: item.importance,
    groupId: item.groupId, startDate: item.startDate, currentCount: item.currentCount,
    targetCount: item.targetCount, progress: item.progress, streak: item.streak,
    currentPeriodComplete: item.currentPeriodComplete, labelIds: item.id === habit.id ? [label.id] : [],
  })))
  assert.equal(overview.habits[0].streak, 40)
  assert.deepEqual(overview.groups, groups.map((item) => ({
    id: item.id, name: item.name, color: item.color, progress: item.progress,
    taskCount: item.taskCount, habitCount: item.habitCount, incompleteCount: item.incompleteCount,
    incompleteTaskCount: item.incompleteTaskCount, incompleteHabitCount: item.incompleteHabitCount,
  })))
  assert.deepEqual(overview.labels, labels.map((item) => ({
    id: item.id, name: item.name, color: item.color, incompleteCount: item.incompleteCount,
    incompleteTaskCount: item.incompleteTaskCount, incompleteHabitCount: item.incompleteHabitCount,
  })))

  await db.habitLog.create({ data: { habitId: habit.id, date: new Date(daysFromToday(-40)) } })
  const refreshed: Overview = await read("overview")
  assert.equal(refreshed.habits.find(({ id }) => id === habit.id)?.progress, 100)
  assert.equal(refreshed.labels[0].incompleteCount, 1)
})
