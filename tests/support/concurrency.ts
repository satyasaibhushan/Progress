import { Prisma } from "@prisma/client"
import { db } from "./api-client"

type Work = (tx: Prisma.TransactionClient) => Promise<unknown>

export type HeldTransaction = {
  /** Resolves once this many requests wait, directly or through one another, on a lock held here. */
  waitForBlocked: (count: number) => Promise<void>
  /** Commits, after running `last` in the held transaction. */
  commit: (last?: Work) => Promise<void>
}

/** Runs `work` and keeps its transaction, and so its locks, open until `commit`. */
export async function holdTransaction(
  work: Work,
  isolationLevel?: Prisma.TransactionIsolationLevel
): Promise<HeldTransaction> {
  const release = Promise.withResolvers<Work | undefined>()
  const ready = Promise.withResolvers<number>()
  const finished = db.$transaction(async (tx) => {
    const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`
    await work(tx)
    ready.resolve(pid)
    await (await release.promise)?.(tx)
  }, { timeout: 20_000, isolationLevel })
  finished.catch(ready.reject)
  const pid = await ready.promise

  return {
    async waitForBlocked(count) {
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline) {
        const [{ blocked }] = await db.$queryRaw<Array<{ blocked: number }>>`
          WITH RECURSIVE waiting(pid) AS (
            SELECT ${pid}::int
            UNION
            SELECT activity.pid FROM waiting
            JOIN pg_stat_activity AS activity ON waiting.pid = ANY(pg_blocking_pids(activity.pid))
          )
          SELECT (COUNT(*) - 1)::int AS blocked FROM waiting`
        if (blocked >= count) return
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      throw new Error(`Expected ${count} blocked transactions`)
    },
    async commit(last) {
      release.resolve(last)
      await finished
    },
  }
}

/** The log write as released before account locking: no account or habit lock. */
export async function writeLogUnlocked(
  tx: Prisma.TransactionClient,
  habitId: string,
  date: Date,
  increment = 1
): Promise<void> {
  await tx.habit.findFirst({ where: { id: habitId } })
  await tx.habitLog.aggregate({ where: { habitId }, _sum: { count: true } })
  await tx.habitLog.findUnique({ where: { habitId_date: { habitId, date } } })
  await tx.habitLog.upsert({
    where: { habitId_date: { habitId, date } },
    update: { count: { increment } },
    create: { habitId, date, count: increment },
  })
  await tx.habitLog.findMany({ where: { habitId }, select: { date: true, count: true } })
}

/** The same write with its original isolation level and retry policy. */
export async function logFromPreviousRelease(habitId: string, date: Date): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await db.$transaction((tx) => writeLogUnlocked(tx, habitId, date), {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: 20_000,
        maxWait: 20_000,
      })
    } catch (error) {
      if ((error as { code?: string }).code !== "P2034" || attempt === 2) throw error
    }
  }
}
