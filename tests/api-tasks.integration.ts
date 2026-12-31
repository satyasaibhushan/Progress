import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { ApiClient, createTestAccount, daysFromToday, expectStatus, removeTestAccounts, type Json } from "./support/api-client"

let api: ApiClient
let group: Json
let goal: Json

after(removeTestAccounts)

before(async () => {
  api = await createTestAccount("api-tasks")
  group = (await expectStatus(201, api.post("/api/groups", {
    name: "Work", description: "Work related tasks", color: "#3b82f6",
  }))).data
  goal = (await expectStatus(201, api.post("/api/tasks", {
    title: "Goal", description: "Test goal", importance: 90, progress: 0,
    startDate: daysFromToday(0), deadline: `${daysFromToday(30)}T10:00:00.000Z`, groupId: group.id, parentId: null,
  }))).data
})

const refuses = async (status: number, error: string, response: ReturnType<ApiClient["call"]>, extra = {}) =>
  assert.deepEqual(await expectStatus(status, response), { error, ...extra })

test("requests without a session are refused", async () => {
  const anonymous = new ApiClient(null)
  for (const url of ["/api/tasks", "/api/habits", "/api/groups", "/api/labels", "/api/suggestions", `/api/tasks/${goal.id}`]) {
    await refuses(401, "Unauthorized", anonymous.get(url))
  }
  await refuses(401, "Unauthorized", anonymous.post("/api/tasks", { title: "Nope" }))
})

test("another account's items look missing", async () => {
  const stranger = await createTestAccount("api-stranger")
  await refuses(404, "Task not found", stranger.get(`/api/tasks/${goal.id}`))
  await refuses(404, "Task not found", stranger.put(`/api/tasks/${goal.id}`, { title: "Mine" }))
  await refuses(404, "Task not found", stranger.delete(`/api/tasks/${goal.id}`))
  await refuses(404, "Parent task not found", stranger.post("/api/tasks", { title: "Child", parentId: goal.id }))
  await refuses(404, "Group not found", stranger.post("/api/tasks", { title: "Grouped", groupId: group.id }))
})

test("groups can be listed and reject a malformed limit", async () => {
  const { data } = await expectStatus(200, api.get("/api/groups"))
  assert.deepEqual(data.map(({ name }: Json) => name), ["Work"])
  await expectStatus(400, api.get("/api/groups?limit=bad"))
})

test("a created task is returned in the public shape", async () => {
  const { id, createdAt, updatedAt, userId, ...fields } = goal
  assert.ok(id && createdAt && updatedAt && userId)
  assert.deepEqual(fields, {
    title: "Goal", description: "Test goal", importance: 90, progress: 0, total_weight: null, weighted_progress: null,
    startDate: daysFromToday(0), deadline: daysFromToday(30), groupId: group.id, parentId: null, archivedAt: null,
    group: { id: group.id, name: "Work", color: "#3b82f6" }, parent: null, labels: [],
    _count: { children: 0, habits: 0 },
  })
})

test("creating and updating a child rolls progress up to its parent", async () => {
  const parent = (await expectStatus(201, api.post("/api/tasks", { title: "Rollup" }))).data
  const child = (await expectStatus(201, api.post("/api/tasks", {
    title: "Child", description: "Child task", importance: 75, progress: 30, parentId: parent.id,
  }))).data
  assert.deepEqual(child.parent, { id: parent.id, title: "Rollup" })

  const updated = (await expectStatus(200, api.put(`/api/tasks/${child.id}`, {
    title: "Child updated", progress: 50, importance: 80,
  }))).data
  assert.deepEqual([updated.title, updated.progress, updated.importance], ["Child updated", 50, 80])
  assert.deepEqual([updated.children, updated.habits], [[], []])

  const nested = (await expectStatus(200, api.get(`/api/tasks/${parent.id}?include=children`))).data
  assert.deepEqual([nested.progress, nested.total_weight, nested.weighted_progress], [50, "80", "4000"])
  assert.deepEqual(nested.children.map(({ id }: Json) => id), [child.id])
  assert.equal("children" in (await expectStatus(200, api.get(`/api/tasks/${parent.id}`))).data, false)

  await refuses(400,
    "Cannot set progress for tasks with child tasks or linked habits. Progress is automatically calculated.",
    api.put(`/api/tasks/${parent.id}`, { progress: 10 }))
  assert.deepEqual(await expectStatus(200, api.delete(`/api/tasks/${child.id}`)), { message: "Task deleted successfully" })
  const leaf = (await expectStatus(200, api.get(`/api/tasks/${parent.id}`))).data
  assert.deepEqual([leaf.total_weight, leaf._count.children], [null, 0])
})

test("invalid task input is refused with a specific message", async () => {
  const { details, error } = await expectStatus(400, api.post("/api/tasks", { title: " " }))
  assert.equal(error, "Validation error")
  assert.deepEqual(details, [{ field: "title", message: "Title is required" }])
  await refuses(400, "Cannot create task with deadline in the past", api.post("/api/tasks", { title: "Late", deadline: daysFromToday(-2) }))
  await refuses(400, "Task start date must be on or before its deadline",
    api.post("/api/tasks", { title: "Backwards", startDate: daysFromToday(5), deadline: daysFromToday(2) }))
  await refuses(400, "A task with this title already exists at this level", api.post("/api/tasks", { title: "gOaL" }))
  await refuses(400, "Cannot set task deadline to a past date", api.put(`/api/tasks/${goal.id}`, { deadline: daysFromToday(-2) }))
  await refuses(400, "Task cannot be its own parent", api.put(`/api/tasks/${goal.id}`, { parentId: goal.id }))
  await refuses(404, "Parent task not found", api.put(`/api/tasks/${goal.id}`, { parentId: "missing" }))
  await refuses(404, "Group not found", api.put(`/api/tasks/${goal.id}`, { groupId: "missing" }))
})

test("a missing task wins over a malformed body, which is otherwise a server error", async () => {
  await refuses(404, "Task not found", api.put("/api/tasks/missing", "{not json"))
  await refuses(500, "Internal server error", api.put(`/api/tasks/${goal.id}`, "{not json"))
  await refuses(500, "Internal server error", api.post("/api/tasks", "{not json"))
})

test("a child schedule stays inside every ancestor's schedule", async () => {
  const dated = (title: string, start: number | null, end: number | null, parentId = goal.id) =>
    api.post("/api/tasks", {
      title, parentId,
      ...(start !== null && { startDate: daysFromToday(start) }),
      ...(end !== null && { deadline: daysFromToday(end) }),
    })
  await refuses(400, "Child task start date must be on or after parent task start date", dated("Early", -1, null))
  await refuses(400, "Child task deadline must be on or before parent task deadline", dated("Overdue", null, 31))
  await refuses(400, "Child task start date must be on or before its ancestor deadline", dated("After", 31, null))

  const middle = (await expectStatus(201, dated("Middle", null, null))).data
  const leaf = (await expectStatus(201, dated("Leaf", 2, 25, middle.id))).data
  await refuses(400, "Child task deadline must be on or before parent task deadline", dated("Deep", null, 31, middle.id))

  const tightened = (await expectStatus(200, api.put(`/api/tasks/${goal.id}`, {
    startDate: daysFromToday(4), deadline: daysFromToday(20),
  }))).data
  const clamped = tightened.children.find(({ id }: Json) => id === middle.id).children[0]
  assert.deepEqual([clamped.id, clamped.startDate, clamped.deadline], [leaf.id, daysFromToday(4), daysFromToday(20)])
  await refuses(400, "Child task deadline must be on or after its ancestor start date", dated("Before", null, 1))
  await refuses(400, "Cannot set a descendant task as parent (circular reference)",
    api.put(`/api/tasks/${middle.id}`, { parentId: leaf.id }))
  await expectStatus(200, api.delete(`/api/tasks/${middle.id}`))
})

test("task lists filter, nest, count by status and paginate", async () => {
  const lister = await createTestAccount("api-task-list")
  const make = async (body: object) => (await expectStatus(201, lister.post("/api/tasks", body))).data
  const root = await make({ title: "Root", importance: 50 })
  const child = await make({ title: "Child", parentId: root.id })
  await make({ title: "Done", progress: 100 })
  await make({ title: "Later", startDate: daysFromToday(5) })
  const titles = ({ data }: Json) => data.map(({ title }: Json) => title)

  assert.equal((await expectStatus(200, lister.get("/api/tasks"))).data.length, 4)
  assert.deepEqual(titles(await expectStatus(200, lister.get("/api/tasks?parentId=null"))).sort(), ["Done", "Later", "Root"])
  assert.deepEqual(titles(await expectStatus(200, lister.get(`/api/tasks?parentId=${root.id}`))), ["Child"])

  const active = await expectStatus(200, lister.get("/api/tasks?parentId=null&include=children&status=active"))
  assert.deepEqual(titles(active), ["Root"])
  assert.deepEqual(active.statusCounts, { active: 1, future: 1, completed: 1, archived: 0 })
  assert.equal(active.data[0].children[0].id, child.id)

  const page = await expectStatus(200, lister.get("/api/tasks?parentId=null&paginate=true&limit=2"))
  assert.deepEqual([page.data.length, page.pageInfo], [2, { nextCursor: "2", hasMore: true }])
  const last = await expectStatus(200, lister.get("/api/tasks?parentId=null&paginate=true&limit=2&cursor=2"))
  assert.deepEqual([last.data.length, last.pageInfo], [1, { nextCursor: null, hasMore: false }])
  const highlighted = await expectStatus(200,
    lister.get(`/api/tasks?parentId=null&include=children&paginate=true&limit=1&highlightId=${child.id}`))
  assert.deepEqual(titles(highlighted), ["Root"])
})

test("labels can be created, attached, listed by item and removed", async () => {
  const label = (await expectStatus(201, api.post("/api/labels", { name: "urgent", color: "#ef4444" }))).data
  assert.deepEqual((await expectStatus(200, api.get("/api/labels"))).data.map(({ name }: Json) => name), ["urgent"])

  const url = `/api/tasks/${goal.id}/labels`
  assert.deepEqual((await expectStatus(200, api.post(url, { labelId: label.id }))).data.labels, [
    { id: label.id, name: "urgent", color: "#ef4444" },
  ])
  await refuses(400, "Label already associated with this task", api.post(url, { labelId: label.id }))
  await refuses(404, "Label not found", api.post(url, { labelId: "missing" }))
  await expectStatus(200, api.get(`/api/labels/${label.id}/items`))
  assert.deepEqual((await expectStatus(200, api.delete(`${url}?labelId=${label.id}`))).data.labels, [])
  await refuses(404, "Label not associated with this task", api.delete(url, { labelId: label.id }))
  assert.equal((await expectStatus(400, api.delete(url))).error, "Validation error")
})
