import assert from "node:assert/strict"
import { after, test } from "node:test"
import { getProgressItem, listProgressHabits, listProgressTasks } from "@/lib/mcp/progress-data"
import { createTestAccount, daysFromToday, db, expectStatus, removeTestAccounts, type ApiClient, type Json } from "./support/api-client"

after(removeTestAccounts)

const archive = (api: ApiClient, id: string, archived: unknown) => api.put(`/api/tasks/${id}/archive`, { archived })
const ids = (items: Json[]) => items.map(({ id }) => id)

async function account() {
  const api = await createTestAccount("api-archive")
  const make = async (path: string, body: Json): Promise<Json> => (await expectStatus(201, api.post(path, body))).data
  const label = await make("/api/labels", { name: "Board" })
  const group = await make("/api/groups", { name: "Goals" })
  const dates = { startDate: daysFromToday(-20), deadline: daysFromToday(10) }
  const goal = await make("/api/tasks", { title: "Read", ...dates, labelIds: [label.id], groupId: group.id })
  const child = await make("/api/tasks", { title: "Book", ...dates, parentId: goal.id, progress: 40 })
  const habit = await make("/api/habits", {
    title: "Pages", type: "DAILY", targetCount: 10, importance: 50, parentTaskId: goal.id,
    startDate: dates.startDate, endDate: dates.deadline,
  })
  const kept = await make("/api/tasks", { title: "Keep", ...dates })
  return { api, make, label, group, goal, child, habit, kept, userId: api.userId! }
}

test("an archived tree leaves every live view and appears only under archived", async () => {
  const { api, label, group, goal, child, habit, kept, userId } = await account()
  await expectStatus(200, archive(api, goal.id, true))
  const data = async (url: string) => (await expectStatus(200, api.get(url))).data

  assert.deepEqual(ids(await data("/api/tasks")), [kept.id])
  assert.deepEqual(ids(await data("/api/tasks?include=children&parentId=null")), [kept.id])
  const active = await expectStatus(200, api.get("/api/tasks?include=children&parentId=null&paginate=true&status=active"))
  assert.deepEqual(ids(active.data), [kept.id])
  assert.deepEqual(active.statusCounts, { active: 1, future: 0, completed: 0, archived: 1 })
  const archived = await expectStatus(200, api.get("/api/tasks?include=children&parentId=null&paginate=true&status=archived"))
  assert.deepEqual(ids(archived.data), [goal.id])
  assert.deepEqual(ids(archived.data[0].children), [child.id])
  assert.deepEqual(ids(archived.data[0].habits), [habit.id])

  assert.deepEqual(await data("/api/habits"), [])
  assert.deepEqual(await data("/api/suggestions?limit=20&randomize=false").then(ids), [kept.id])
  const overview = await expectStatus(200, api.get("/api/overview"))
  assert.deepEqual([(overview.data ?? overview).leafTasks.length, (overview.data ?? overview).habits.length], [1, 0])
  assert.deepEqual((await data("/api/groups")).map(({ taskCount, habitCount }: Json) => [taskCount, habitCount]), [[0, 0]])
  assert.equal((await data("/api/labels"))[0].incompleteCount, 0)
  assert.deepEqual(await data(`/api/groups/${group.id}/items`), { tasks: [], habits: [] })
  const labelled = await data(`/api/labels/${label.id}/items`)
  assert.deepEqual([labelled.tasks, labelled.habits], [[], []])
  assert.deepEqual(ids(await data("/api/search?q=read")), [goal.id])
  assert.deepEqual(await data("/api/search?q=pages"), [])

  const list = { status: "all" as const, limit: 100 }
  assert.deepEqual(ids((await listProgressTasks(userId, list)).tasks), [kept.id])
  assert.deepEqual((await listProgressHabits(userId, { ...list, type: "all" })).habits, [])
  await assert.rejects(getProgressItem(userId, "task", goal.id), /Task not found/)
})

test("restoring gives back exactly what was archived", async () => {
  const { api, goal, habit, userId } = await account()
  await expectStatus(201, api.post(`/api/habits/${habit.id}/log`, { date: daysFromToday(0), count: 1 }))
  const snapshot = () => Promise.all([
    db.task.findMany({ where: { userId }, include: { taskLabels: true }, orderBy: { id: "asc" } }),
    db.habit.findMany({ where: { userId }, include: { habitLabels: true, habitLogs: true }, orderBy: { id: "asc" } }),
  ])
  const before = await snapshot()
  const { data } = await expectStatus(200, archive(api, goal.id, true))
  assert.ok(data.archivedAt && data.children[0].archivedAt)
  const [stamped] = await snapshot()
  assert.deepEqual(stamped.map((task) => ({ ...task, archivedAt: null })), before[0])
  // Archiving twice keeps the first date.
  assert.equal((await expectStatus(200, archive(api, goal.id, true))).data.archivedAt, data.archivedAt)
  await expectStatus(200, archive(api, goal.id, false))
  assert.deepEqual(await snapshot(), before)
})

test("a title is free while archived, and restoring onto a taken one is refused", async () => {
  const { api, make, goal } = await account()
  await expectStatus(200, archive(api, goal.id, true))
  const next = await make("/api/tasks", { title: "Read" })
  assert.deepEqual(await expectStatus(400, archive(api, goal.id, false)), { error: "A task with this title already exists at this level" })
  await expectStatus(200, api.delete(`/api/tasks/${next.id}`))
  const nextHabit = await make("/api/habits", { title: "Pages", type: "DAILY", targetCount: 5, importance: 50 })
  assert.deepEqual(await expectStatus(400, archive(api, goal.id, false)), { error: "A habit with this title already exists" })
  await expectStatus(200, api.delete(`/api/habits/${nextHabit.id}`))
  await expectStatus(200, archive(api, goal.id, false))
})

test("only whole trees are archived, and an archived tree keeps its shape", async () => {
  const { api, goal, child, kept } = await account()
  await expectStatus(400, archive(api, child.id, true))
  await expectStatus(400, archive(api, goal.id, "yes"))
  await expectStatus(404, archive(await createTestAccount("api-archive-stranger"), goal.id, true))
  await expectStatus(200, archive(api, goal.id, true))
  const closed = { error: "The parent task is archived. Restore it first." }
  assert.deepEqual(await expectStatus(400, api.post("/api/tasks", { title: "New", parentId: goal.id })), closed)
  assert.deepEqual(await expectStatus(400, api.put(`/api/tasks/${kept.id}`, { parentId: goal.id })), closed)
  assert.deepEqual(await expectStatus(400, api.post("/api/habits", {
    title: "New", type: "DAILY", targetCount: 5, importance: 50, parentTaskId: goal.id,
  })), closed)
  await expectStatus(400, api.put(`/api/tasks/${child.id}`, { parentId: null }))
})
