import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { ApiClient, createTestAccount, daysFromToday, expectStatus, removeTestAccounts, type Json } from "./support/api-client"
import { setHabitDay } from "@/lib/server/domain/habit-logs"

let api: ApiClient
let group: Json

after(removeTestAccounts)

before(async () => {
  api = await createTestAccount("api-habits")
  group = (await expectStatus(201, api.post("/api/groups", { name: "Health" }))).data
})

const createHabit = async (body: object): Promise<Json> => (await expectStatus(201, api.post("/api/habits", body))).data
const refuses = async (status: number, error: string, response: ReturnType<ApiClient["call"]>, extra = {}) =>
  assert.deepEqual(await expectStatus(status, response), { error, ...extra })

test("daily habits default to every day and count once per period", async () => {
  const { id, createdAt, updatedAt, userId, ...fields } = await createHabit({
    title: "Meditation", description: "10 minutes", type: "DAILY", targetCount: 30, importance: 70, groupId: group.id,
  })
  assert.ok(id && createdAt && updatedAt && userId)
  assert.deepEqual(fields, {
    title: "Meditation", description: "10 minutes", type: "DAILY", targetCount: 30, currentCount: 0,
    countPerPeriod: 1, maxCountPerDay: 1, importance: 70, activeDays: [0, 1, 2, 3, 4, 5, 6],
    startDate: null, endDate: null, groupId: group.id, parentTaskId: null,
    group: { id: group.id, name: "Health", color: null }, parentTask: null, labels: [], _count: { habitLogs: 0 },
  })
  const pushUps = await createHabit({ title: "Push-ups", type: "DAILY", targetCount: 50, maxCountPerDay: 5, countPerPeriod: 4, activeDays: [5, 1, 1] })
  assert.deepEqual([pushUps.maxCountPerDay, pushUps.countPerPeriod, pushUps.activeDays], [5, 1, [1, 5]])
})

test("weekly, monthly and yearly habits keep their period count and ignore active days", async () => {
  const cases = [
    { title: "Gym", type: "WEEKLY", targetCount: 12, countPerPeriod: 3, activeDays: [1, 3, 5] },
    { title: "Weekly without days", type: "WEEKLY", targetCount: 10, countPerPeriod: 2 },
    { title: "Review", type: "MONTHLY", targetCount: 6, countPerPeriod: 1 },
    { title: "Doctor", type: "MONTHLY", targetCount: 8, countPerPeriod: 2 },
    { title: "Checkup", type: "YEARLY", targetCount: 1, countPerPeriod: 1 },
  ]
  for (const input of cases) {
    const habit = await createHabit(input)
    assert.deepEqual(
      [habit.type, habit.targetCount, habit.countPerPeriod, habit.activeDays],
      [input.type, input.targetCount, input.countPerPeriod, []]
    )
  }
})

test("invalid habit input is refused", async () => {
  const fields = async (body: object) =>
    (await expectStatus(400, api.post("/api/habits", body))).details.map(({ field }: Json) => field)
  assert.deepEqual(await fields({ title: "No target", type: "DAILY", endDate: daysFromToday(30) }), ["targetCount"])
  assert.deepEqual(await fields({ title: "No target", type: "WEEKLY", countPerPeriod: 3 }), ["targetCount"])
  assert.deepEqual(await fields({ title: "No period", type: "WEEKLY", targetCount: 3 }), ["countPerPeriod"])

  const base = { type: "DAILY", targetCount: 5 }
  const habit = await createHabit({ ...base, title: "Taken" })
  await refuses(400, "A habit with this title already exists", api.post("/api/habits", { ...base, title: "TAKEN" }))
  await refuses(400, "Habit start date must be on or before its end date",
    api.post("/api/habits", { ...base, title: "Backwards", startDate: daysFromToday(3), endDate: daysFromToday(1) }))
  await refuses(404, "Parent task not found", api.post("/api/habits", { ...base, title: "Orphan", parentTaskId: "missing" }))
  await refuses(404, "Parent task not found", api.put(`/api/habits/${habit.id}`, { parentTaskId: "missing" }))
  await refuses(404, "Group not found", api.put(`/api/habits/${habit.id}`, { groupId: "missing" }))
  await refuses(404, "Habit not found", api.put("/api/habits/missing", "{not json"))
  await refuses(404, "Habit not found", api.get("/api/habits/missing"))
  await refuses(400, "Invalid type. Expected DAILY, WEEKLY, MONTHLY, or YEARLY.", api.get("/api/habits?type=HOURLY"))
})

test("a linked habit stays inside its task's schedule and drives its progress", async () => {
  const task = (await expectStatus(201, api.post("/api/tasks", {
    title: "Get fit", startDate: daysFromToday(-5), deadline: daysFromToday(10),
  }))).data
  const linked = { type: "DAILY", targetCount: 4, parentTaskId: task.id }
  await refuses(400, "Habit start date must be on or after parent task start date",
    api.post("/api/habits", { ...linked, title: "Early", startDate: daysFromToday(-6) }))
  await refuses(400, "Habit end date must be on or before parent task deadline",
    api.post("/api/habits", { ...linked, title: "Late", endDate: daysFromToday(11) }))
  await refuses(400, "Habit start date must be on or before its ancestor deadline",
    api.post("/api/habits", { ...linked, title: "After", startDate: daysFromToday(11) }))
  await refuses(400, "Habit end date must be on or after its ancestor start date",
    api.post("/api/habits", { ...linked, title: "Before", endDate: daysFromToday(-6) }))

  const habit = await createHabit({ ...linked, title: "Run" })
  assert.deepEqual(habit.parentTask, { id: task.id, title: "Get fit" })
  const { body } = await api.post(`/api/habits/${habit.id}/log`, {})
  assert.deepEqual([body.currentCount, body.progress], [1, 25])
  const progress = async () => (await expectStatus(200, api.get(`/api/tasks/${task.id}`))).data.progress
  assert.equal(await progress(), 25)
  await expectStatus(200, api.put(`/api/habits/${habit.id}`, { targetCount: 2 }))
  assert.equal(await progress(), 50)
  assert.deepEqual(await expectStatus(200, api.delete(`/api/habits/${habit.id}`)), { message: "Habit deleted successfully" })
  assert.equal((await expectStatus(200, api.get(`/api/tasks/${task.id}`))).data._count.habits, 0)
})

test("logging enforces the daily limit, dates and schedule", async () => {
  const habit = await createHabit({
    title: "Water", type: "DAILY", targetCount: 30, startDate: daysFromToday(-3), endDate: daysFromToday(3),
  })
  const url = `/api/habits/${habit.id}/log`
  const today = await expectStatus(201, api.post(url, { count: 1 }))
  assert.equal(today.data.date, `${daysFromToday(0)}T00:00:00.000Z`)
  assert.deepEqual(Object.keys(today.data).sort(), ["count", "createdAt", "date", "habitId", "id", "updatedAt"])
  const yesterday = await expectStatus(201, api.post(url, { date: daysFromToday(-1), count: 1 }))
  assert.deepEqual([yesterday.currentCount, yesterday.progress], [2, 6.67])

  await refuses(400, "Max count per day is 1", api.post(url, { count: 1 }))
  await refuses(400, "Max count per day is 1", api.patch(url, { logId: yesterday.data.id, count: 2 }))
  await refuses(400, "Cannot log habit for future dates", api.post(url, { date: daysFromToday(1) }))
  await refuses(400, `Cannot log habit before start date (${daysFromToday(-3)})`, api.post(url, { date: daysFromToday(-4) }))
  assert.equal((await expectStatus(400, api.post(url, { date: "2026-02-30T" }))).error, "Validation error")
  assert.equal((await expectStatus(400, api.post("/api/habits/missing/log", { count: 0 }))).error, "Validation error")
  await refuses(404, "Habit not found", api.post("/api/habits/missing/log", {}))

  const { data } = await expectStatus(200, api.get(`/api/habits/${habit.id}`))
  assert.deepEqual([data.targetCount, data.currentCount, data.progress, data.habitLogs.length], [30, 2, 6.67, 2])
})

test("logs can be listed by range, changed and deleted", async () => {
  const habit = await createHabit({ title: "Swim", type: "WEEKLY", targetCount: 10, countPerPeriod: 3, maxCountPerDay: 4 })
  const url = `/api/habits/${habit.id}/log`
  const older = await expectStatus(201, api.post(url, { count: 1, date: daysFromToday(-2) }))
  await expectStatus(201, api.post(url, { count: 1, date: daysFromToday(-1) }))
  const repeated = await expectStatus(200, api.post(url, { count: 2, date: daysFromToday(-1) }))
  assert.deepEqual([repeated.data.count, repeated.currentCount], [3, 4])

  const days = async (query = "") =>
    (await expectStatus(200, api.get(url + query))).data.map(({ date }: Json) => date.slice(0, 10))
  assert.deepEqual(await days(), [daysFromToday(-1), daysFromToday(-2)])
  assert.deepEqual(await days(`?startDate=${daysFromToday(-1)}`), [daysFromToday(-1)])
  assert.deepEqual(await days(`?endDate=${daysFromToday(-2)}`), [daysFromToday(-2)])
  await refuses(400, "Invalid startDate", api.get(`${url}?startDate=2026-02-30`))
  await refuses(400, "Invalid endDate", api.get(`${url}?endDate=nope`))

  const changed = await expectStatus(200, api.patch(url, { logId: older.data.id, count: 4 }))
  assert.deepEqual([changed.message, changed.data.id, changed.data.count, changed.currentCount],
    ["Log updated successfully", older.data.id, 4, 7])
  await refuses(400, "logId and count are required", api.patch(url, { logId: older.data.id }))
  await refuses(400, "count must be an integer", api.patch(url, { logId: older.data.id, count: 1.5 }))
  await refuses(404, "Log not found", api.patch(url, { logId: "missing", count: 1 }))
  const cleared = await expectStatus(200, api.patch(url, { logId: older.data.id, count: 0 }))
  assert.deepEqual([cleared.data, cleared.currentCount], [null, 3])

  await refuses(400, "logId is required", api.delete(url, {}))
  await refuses(404, "Log not found", api.delete(url, { logId: older.data.id }))
  const removed = await expectStatus(200, api.delete(url, { logId: repeated.data.id }))
  assert.deepEqual([removed.message, removed.currentCount, removed.progress], ["Log deleted successfully", 0, 0])
})

test("monthly and yearly habits can be logged", async () => {
  for (const type of ["MONTHLY", "YEARLY"]) {
    const habit = await createHabit({ title: `Log ${type}`, type, targetCount: 2, countPerPeriod: 1 })
    assert.equal((await expectStatus(201, api.post(`/api/habits/${habit.id}/log`, { count: 1 }))).progress, 50)
  }
})

test("updates change targets and limits and normalize by type", async () => {
  const daily = await createHabit({ title: "Stretch", type: "DAILY", targetCount: 30, maxCountPerDay: 5, activeDays: [1] })
  assert.equal((await expectStatus(200, api.put(`/api/habits/${daily.id}`, { targetCount: 60 }))).data.targetCount, 60)
  const limited = (await expectStatus(200, api.put(`/api/habits/${daily.id}`, { maxCountPerDay: 10 }))).data
  assert.deepEqual([limited.maxCountPerDay, limited.countPerPeriod, limited.activeDays], [10, 1, [1]])
  const weekly = (await expectStatus(200, api.put(`/api/habits/${daily.id}`, { type: "WEEKLY", countPerPeriod: 2 }))).data
  assert.deepEqual([weekly.type, weekly.countPerPeriod, weekly.activeDays], ["WEEKLY", 2, []])
  assert.deepEqual((await expectStatus(200, api.put(`/api/habits/${daily.id}`, { activeDays: [0, 2, 4, 6] }))).data.activeDays, [])
})

test("habit lists filter and paginate", async () => {
  const { data } = await expectStatus(200, api.get("/api/habits"))
  assert.ok(data.length > 5)
  assert.ok(data.every((habit: Json) => !("habitLogs" in habit) && typeof habit.progress === "number"))
  const weekly = await expectStatus(200, api.get("/api/habits?type=WEEKLY&includeLogs=true"))
  assert.ok(weekly.data.length > 0)
  assert.ok(weekly.data.every((habit: Json) => habit.type === "WEEKLY" && Array.isArray(habit.habitLogs)))
  const page = await expectStatus(200, api.get("/api/habits?paginate=true&limit=2"))
  assert.deepEqual([page.data.length, page.pageInfo], [2, { nextCursor: "2", hasMore: true }])
  const grouped = await expectStatus(200, api.get(`/api/habits?groupId=${group.id}&status=active`))
  assert.deepEqual(grouped.data.map(({ title }: Json) => title), ["Meditation"])
  assert.deepEqual(grouped.statusCounts, { active: 1, future: 0, completed: 0 })
})

test("setting a day over MCP is repeatable, moves the totals and respects the habit's rules", async () => {
  const { id, userId } = await createHabit({ title: "Reading", type: "DAILY", targetCount: 10, maxCountPerDay: 3, startDate: daysFromToday(-5) })
  const day = daysFromToday(-1)
  const set = (input: object) => setHabitDay(userId, { id, date: day, count: 2, ...input })
  const first = await set({})
  assert.deepEqual([first.date, first.previousCount, first.count, first.currentCount], [day, 0, 2, 2])
  const again = await set({})
  assert.deepEqual([again.previousCount, again.count, again.currentCount], [2, 2, 2])

  await assert.rejects(set({ count: 4 }), /Max count per day is 3/)
  await assert.rejects(set({ date: daysFromToday(2) }), /future/)
  await assert.rejects(set({ date: daysFromToday(-9) }), /before start date/)
  await assert.rejects(set({ count: 0, expectedCount: 1 }), /changed in the meantime/)
  await assert.rejects(setHabitDay("someone-else", { id, date: day, count: 1 }))

  const cleared = await set({ count: 0, expectedCount: 2 })
  assert.deepEqual([cleared.previousCount, cleared.count, cleared.currentCount], [2, 0, 0])
  assert.deepEqual((await expectStatus(200, api.get(`/api/habits/${id}/log`))).data, [])
})
