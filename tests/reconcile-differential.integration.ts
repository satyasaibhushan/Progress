import assert from "node:assert/strict"
import { after, test } from "node:test"
import { ApiClient, createTestUser, daysFromToday, db, deleteTestUser, type Json } from "./support/api-client"
import {
  reconcileUserGroupInheritance,
  reconcileUserLabelInheritance,
  reconcileUserProgress,
} from "./support/full-account-reconcile"
import { createMutator, snapshotAccount } from "./support/random-mutations"

after(() => db.$disconnect())

async function withAccount(run: (api: ApiClient, userId: string) => Promise<void>) {
  const user = await createTestUser("reconcile")
  try {
    await run(new ApiClient(user.id), user.id)
  } finally {
    await deleteTestUser(user.id)
  }
}

/** The old full-account pass must agree with every row, including untouched updatedAt values. */
async function assertFullAccountPassAgrees(userId: string, context: string) {
  const stored = await snapshotAccount(userId)
  await reconcileUserGroupInheritance(userId)
  await reconcileUserLabelInheritance(userId)
  await reconcileUserProgress(userId)
  assert.deepEqual(await snapshotAccount(userId), stored, context)
}

async function create(api: ApiClient, url: string, body: object): Promise<Json> {
  const response = await api.post(url, body)
  assert.equal(response.status, 201, JSON.stringify(response.body))
  return response.body.data
}

const SEEDS = (process.env.DIFFERENTIAL_SEEDS ?? "1,2,3,4").split(",").map(Number)
const STEPS = Number(process.env.DIFFERENTIAL_STEPS ?? 60)

for (const seed of SEEDS) {
  test(`tree-scoped reconciliation matches the full-account pass (seed ${seed})`, () =>
    withAccount(async (api, userId) => {
      const mutate = createMutator(api, seed)
      for (let step = 1; step <= STEPS; step += 1) {
        const { description, response } = await mutate()
        const context = `seed ${seed}, step ${step}: ${description} -> ${response.status}`
        assert.ok(response.status < 500, `${context} ${JSON.stringify(response.body)}`)
        await assertFullAccountPassAgrees(userId, context)

        // A task update renders its response from memory; it must equal what was stored.
        if (response.status === 200 && response.body.data?.children) {
          await assertRenderedAsStored(response.body.data, context)
        }
      }
    }))
}

async function assertRenderedAsStored(view: Json, context: string) {
  const stored = await db.task.findUniqueOrThrow({
    where: { id: view.id },
    include: {
      group: { select: { id: true, name: true, color: true } },
      parent: { select: { id: true, title: true } },
      taskLabels: true,
      habits: { include: { habitLabels: true } },
      children: { select: { id: true } },
    },
  })
  const date = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null
  const ids = (items: Array<{ id: string }>) => items.map(({ id }) => id).sort()
  const { children, habits, labels, _count, ...fields } = view
  const { children: storedChildren, habits: storedHabits, taskLabels, directGroupId, ...storedFields } = stored
  assert.equal("directGroupId" in view, false, `${context}: ${directGroupId} leaked`)
  assert.deepEqual(fields, {
    ...storedFields,
    startDate: date(stored.startDate),
    deadline: date(stored.deadline),
    createdAt: stored.createdAt.toISOString(),
    updatedAt: stored.updatedAt.toISOString(),
    total_weight: stored.total_weight?.toString() ?? null,
    weighted_progress: stored.weighted_progress?.toString() ?? null,
  }, context)
  assert.deepEqual(_count, { children: storedChildren.length, habits: storedHabits.length }, context)
  assert.deepEqual(ids(labels), taskLabels.map(({ labelId }) => labelId).sort(), context)
  assert.deepEqual(ids(children), ids(storedChildren), context)
  assert.deepEqual(ids(habits), ids(storedHabits), context)
  for (const habit of habits) {
    const match = storedHabits.find(({ id }) => id === habit.id)!
    assert.deepEqual(
      [habit.groupId, habit.currentCount, habit.startDate, habit.endDate, habit.updatedAt, ids(habit.labels)],
      [match.groupId, match.currentCount, date(match.startDate), date(match.endDate),
        match.updatedAt.toISOString(), match.habitLabels.map(({ labelId }) => labelId).sort()],
      context
    )
  }
  for (const child of children) await assertRenderedAsStored(child, context)
}

test("a mutation leaves other trees and unaffected rows untouched", () =>
  withAccount(async (api, userId) => {
    const tree = async (title: string) => {
      const root = await create(api, "/api/tasks", { title })
      const left = await create(api, "/api/tasks", { title: "left", parentId: root.id, progress: 10 })
      const right = await create(api, "/api/tasks", { title: "right", parentId: root.id, progress: 20 })
      return { root, left, right }
    }
    const [changed, other] = [await tree("changed"), await tree("other")]
    const before = await snapshotAccount(userId)
    assert.equal((await api.put(`/api/tasks/${changed.left.id}`, { progress: 90 })).status, 200)
    const after = await snapshotAccount(userId)
    const touched = after.tasks
      .filter((task, index) => task.updatedAt.getTime() !== before.tasks[index].updatedAt.getTime())
      .map(({ id }) => id)
    assert.deepEqual(touched.sort(), [changed.root.id, changed.left.id].sort())
    assert.equal(after.tasks.find(({ id }) => id === changed.root.id)!.progress, 55)
    assert.equal(after.tasks.find(({ id }) => id === other.root.id)!.progress, 15)
  }))

test("overlapping mutations in one tree never lose an update", () =>
  withAccount(async (api, userId) => {
    const root = await create(api, "/api/tasks", { title: "root" })
    const leaves = []
    for (let i = 0; i < 6; i += 1) {
      leaves.push(await create(api, "/api/tasks", { title: `leaf ${i}`, parentId: root.id }))
    }
    const habit = await create(api, "/api/habits", {
      title: "habit", type: "DAILY", targetCount: 10, maxCountPerDay: 4, parentTaskId: root.id,
    })
    const responses = await Promise.all([
      ...leaves.map((leaf) => api.put(`/api/tasks/${leaf.id}`, { progress: 100 })),
      ...Array.from({ length: 6 }, () => api.post(`/api/habits/${habit.id}/log`, { count: 1 })),
    ])
    assert.deepEqual(responses.slice(0, 6).map(({ status }) => status), Array(6).fill(200))
    // The day allows four; exactly one request creates the log and two are refused.
    assert.deepEqual(responses.slice(6).map(({ status }) => status).sort(), [200, 200, 200, 201, 400, 400])
    const stored = await db.task.findUniqueOrThrow({ where: { id: root.id } })
    assert.equal(stored.progress, 91.43)
    await assertFullAccountPassAgrees(userId, "after overlapping mutations")
  }))

test("a drifted habit count is repaired together with the log that is written", () =>
  withAccount(async (api, userId) => {
    const root = await create(api, "/api/tasks", { title: "root" })
    const habit = await create(api, "/api/habits", {
      title: "habit", type: "DAILY", targetCount: 10, maxCountPerDay: 5, parentTaskId: root.id,
    })
    const url = `/api/habits/${habit.id}/log`
    const first = await api.post(url, { count: 2, date: daysFromToday(-1) })
    const count = async () => (await db.habit.findUniqueOrThrow({ where: { id: habit.id } })).currentCount
    const drift = () => db.habit.update({ where: { id: habit.id }, data: { currentCount: 9 } })

    await drift()
    assert.equal((await api.post(url, { count: 1 })).body.currentCount, 3)
    assert.equal(await count(), 3)
    await drift()
    assert.equal((await api.patch(url, { logId: first.body.data.id, count: 4 })).body.currentCount, 5)
    assert.equal(await count(), 5)
    await drift()
    assert.equal((await api.delete(url, { logId: first.body.data.id })).body.currentCount, 1)
    assert.equal(await count(), 1)
    await assertFullAccountPassAgrees(userId, "after repairs")
  }))

test("a failure while reconciling rolls the mutation back", () =>
  withAccount(async (api, userId) => {
    const parent = await create(api, "/api/tasks", { title: "parent" })
    const child = await create(api, "/api/tasks", { title: "child", parentId: parent.id })
    const habit = await create(api, "/api/habits", {
      title: "habit", type: "DAILY", targetCount: 10, parentTaskId: child.id,
    })
    // Only reachable by writing around the API: a cycle makes the tree underivable.
    await db.task.update({ where: { id: parent.id }, data: { parentId: child.id } })
    const before = await snapshotAccount(userId)
    // The habit row is deleted before its former tree is reconciled.
    assert.equal((await api.delete(`/api/habits/${habit.id}`)).status, 500)
    assert.deepEqual(await snapshotAccount(userId), before)
  }))

test("deleting a group restores the direct groups it was hiding", () =>
  withAccount(async (api, userId) => {
    const outer = await create(api, "/api/groups", { name: "outer" })
    const own = await create(api, "/api/groups", { name: "own" })
    const child = await create(api, "/api/tasks", { title: "child", groupId: own.id })
    const root = await create(api, "/api/tasks", { title: "root", groupId: outer.id })
    const moved = await api.put(`/api/tasks/${child.id}`, { parentId: root.id })
    assert.equal(moved.body.data.groupId, outer.id)
    assert.equal((await api.delete(`/api/groups/${outer.id}`)).status, 200)
    assert.equal((await api.get(`/api/tasks/${child.id}`)).body.data.groupId, own.id)
    await assertFullAccountPassAgrees(userId, "after group deletion")
  }))

test("a task and a habit that share an id keep their own labels", () =>
  withAccount(async (api, userId) => {
    const [taskLabel, habitLabel, added] = await Promise.all(
      ["task", "habit", "added"].map((name) => create(api, "/api/labels", { name }))
    )
    const id = `shared-${userId}`
    await db.task.create({ data: { id, title: "task", userId, taskLabels: { create: { labelId: taskLabel.id } } } })
    await db.habit.create({
      data: {
        id, title: "habit", userId, targetCount: 5, parentTaskId: id,
        habitLabels: { create: { labelId: habitLabel.id } },
      },
    })
    const names = (item: Json) => item.labels.map(({ name }: Json) => name).sort()

    const updated = await api.put(`/api/tasks/${id}`, { importance: 10 })
    assert.equal(updated.status, 200, JSON.stringify(updated.body))
    assert.deepEqual(names(updated.body.data), ["task"])
    assert.deepEqual(names(updated.body.data.habits[0]), ["habit", "task"])
    assert.equal((await api.post(`/api/habits/${id}/labels`, { labelId: added.id })).status, 200)
    assert.deepEqual(names((await api.get(`/api/tasks/${id}`)).body.data), ["task"])
    assert.deepEqual(names((await api.get(`/api/habits/${id}`)).body.data), ["added", "habit", "task"])
    await assertFullAccountPassAgrees(userId, "after sharing an id")
  }))

test("updates that change nothing leave updatedAt alone", () =>
  withAccount(async (api) => {
    const label = await create(api, "/api/labels", { name: "label" })
    const group = await create(api, "/api/groups", { name: "group" })
    const root = await create(api, "/api/tasks", { title: "root", groupId: group.id })
    const items = [
      ["/api/tasks", await create(api, "/api/tasks", { title: "task" })],
      ["/api/habits", await create(api, "/api/habits", { title: "daily", type: "DAILY", targetCount: 5, activeDays: [1, 3] })],
      ["/api/habits", await create(api, "/api/habits", { title: "weekly", type: "WEEKLY", targetCount: 5, countPerPeriod: 2 })],
      ["/api/tasks", await create(api, "/api/tasks", { title: "grouped task", parentId: root.id })],
      ["/api/habits", await create(api, "/api/habits", { title: "grouped habit", type: "DAILY", targetCount: 5, parentTaskId: root.id })],
    ] as const
    for (const [url, item] of items) {
      for (const body of [{}, { labelIds: [label.id] }, { labelIds: [] }]) {
        const { status, body: { data } } = await api.put(`${url}/${item.id}`, body)
        assert.equal(status, 200)
        assert.equal(data.updatedAt, item.updatedAt, `${item.title} ${JSON.stringify(body)}`)
      }
      const { body: { data } } = await api.put(`${url}/${item.id}`, { importance: 99 })
      assert.notEqual(data.updatedAt, item.updatedAt)
    }
    const [, habit] = items[1]
    const before = (await api.get(`/api/habits/${habit.id}`)).body.data
    const same = { targetCount: 5, maxCountPerDay: 1, countPerPeriod: 9 }
    assert.equal((await api.put(`/api/habits/${habit.id}`, same)).body.data.updatedAt, before.updatedAt)
  }))
