import type { Prisma } from "@prisma/client"

/**
 * Archiving stamps `archivedAt` on every task of a tree. A habit has no stamp of
 * its own: it is archived while the task it is linked to is.
 */
export const LIVE_TASK = { archivedAt: null } satisfies Prisma.TaskWhereInput
export const LIVE_HABIT = {
  OR: [{ parentTaskId: null }, { parentTask: { archivedAt: null } }],
} satisfies Prisma.HabitWhereInput
