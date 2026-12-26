/**
 * Query count and latency of the task/habit mutation endpoints on a seeded
 * account (500 tasks, 100 habits, 1,000 logs). Local databases only:
 *
 *   DATABASE_URL=postgresql://...@127.0.0.1/... npx tsx scripts/benchmark-mutations.ts
 */
import { ApiClient, createTestUser, db, deleteTestUser, queries, resetQueries } from "../tests/support/api-client"

const TREES = 20
const TASKS_PER_TREE = 25
const HABITS = 100
const LOGS_PER_HABIT = 10
const WARMUP = 10
const RUNS = Number(process.env.RUNS ?? 50)
const day = (offset: number) => new Date(Date.UTC(2026, 0, 1 + offset))

async function seed(userId: string) {
  const key = userId.slice(-8)
  const groupIds = Array.from({ length: 5 }, (_, i) => `g${i}-${key}`)
  const labelIds = Array.from({ length: 10 }, (_, i) => `l${i}-${key}`)
  await db.group.createMany({ data: groupIds.map((id, i) => ({ id, name: `Group ${i}`, userId })) })
  await db.label.createMany({ data: labelIds.map((id, i) => ({ id, name: `Label ${i}`, userId })) })

  // 1 root > 3 areas > 9 projects > 12 leaves
  const taskId = (tree: number, node: number) => `t${tree}-${node}-${key}`
  const parentNode = (node: number) => (node === 0 ? null : node <= 3 ? 0 : node <= 12 ? 1 + ((node - 4) % 3) : 4 + ((node - 13) % 9))
  const nodes = Array.from({ length: TASKS_PER_TREE }, (_, node) => node)
  for (const level of [nodes.slice(0, 1), nodes.slice(1, 4), nodes.slice(4, 13), nodes.slice(13)]) {
    await db.task.createMany({
      data: Array.from({ length: TREES }, (_, tree) => level.map((node) => {
        const parent = parentNode(node)
        const direct = node === 0 ? groupIds[tree % 5] : null
        return {
          id: taskId(tree, node), title: `Task ${tree}.${node}`, userId,
          parentId: parent === null ? null : taskId(tree, parent),
          importance: 10 + ((tree * 7 + node * 13) % 90), progress: (tree * 3 + node * 11) % 101,
          groupId: direct, directGroupId: direct,
          ...(node === 0 ? { startDate: day(0), deadline: day(3650) } : {}),
        }
      })).flat(),
    })
  }
  await db.taskLabel.createMany({
    data: Array.from({ length: TREES }, (_, tree) => [
      { taskId: taskId(tree, 0), labelId: labelIds[tree % 10] },
      { taskId: taskId(tree, 1), labelId: labelIds[(tree + 1) % 10] },
    ]).flat(),
  })
  const habitId = (i: number) => `h${i}-${key}`
  await db.habit.createMany({
    data: Array.from({ length: HABITS }, (_, i) => ({
      id: habitId(i), title: `Habit ${i}`, userId, targetCount: 1_000, maxCountPerDay: 100_000,
      importance: 10 + (i % 90), parentTaskId: i < 80 ? taskId(i % TREES, 4 + Math.floor(i / TREES)) : null,
    })),
  })
  await db.habitLog.createMany({
    data: Array.from({ length: HABITS }, (_, i) =>
      Array.from({ length: LOGS_PER_HABIT }, (_, log) => ({ habitId: habitId(i), date: day(log), count: 1 + ((i + log) % 5) }))
    ).flat(),
  })
  return { taskId, habitId, labelIds }
}

async function main() {
  const host = new URL(process.env.DATABASE_URL ?? "http://missing").hostname
  if (!["localhost", "127.0.0.1"].includes(host)) throw new Error("Refusing to benchmark a non-local database")

  const user = await createTestUser("benchmark")
  try {
    const { taskId, habitId, labelIds } = await seed(user.id)
    await db.$executeRawUnsafe("ANALYZE")

    const api = new ApiClient(user.id)
    // Settle every tree's caches so the runs measure steady-state mutations.
    for (let tree = 0; tree < TREES; tree += 1) {
      await api.put(`/api/tasks/${taskId(tree, 0)}`, { description: "Seeded" })
    }
    const scenarios: Array<[string, (i: number) => ReturnType<ApiClient["call"]>]> = [
      ["update one task", (i) => api.put(`/api/tasks/${taskId(3, 20)}`, { progress: i % 2 ? 80 : 20 })],
      ["log one habit", () => api.post(`/api/habits/${habitId(5)}/log`, { count: 1 })],
      ["move task between parents/groups", (i) => api.put(`/api/tasks/${taskId(1, 5)}`, { parentId: taskId(i % 2 ? 1 : 2, 2) })],
      ["update a task's labels", (i) => api.put(`/api/tasks/${taskId(4, 1)}`, { labelIds: [labelIds[i % 2 ? 7 : 8]] })],
    ]

    const results = []
    for (const [name, run] of scenarios) {
      const times: number[] = []
      const statements: number[] = []
      const control: number[] = []
      for (let i = 0; i < WARMUP + RUNS; i += 1) {
        resetQueries(process.env.SHOW_SQL === name && i === WARMUP)
        const started = performance.now()
        const response = await run(i)
        const elapsed = performance.now() - started
        if (response.status >= 300) throw new Error(`${name}: ${response.status} ${JSON.stringify(response.body)}`)
        if (queries.log) console.log(queries.log.join("\n"))
        if (i < WARMUP) continue
        times.push(elapsed)
        statements.push(queries.statements)
        control.push(queries.transactionControl)
      }
      const at = (values: number[], q: number) => [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) * q)]
      results.push({
        mutation: name,
        "SQL p50": at(statements, 0.5),
        "SQL max": at(statements, 1),
        "BEGIN/COMMIT": at(control, 0.5),
        "p50 ms": Number(at(times, 0.5).toFixed(1)),
        "p95 ms": Number(at(times, 0.95).toFixed(1)),
      })
    }
    console.table(results)
  } finally {
    await deleteTestUser(user.id)
    await db.$disconnect()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
