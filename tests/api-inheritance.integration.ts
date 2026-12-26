import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { ApiClient, createTestAccount, expectStatus, removeTestAccounts, type Json } from "./support/api-client"

let api: ApiClient
let label: Json
let ownLabel: Json
let group: Json
let otherGroup: Json
let parent: Json
let child: Json
let habit: Json

const create = async (url: string, body: object): Promise<Json> => (await expectStatus(201, api.post(url, body))).data
const read = async (url: string): Promise<Json> => (await expectStatus(200, api.get(url))).data
const labelIds = (item: Json) => item.labels.map(({ id }: Json) => id).sort()

after(removeTestAccounts)

before(async () => {
  api = await createTestAccount("api-inheritance")
  label = await create("/api/labels", { name: "Inherited", color: "#ff0000" })
  ownLabel = await create("/api/labels", { name: "Own", color: "#ffff00" })
  group = await create("/api/groups", { name: "Parent group", color: "#00ff00" })
  otherGroup = await create("/api/groups", { name: "Other group", color: "#0000ff" })
  parent = await create("/api/tasks", { title: "Parent", importance: 50, groupId: group.id })
  await expectStatus(200, api.post(`/api/tasks/${parent.id}/labels`, { labelId: label.id }))
  child = await create("/api/tasks", { title: "Child", importance: 30, parentId: parent.id })
  habit = await create("/api/habits", { title: "Linked", type: "DAILY", targetCount: 30, parentTaskId: parent.id })
})

test("new children and linked habits inherit the label and group", () => {
  for (const item of [child, habit]) {
    assert.deepEqual(labelIds(item), [label.id])
    assert.equal(item.groupId, group.id)
  }
})

test("an inherited label cannot be removed from the item", async () => {
  assert.deepEqual(await expectStatus(400, api.delete(`/api/tasks/${child.id}/labels`, { labelId: label.id })), {
    error: "Cannot remove label. This label is inherited from a parent task. Unlink this task from its parent to remove the label.",
  })
  assert.deepEqual(await expectStatus(400, api.delete(`/api/habits/${habit.id}/labels`, { labelId: label.id })), {
    error: "Cannot remove label. This label is inherited from a parent task. Unlink this habit from its parent task to remove the label.",
  })
})

test("an inherited group cannot be changed or contradicted", async () => {
  const refusal = (item: string, unlink: boolean) => ({
    error: `Cannot change group. This ${item} inherits its group from a parent task.` +
      (unlink ? " Unlink it from the parent task to change the group." : ""),
    inheritedGroupId: group.id,
  })
  assert.deepEqual(await expectStatus(400, api.put(`/api/tasks/${child.id}`, { groupId: otherGroup.id })), refusal("task", true))
  assert.deepEqual(await expectStatus(400, api.put(`/api/habits/${habit.id}`, { groupId: null })), refusal("habit", true))
  assert.deepEqual(await expectStatus(400, api.post("/api/tasks", { title: "New", parentId: parent.id, groupId: null })), refusal("task", false))
  assert.deepEqual(
    await expectStatus(400, api.post("/api/habits", { title: "New", type: "DAILY", targetCount: 1, parentTaskId: parent.id, groupId: otherGroup.id })),
    refusal("habit", false)
  )
  await expectStatus(200, api.put(`/api/tasks/${child.id}`, { groupId: group.id }))
})

test("labels added to a parent reach every descendant and linked habit", async () => {
  const grandchild = await create("/api/tasks", { title: "Grandchild", parentId: child.id })
  const deepHabit = await create("/api/habits", { title: "Deep", type: "DAILY", targetCount: 5, parentTaskId: grandchild.id })
  const propagated = await create("/api/labels", { name: "Propagated", color: "#ff00ff" })
  await expectStatus(200, api.post(`/api/tasks/${parent.id}/labels`, { labelId: propagated.id }))
  const urls = [`/api/tasks/${grandchild.id}`, `/api/habits/${habit.id}`, `/api/habits/${deepHabit.id}`]
  for (const url of urls) assert.deepEqual(labelIds(await read(url)), [label.id, propagated.id].sort())
  await expectStatus(200, api.delete(`/api/tasks/${parent.id}/labels`, { labelId: propagated.id }))
  for (const url of urls) assert.deepEqual(labelIds(await read(url)), [label.id])
})

test("unlinking drops inherited labels, keeps direct ones, and frees the group", async () => {
  await expectStatus(200, api.post(`/api/tasks/${child.id}/labels`, { labelId: ownLabel.id }))
  const unlinked = (await expectStatus(200, api.put(`/api/tasks/${child.id}`, { parentId: null }))).data
  assert.deepEqual(labelIds(unlinked), [ownLabel.id])
  assert.deepEqual([unlinked.groupId, unlinked.parent], [null, null])
  const regrouped = (await expectStatus(200, api.put(`/api/tasks/${child.id}`, { groupId: otherGroup.id }))).data
  assert.equal(regrouped.groupId, otherGroup.id)

  const moved = (await expectStatus(200, api.put(`/api/tasks/${child.id}`, { parentId: parent.id }))).data
  assert.deepEqual([moved.groupId, labelIds(moved)], [group.id, [label.id, ownLabel.id].sort()])
  const restored = (await expectStatus(200, api.put(`/api/tasks/${child.id}`, { parentId: null }))).data
  assert.equal(restored.groupId, otherGroup.id)
})

test("sending a formerly inherited label while unlinking does not make it direct", async () => {
  const item = await create("/api/tasks", { title: "Mover", parentId: parent.id })
  const unlinked = (await expectStatus(200, api.put(`/api/tasks/${item.id}`, {
    parentId: null, labelIds: [label.id, ownLabel.id],
  }))).data
  assert.deepEqual(labelIds(unlinked), [ownLabel.id])
})

test("labelIds replaces direct labels and ignores inherited or unknown ones", async () => {
  const item = await create("/api/habits", {
    title: "Labelled", type: "DAILY", targetCount: 5, parentTaskId: parent.id, labelIds: [label.id, ownLabel.id, ownLabel.id, "missing"],
  })
  assert.deepEqual(labelIds(item), [label.id, ownLabel.id].sort())
  assert.deepEqual(labelIds((await expectStatus(200, api.put(`/api/habits/${item.id}`, { labelIds: [] }))).data), [label.id])
})
