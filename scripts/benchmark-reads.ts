/**
 * Run on a migrated local database with node --import tsx scripts/benchmark-reads.ts.
 * To measure the previous revision, copy this file and benchmark-account.ts to
 * that checkout and run with BASELINE=1. The session lookup is stubbed.
 */
import { ApiClient, createTestUser, db, deleteTestUser, expectStatus, queries, resetQueries } from "../tests/support/api-client"
import { seed, TREES } from "./benchmark-account"

async function main() {
  const host = new URL(process.env.DATABASE_URL ?? "http://missing").hostname
  if (!["localhost", "127.0.0.1"].includes(host)) throw new Error("Refusing to benchmark a non-local database")

  const user = await createTestUser("benchmark-reads")
  try {
    const { taskId } = await seed(user.id)
    const api = new ApiClient(user.id)
    for (let tree = 0; tree < TREES; tree++) {
      await expectStatus(200, api.put(`/api/tasks/${taskId(tree, 0)}`, { description: "Seeded" }))
    }
    await db.$executeRawUnsafe("ANALYZE")

    const scenarios: Record<string, string[]> = {
      groups: ["groups"],
      labels: ["labels"],
      dashboard: ["tasks?include=children", "habits?includeLogs=true", "groups", "labels"],
      analytics: ["tasks?include=children", "habits", "groups", "labels"],
    }
    if (!process.env.BASELINE) scenarios.overview = ["overview"]

    const results = []
    for (const [name, paths] of Object.entries(scenarios)) {
      const times: number[] = []
      let bytes = 0
      for (let i = 0; i < 23; i++) {
        resetQueries()
        const start = performance.now()
        const bodies = await Promise.all(paths.map((path) => expectStatus(200, api.get(`/api/${path}`))))
        if (i >= 3) times.push(performance.now() - start)
        bytes = bodies.reduce((sum, body) => sum + Buffer.byteLength(JSON.stringify(body)), 0)
      }
      times.sort((a, b) => a - b)
      results.push({ name, requests: paths.length, sql: queries.statements, bytes,
        "p50 ms": times[9].toFixed(1), "p95 ms": times[18].toFixed(1) })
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
