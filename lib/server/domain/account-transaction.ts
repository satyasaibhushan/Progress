import { Prisma } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { isValidTimeZone } from "@/lib/user-timezone"

const MAX_ATTEMPTS = 3

/**
 * Runs a mutation and its reconciliation as one transaction, one at a time per
 * account. Cached progress is computed from sibling rows, so two overlapping
 * mutations could each miss the other's uncommitted change and leave a wrong
 * ancestor behind. The lock must be its own first statement: under READ
 * COMMITTED, the PostgreSQL default, every later statement then sees what the
 * previous holder committed.
 *
 * NO KEY UPDATE does not block the foreign-key checks of unrelated inserts.
 *
 * `lockHabitId` also holds that habit's row. Every log write updates it through
 * the habit_logs trigger, so the habit's logs and count cannot change until
 * this transaction ends, even by a writer that skips the account lock, such as
 * an older release during a deployment. Such a writer takes its locks in the
 * other order, so a deadlock is possible and `mutate` may run more than once.
 */
export async function mutateAccount<T>(
  userId: string,
  mutate: (tx: Prisma.TransactionClient, timeZone: string) => Promise<T>,
  { lockHabitId }: { lockHabitId?: string } = {}
): Promise<T> {
  // The habit's filter reads the locked account, so the account always comes first.
  const lock = lockHabitId === undefined
    ? Prisma.sql`SELECT "timezone" FROM "users" WHERE "id" = ${userId} FOR NO KEY UPDATE`
    : Prisma.sql`
      WITH account AS MATERIALIZED (
        SELECT "id", "timezone" FROM "users" WHERE "id" = ${userId} FOR NO KEY UPDATE
      ),
      locked_habit AS MATERIALIZED (
        SELECT "id" FROM "habits"
        WHERE "id" = ${lockHabitId} AND "userId" = (SELECT "id" FROM account) FOR UPDATE
      )
      SELECT "timezone", (SELECT COUNT(*) FROM locked_habit)::int AS "lockedHabits" FROM account`

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await prisma.$transaction(
        async (tx) => {
          const [user] = await tx.$queryRaw<Array<{ timezone: string }>>(lock)
          const timeZone = user && isValidTimeZone(user.timezone) ? user.timezone : "UTC"
          return mutate(tx, timeZone)
        },
        {
          maxWait: 10_000,
          timeout: 15_000,
        }
      )
    } catch (error) {
      if (attempt === MAX_ATTEMPTS || !isTransactionConflict(error)) throw error
    }
  }
}

/** PostgreSQL rolled the transaction back because of a concurrent one. */
function isTransactionConflict(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code === "P2034" ||
      (error.code === "P2010" && ["40P01", "40001"].includes(String(error.meta?.code)))
  }
  // Prisma has no code of its own for a deadlock in a model query.
  return error instanceof Prisma.PrismaClientUnknownRequestError && error.message.includes('"40P01"')
}
