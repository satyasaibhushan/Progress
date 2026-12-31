import type { HabitType } from "@prisma/client"
import { createHabit } from "@/lib/server/domain/habits"
import { changeTaskArchived, createTask } from "@/lib/server/domain/tasks"

/** What a connection with `progress:edit` may do, through the same rules as the app. Nothing here deletes. */

export async function addTask(
  userId: string,
  { id, ...input }: { id: string; title: string; description?: string; startDate?: string; deadline?: string; parentId?: string },
) {
  await createTask(userId, () => input, id)
  return { id }
}

export async function addHabit(
  userId: string,
  { id, ...input }: {
    id: string
    title: string
    description?: string
    type: HabitType
    targetCount: number
    countPerPeriod?: number
    maxCountPerDay?: number
    activeDays?: number[]
    startDate?: string
    endDate?: string
    parentTaskId?: string
  },
) {
  await createHabit(userId, () => input, id)
  return { id }
}

export async function setTaskArchived(userId: string, { id, archived }: { id: string; archived: boolean }) {
  const { changed } = await changeTaskArchived(userId, id, () => ({ archived }))
  return { id, archived, changed }
}
