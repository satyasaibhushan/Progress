import { Prisma } from "@prisma/client"
import { db } from "./api-client"
import { reconcileUserProgress } from "./full-account-reconcile"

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

/**
 * The previous release's whole logging request: the write with its original
 * isolation level and retry policy, then the full-account progress pass in a
 * transaction of its own. Resolves to the increments that were stored: when only
 * the pass fails, the request reports an error but its log stays.
 */
export async function logFromPreviousRelease(userId: string, habitId: string, date: Date): Promise<0 | 1> {
  const conflicted = (error: unknown) => {
    if (!/P2034|40P01|write conflict|deadlock/.test(`${(error as { code?: string }).code} ${error}`)) throw error
    return 0 as const
  }
  const write = async (attempt = 0): Promise<0 | 1> => {
    try {
      await db.$transaction((tx) => writeLogUnlocked(tx, habitId, date), {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: 20_000,
        maxWait: 20_000,
      })
      return 1
    } catch (error) {
      return (error as { code?: string }).code === "P2034" && attempt < 2 ? write(attempt + 1) : conflicted(error)
    }
  }
  const stored = await write()
  if (stored) await reconcileUserProgress(userId).catch(conflicted)
  return stored
}
