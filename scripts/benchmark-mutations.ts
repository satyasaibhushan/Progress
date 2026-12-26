/**
 * Query count and latency of the task/habit mutation endpoints on a seeded
 * account (500 tasks, 100 habits, 1,000 logs). Local databases only:
 *
 *   DATABASE_URL=postgresql://...@127.0.0.1/... npx tsx scripts/benchmark-mutations.ts
 */
import { ApiClient, createTestUser, db, deleteTestUser, queries, resetQueries } from "../tests/support/api-client"
import { seed, TREES } from "./benchmark-account"

const WARMUP = 10
const RUNS = Number(process.env.RUNS ?? 50)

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
