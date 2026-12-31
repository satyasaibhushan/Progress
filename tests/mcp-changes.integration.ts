import assert from "node:assert/strict"
import { after, test } from "node:test"
import { addHabit, addTask, setTaskArchived } from "@/lib/mcp/progress-changes"
import { getProgressItem } from "@/lib/mcp/progress-data"
import { createTestAccount, daysFromToday, db, removeTestAccounts } from "./support/api-client"

after(removeTestAccounts)

const newId = () => crypto.randomUUID().replaceAll("-", "")

test("a goal, its subtask and its habit are added once under the ids given", async () => {
  const userId = (await createTestAccount("mcp-add")).userId!
  const [goal, step, habit] = [newId(), newId(), newId()]
  const dates = { startDate: daysFromToday(0), deadline: daysFromToday(30) }
  for (let n = 0; n < 2; n++) {
    assert.deepEqual(await addTask(userId, { id: goal, title: "Read more", ...dates }), { id: goal })
    assert.deepEqual(await addTask(userId, { id: step, title: "First book", parentId: goal }), { id: step })
    assert.deepEqual(await addHabit(userId, { id: habit, title: "Ten pages", type: "WEEKLY", countPerPeriod: 3, targetCount: 12, parentTaskId: goal }), { id: habit })
  }
  assert.equal(await db.task.count({ where: { userId } }), 2)
  const saved = await db.habit.findMany({ where: { userId } })
  assert.deepEqual(saved.map(({ id, parentTaskId, countPerPeriod, targetCount }) => [id, parentTaskId, countPerPeriod, targetCount]), [[habit, goal, 3, 12]])
  assert.equal((await db.task.findUniqueOrThrow({ where: { id: step } })).parentId, goal)
})

test("an id, a goal or a title that is not free is refused and adds nothing", async () => {
  const [mine, theirs] = [(await createTestAccount("mcp-mine")).userId!, (await createTestAccount("mcp-theirs")).userId!]
  const goal = newId()
  await addTask(theirs, { id: goal, title: "Theirs" })
  await assert.rejects(addTask(mine, { id: goal, title: "Mine" }), /id is taken/)
  await assert.rejects(addTask(mine, { id: newId(), title: "Step", parentId: goal }), /Parent task not found/)
  await assert.rejects(setTaskArchived(mine, { id: goal, archived: true }), /Task not found/)
  await assert.rejects(getProgressItem(mine, "task", goal, true), /Task not found/)
  await assert.rejects(addTask(theirs, { id: newId(), title: "theirs" }), /already exists/)
  assert.equal(await db.task.count({ where: { userId: mine } }), 0)
  assert.equal(await db.task.count({ where: { userId: theirs } }), 1)
})

test("archiving and restoring say whether anything changed and can be looked up", async () => {
  const userId = (await createTestAccount("mcp-archive")).userId!
  const [goal, step] = [newId(), newId()]
  await addTask(userId, { id: goal, title: "Read more" })
  await addTask(userId, { id: step, title: "First book", parentId: goal })
  const set = async (archived: boolean) => (await setTaskArchived(userId, { id: goal, archived })).changed
  assert.deepEqual([await set(true), await set(true)], [true, false])
  await assert.rejects(getProgressItem(userId, "task", goal), /Task not found/)
  assert.deepEqual((await getProgressItem(userId, "task", goal, true)).item, { id: goal, title: "Read more", parentId: null, archived: true })
  await assert.rejects(addTask(userId, { id: newId(), title: "Second book", parentId: goal }), /archived/)
  assert.deepEqual([await set(false), await set(false)], [true, false])
  assert.equal((await getProgressItem(userId, "task", goal)).item.title, "Read more")
  await assert.rejects(setTaskArchived(userId, { id: step, archived: true }), /top-level/)
  assert.equal(await db.task.count({ where: { userId } }), 2)
})
