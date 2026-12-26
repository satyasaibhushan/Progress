import assert from "node:assert/strict"
import { after, test } from "node:test"
import { Prisma } from "@prisma/client"
import { createTestAccount, daysFromToday, db, expectStatus, removeTestAccounts, type ApiClient, type Json } from "./support/api-client"
import { holdTransaction, logFromPreviousRelease, writeLogUnlocked } from "./support/concurrency"

after(removeTestAccounts)

const { ReadCommitted, Serializable } = Prisma.TransactionIsolationLevel
const today = new Date(`${daysFromToday(0)}T00:00:00.000Z`)

async function create(api: ApiClient, url: string, body: object): Promise<Json> {
  return (await expectStatus(201, api.post(url, body))).data
}

async function linkedHabit(prefix: string) {
  const api = await createTestAccount(prefix)
  const root = await create(api, "/api/tasks", { title: "Root" })
  const habit = await create(api, "/api/habits", {
    title: "Habit", type: "DAILY", targetCount: 100, maxCountPerDay: 100, parentTaskId: root.id,
  })
  return { api, root, habit, logUrl: `/api/habits/${habit.id}/log` }
}

async function assertCounts(habitId: string, expected: number) {
  const habit = await db.habit.findUniqueOrThrow({ where: { id: habitId }, include: { habitLogs: true } })
  const logged = habit.habitLogs.reduce((total, { count }) => total + count, 0)
  assert.deepEqual({ logged, cached: habit.currentCount }, { logged: expected, cached: expected })
}

for (const isolationLevel of [Serializable, ReadCommitted]) {
  for (const alreadyLogged of [0, 1]) {
    test(`logging waits for an unlocked ${isolationLevel} writer (${alreadyLogged} logged before)`, async () => {
      const { api, habit, logUrl } = await linkedHabit("unlocked-first")
      if (alreadyLogged) await expectStatus(201, api.post(logUrl, {}))
      const unlocked = await holdTransaction((tx) => writeLogUnlocked(tx, habit.id, today), isolationLevel)
      const locked = api.post(logUrl, {})
      await unlocked.waitForBlocked(1)
      await unlocked.commit()
      assert.equal((await expectStatus(200, locked)).currentCount, alreadyLogged + 2)
      await assertCounts(habit.id, alreadyLogged + 2)
    })
  }
}

test("an unlocked writer that arrives during a logging request is counted or refused", async () => {
  const { api, root, habit, logUrl } = await linkedHabit("locked-first")
  // The request holds the habit and waits to save the parent's progress.
  const parent = await holdTransaction((tx) => tx.$queryRaw`SELECT 1 FROM "tasks" WHERE "id" = ${root.id} FOR UPDATE`)
  const locked = api.post(logUrl, {})
  await parent.waitForBlocked(1)
  const unlocked = logFromPreviousRelease(habit.id, today).then(() => 1, () => 0)
  await parent.waitForBlocked(2)
  await parent.commit()
  const { status } = await locked
  assert.ok(status < 300, `status ${status}`)
  await assertCounts(habit.id, 1 + await unlocked)
})

test("a logging request that loses a deadlock is retried", async () => {
  const { api, habit, logUrl } = await linkedHabit("deadlock")
  await expectStatus(201, api.post(logUrl, {}))
  const unlocked = await holdTransaction((tx) => tx.$queryRaw`SELECT 1 FROM "habit_logs" WHERE "habitId" = ${habit.id} FOR UPDATE`)
  // The request holds the habit and waits for the log; the writer then needs the habit.
  const locked = api.post(logUrl, {})
  await unlocked.waitForBlocked(1)
  await unlocked.commit((tx) => writeLogUnlocked(tx, habit.id, today))
  assert.equal((await expectStatus(200, locked)).currentCount, 3)
  await assertCounts(habit.id, 3)
})

test("writers from both releases racing freely lose nothing", async () => {
  const { api, habit, logUrl } = await linkedHabit("mixed")
  const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) =>
    i % 3 === 0
      ? logFromPreviousRelease(habit.id, today)
      : api.post(logUrl, {}).then(({ status }) => assert.ok(status < 300, `status ${status}`))
  ))
  // The previous release may give up after its three attempts, but only with an error.
  const requests = results.filter((_, i) => i % 3 !== 0)
  assert.deepEqual(requests.filter(({ status }) => status === "rejected"), [])
  await assertCounts(habit.id, results.filter(({ status }) => status === "fulfilled").length)
})

for (const drift of [0, 7]) {
  test(`saving a tree keeps a concurrent log increment (cached count off by ${drift})`, async () => {
    const { api, root, habit, logUrl } = await linkedHabit("tree-save")
    const group = await create(api, "/api/groups", { name: "Group" })
    await expectStatus(201, api.post(logUrl, {}))
    await db.habit.update({ where: { id: habit.id }, data: { currentCount: { increment: drift } } })
    const unlocked = await holdTransaction((tx) => writeLogUnlocked(tx, habit.id, today))
    // The new group reaches the habit, so its row is saved.
    const regroup = api.put(`/api/tasks/${root.id}`, { groupId: group.id })
    await unlocked.waitForBlocked(1)
    await unlocked.commit()
    await expectStatus(200, regroup)
    await assertCounts(habit.id, 2)
  })
}

test("saving a tree writes only the columns it changed", async () => {
  const api = await createTestAccount("columns")
  const group = await create(api, "/api/groups", { name: "Group" })
  const root = await create(api, "/api/tasks", { title: "Root" })
  const leaf = await create(api, "/api/tasks", { title: "Leaf", parentId: root.id, progress: 10 })
  const other = await holdTransaction((tx) => tx.task.update({
    where: { id: leaf.id }, data: { progress: 60, startDate: today },
  }))
  const regroup = api.put(`/api/tasks/${root.id}`, { groupId: group.id })
  await other.waitForBlocked(1)
  await other.commit()
  await expectStatus(200, regroup)
  const stored = await db.task.findUniqueOrThrow({ where: { id: leaf.id } })
  assert.deepEqual([stored.groupId, stored.progress, stored.startDate], [group.id, 60, today])
})

test("deleting a label waits for the mutation that is spreading it", async () => {
  const api = await createTestAccount("label-delete")
  const label = await create(api, "/api/labels", { name: "Label" })
  const root = await create(api, "/api/tasks", { title: "Root", labelIds: [label.id] })
  const child = await create(api, "/api/tasks", { title: "Child" })
  const habit = await create(api, "/api/habits", { title: "Habit", type: "DAILY", targetCount: 5, parentTaskId: child.id })
  // The move has loaded the label and waits to update the child before linking it.
  const row = await holdTransaction((tx) => tx.$queryRaw`SELECT 1 FROM "tasks" WHERE "id" = ${child.id} FOR UPDATE`)
  const move = api.put(`/api/tasks/${child.id}`, { parentId: root.id })
  await row.waitForBlocked(1)
  const removal = api.delete(`/api/labels/${label.id}`)
  await Promise.race([removal, row.waitForBlocked(2)])
  await row.commit()
  await expectStatus(200, move)
  await expectStatus(200, removal)
  for (const url of [`/api/tasks/${child.id}`, `/api/habits/${habit.id}`]) {
    assert.deepEqual((await expectStatus(200, api.get(url))).data.labels, [])
  }
})

for (const [kind, name] of [["group", "Group"], ["label", "Label"]]) {
  test(`deleting a ${kind} twice at once finds it only once`, async () => {
    const api = await createTestAccount(`${kind}-double-delete`)
    const { id } = await create(api, `/api/${kind}s`, { name: "Once" })
    const account = await holdTransaction((tx) => tx.$queryRaw`SELECT 1 FROM "users" WHERE "id" = ${api.userId} FOR UPDATE`)
    const removals = [api.delete(`/api/${kind}s/${id}`), api.delete(`/api/${kind}s/${id}`)]
    await account.waitForBlocked(2)
    await account.commit()
    const responses = await Promise.all(removals)
    assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 404])
    assert.equal(responses.find(({ status }) => status === 404)!.body.error, `${name} not found`)
  })

  test(`creating the same ${kind} twice at once succeeds only once`, async () => {
    const api = await createTestAccount(`${kind}-double-create`)
    const account = await holdTransaction((tx) => tx.$queryRaw`SELECT 1 FROM "users" WHERE "id" = ${api.userId} FOR UPDATE`)
    const creations = [api.post(`/api/${kind}s`, { name: "Same" }), api.post(`/api/${kind}s`, { name: "same" })]
    await account.waitForBlocked(2)
    await account.commit()
    assert.deepEqual((await Promise.all(creations)).map(({ status }) => status).sort(), [201, 400])
  })
}
