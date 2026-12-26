import type { Prisma } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { isValidTimeZone } from "@/lib/user-timezone"

/**
 * Runs a mutation and its reconciliation as one transaction, one at a time per
 * account. Cached progress is computed from sibling rows, so two overlapping
 * mutations could each miss the other's uncommitted change and leave a wrong
 * ancestor behind. The lock must be its own first statement: under READ
 * COMMITTED, the PostgreSQL default, every later statement then sees what the
 * previous holder committed.
 *
 * NO KEY UPDATE does not block the foreign-key checks of unrelated inserts.
 */
export async function mutateAccount<T>(
  userId: string,
  mutate: (tx: Prisma.TransactionClient, timeZone: string) => Promise<T>
): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      const [user] = await tx.$queryRaw<Array<{ timezone: string }>>`
        SELECT "timezone" FROM "users" WHERE "id" = ${userId} FOR NO KEY UPDATE`
      const timeZone = user && isValidTimeZone(user.timezone) ? user.timezone : "UTC"
      return mutate(tx, timeZone)
    },
    {
      maxWait: 10_000,
      timeout: 15_000,
    }
  )
}
