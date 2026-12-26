import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { ApiClient, createTestAccount, daysFromToday, expectStatus, removeTestAccounts, type Json } from "./support/api-client"

let api: ApiClient
let group: Json
let goal: Json
const ids: Record<string, string> = {}

const suggestions = async (query: string): Promise<Json> => (await expectStatus(200, api.get(`/api/suggestions${query}`))).data

after(removeTestAccounts)

before(async () => {
  api = await createTestAccount("api-suggestions")
  assert.equal(await suggestions(""), null)
  assert.deepEqual(await suggestions("?limit=3"), [])

  const create = async (url: string, body: object): Promise<Json> => (await expectStatus(201, api.post(url, body))).data
  group = await create("/api/groups", { name: "Goals" })
  goal = await create("/api/tasks", {
    title: "Goal", importance: 90, startDate: daysFromToday(-20), deadline: daysFromToday(30), groupId: group.id,
  })
  const dates = { startDate: daysFromToday(-10), deadline: daysFromToday(15), parentId: goal.id }
  ids.behind = (await create("/api/tasks", { ...dates, title: "Behind", importance: 80, progress: 20 })).id
  ids.ahead = (await create("/api/tasks", { ...dates, title: "Ahead", importance: 70, progress: 85 })).id
  ids.completed = (await create("/api/tasks", { ...dates, title: "Completed", importance: 60, progress: 100 })).id
  ids.undated = (await create("/api/tasks", { title: "Undated", progress: 30, parentId: goal.id })).id

  const habit = { type: "DAILY", startDate: daysFromToday(-10), endDate: daysFromToday(20) }
  for (const [key, targetCount, importance, logs] of [["behindHabit", 20, 75, 3], ["aheadHabit", 10, 65, 8]] as const) {
    ids[key] = (await create("/api/habits", { ...habit, title: key, targetCount, importance })).id
    for (let day = 1; day <= logs; day += 1) {
      await expectStatus(201, api.post(`/api/habits/${ids[key]}/log`, { date: daysFromToday(-day), count: 1 }))
    }
  }
})

test("a malformed limit is refused", async () => {
  await expectStatus(400, api.get("/api/suggestions?limit=bad"))
  await expectStatus(400, api.get("/api/suggestions?limit=0"))
})

test("only unfinished, dated, behind-schedule leaves are suggested, best score first", async () => {
  const items = await suggestions("?limit=10&randomize=false")
  assert.deepEqual(items.map(({ id }: Json) => id), [ids.behind, ids.behindHabit])
  for (const item of items) {
    assert.ok(Math.abs(item.score - item.importance * item.progressGap) < 0.01)
    assert.ok(Math.abs(item.progressGap - (item.expectedProgress - item.progress)) < 0.01)
  }
  assert.ok(items[0].score >= items[1].score)
  assert.equal(items[1].progress, 15)
})

test("a single deterministic suggestion carries its context", async () => {
  const item = await suggestions("?randomize=false")
  assert.deepEqual([item.id, item.type, item.progress], [ids.behind, "task", 20])
  assert.deepEqual([item.parent.id, item.parent.title], [goal.id, "Goal"])
  assert.deepEqual(item.group, { id: group.id, name: "Goals", color: null })
  assert.deepEqual(item.labels, [])
  assert.equal((await suggestions("?limit=1&randomize=false")).id, item.id)
})

test("randomized scores stay within twenty percent of the deterministic one", async () => {
  const exact = new Map((await suggestions("?limit=10&randomize=false")).map((item: Json) => [item.id, item.score]))
  const scores = new Set<number>()
  for (let call = 0; call < 5; call += 1) {
    const item = await suggestions("")
    const ratio = item.score / (exact.get(item.id) as number)
    assert.ok(ratio > 0.79 && ratio < 1.21, `ratio ${ratio}`)
    scores.add(item.score)
  }
  assert.ok(scores.size > 1)
})
