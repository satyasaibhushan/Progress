import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createTestAccount, db, expectStatus, queries, removeTestAccounts, resetQueries } from "./support/api-client"

after(removeTestAccounts)

test("empty group lists skip the account graph", async () => {
  const api = await createTestAccount("no-groups")
  resetQueries()
  assert.deepEqual(await expectStatus(200, api.get("/api/groups")), { data: [] })
  assert.equal(queries.statements, 1)
})

test("summaries count inherited leaves once, weigh roots and use log totals even if caches drift", async () => {
  const api = await createTestAccount("summary")
  const userId = api.userId!
  const group = await db.group.create({ data: { userId, name: "Work" } })
  await db.group.create({ data: { userId, name: "Empty" } })
  const label = await db.label.create({ data: { userId, name: "Project" } })
  const root = await db.task.create({ data: {
    userId, title: "Root", groupId: group.id, taskLabels: { create: { labelId: label.id } },
  } })
  const linked = await db.task.create({ data: { userId, title: "Linked", parentId: root.id } })
  await db.task.create({ data: { userId, title: "Leaf", parentId: root.id, progress: 50 } })
  const habit = await db.habit.create({ data: {
    userId, title: "Done", parentTaskId: linked.id, targetCount: 3,
    habitLogs: { create: [{ date: new Date("2026-01-01"), count: 2 }, { date: new Date("2026-01-02"), count: 1 }] },
  } })
  await db.habit.update({ where: { id: habit.id }, data: { currentCount: 0 } })
  await db.habit.create({ data: {
    userId, title: "No logs", groupId: group.id, targetCount: 3, currentCount: 3,
    habitLabels: { create: { labelId: label.id } },
  } })

  resetQueries()
  const { data } = await expectStatus(200, api.get("/api/groups?limit=1"))
  assert.ok(queries.statements <= 4)
  assert.equal(data.length, 1)
  const [summary] = data
  assert.equal(summary.id, group.id)
  assert.deepEqual(summary._count, { tasks: 1, habits: 1 })
  assert.deepEqual([summary.progress, summary.taskCount, summary.habitCount, summary.incompleteCount], [50, 1, 2, 2])
  const [counts] = (await expectStatus(200, api.get("/api/labels"))).data
  assert.deepEqual([counts.incompleteTaskCount, counts.incompleteHabitCount, counts.incompleteCount], [1, 1, 2])
})
