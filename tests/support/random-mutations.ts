import { daysFromToday, db, type ApiClient, type ApiResponse } from "./api-client"

/** Deterministic PRNG (mulberry32), so a failing seed can be replayed. */
export function createRandom(seed: number) {
  let state = seed
  const next = () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1))
  return {
    int,
    chance: (probability: number) => next() < probability,
    pick: <T>(items: T[]): T | undefined => items[int(0, items.length - 1)],
    some: <T>(items: T[], probability: number) => items.filter(() => next() < probability),
  }
}

export type Mutation = { description: string; response: ApiResponse }

/**
 * Sends one random request, valid or not, to the task, habit, log, label and
 * group endpoints. Choices depend only on the seed and on item names, never on
 * generated ids, so the same seed replays the same sequence.
 */
export function createMutator(api: ApiClient, seed: number) {
  const random = createRandom(seed)
  const userId = api.userId!
  let sequence = 0
  const name = (prefix: string) => `${prefix}${String((sequence += 1)).padStart(4, "0")}`

  const schedule = (startKey: string, endKey: string) => ({
    ...(random.chance(0.3) && { [startKey]: random.chance(0.2) ? null : daysFromToday(random.int(-20, 25)) }),
    ...(random.chance(0.3) && { [endKey]: random.chance(0.2) ? null : daysFromToday(random.int(-1, 60)) }),
  })

  return async function mutate(): Promise<Mutation> {
    const byTitle = { where: { userId }, orderBy: { title: "asc" } } as const
    const byName = { where: { userId }, orderBy: { name: "asc" }, select: { id: true } } as const
    const [tasks, habits, groups, labels] = await Promise.all([
      db.task.findMany({ ...byTitle, select: { id: true, title: true } }),
      db.habit.findMany({
        ...byTitle,
        select: { id: true, title: true, habitLogs: { select: { id: true }, orderBy: { date: "asc" } } },
      }),
      db.group.findMany(byName),
      db.label.findMany(byName),
    ])
    const task = random.pick(tasks)
    const habit = random.pick(habits)
    const otherTaskId = () => random.pick(tasks)?.id ?? null
    const organization = () => ({
      ...(random.chance(0.25) && { groupId: random.chance(0.3) ? null : random.pick(groups)?.id ?? null }),
      ...(random.chance(0.35) && { labelIds: random.some(labels, 0.3).map(({ id }) => id) }),
    })
    const send = async (description: string, response: Promise<ApiResponse>): Promise<Mutation> =>
      ({ description, response: await response })

    const roll = random.int(1, 100)
    if (groups.length < 3) return send("create group", api.post("/api/groups", { name: name("G") }))
    if (labels.length < 4) return send("create label", api.post("/api/labels", { name: name("L"), color: "#abcdef" }))
    if (!task || (roll <= 18 && tasks.length < 60)) {
      return send("create task", api.post("/api/tasks", {
        title: name("T"),
        importance: random.int(1, 100),
        progress: random.int(0, 10_000) / 100,
        ...(random.chance(0.75) && { parentId: otherTaskId() }),
        ...schedule("startDate", "deadline"),
        ...organization(),
      }))
    }
    if (!habit || (roll <= 26 && habits.length < 25)) {
      return send("create habit", api.post("/api/habits", {
        title: name("H"),
        type: random.pick(["DAILY", "WEEKLY", "MONTHLY"]),
        targetCount: random.int(1, 30),
        countPerPeriod: random.int(1, 3),
        maxCountPerDay: random.int(1, 5),
        importance: random.int(1, 100),
        ...(random.chance(0.7) && { parentTaskId: otherTaskId() }),
        ...schedule("startDate", "endDate"),
        ...organization(),
      }))
    }
    if (roll <= 42) {
      return send(`update task ${task.title}`, api.put(`/api/tasks/${task.id}`, {
        ...(random.chance(0.5) && { progress: random.int(0, 10_000) / 100 }),
        ...(random.chance(0.4) && { importance: random.int(1, 100) }),
        ...schedule("startDate", "deadline"),
        ...organization(),
      }))
    }
    if (roll <= 54) {
      return send(`move task ${task.title}`, api.put(`/api/tasks/${task.id}`, {
        parentId: random.chance(0.25) ? null : otherTaskId(),
        ...(random.chance(0.3) && schedule("startDate", "deadline")),
        ...(random.chance(0.4) && organization()),
      }))
    }
    if (roll <= 64) {
      return send(`update habit ${habit.title}`, api.put(`/api/habits/${habit.id}`, {
        ...(random.chance(0.4) && { targetCount: random.int(1, 30) }),
        ...(random.chance(0.4) && { importance: random.int(1, 100) }),
        ...(random.chance(0.2) && { type: random.pick(["DAILY", "WEEKLY", "YEARLY"]) }),
        ...(random.chance(0.4) && { parentTaskId: random.chance(0.25) ? null : otherTaskId() }),
        ...schedule("startDate", "endDate"),
        ...organization(),
      }))
    }
    if (roll <= 76) {
      return send(`log habit ${habit.title}`, api.post(`/api/habits/${habit.id}/log`, {
        date: daysFromToday(-random.int(-1, 6)),
        count: random.int(1, 3),
      }))
    }
    if (roll <= 82) {
      const logId = random.pick(habit.habitLogs)?.id ?? "missing"
      return random.chance(0.5)
        ? send(`change log of ${habit.title}`, api.patch(`/api/habits/${habit.id}/log`, { logId, count: random.int(-1, 5) }))
        : send(`delete log of ${habit.title}`, api.delete(`/api/habits/${habit.id}/log`, { logId }))
    }
    if (roll <= 92) {
      const url = random.chance(0.6) ? `/api/tasks/${task.id}/labels` : `/api/habits/${habit.id}/labels`
      const labelId = random.pick(labels)!.id
      return random.chance(0.5)
        ? send("add label", api.post(url, { labelId }))
        : send("remove label", api.delete(url, { labelId }))
    }
    if (roll <= 95) return send(`delete task ${task.title}`, api.delete(`/api/tasks/${task.id}`))
    if (roll <= 97) return send(`delete habit ${habit.title}`, api.delete(`/api/habits/${habit.id}`))
    if (roll <= 98) return send("delete label", api.delete(`/api/labels/${random.pick(labels)!.id}`))
    return send("delete group", api.delete(`/api/groups/${random.pick(groups)!.id}`))
  }
}

/** Every stored row the reconciler can touch, in a stable order. */
export async function snapshotAccount(userId: string) {
  const [tasks, habits, taskLabels, habitLabels] = await Promise.all([
    db.task.findMany({ where: { userId }, orderBy: { id: "asc" } }),
    db.habit.findMany({ where: { userId }, orderBy: { id: "asc" } }),
    db.taskLabel.findMany({ where: { task: { userId } }, orderBy: [{ taskId: "asc" }, { labelId: "asc" }] }),
    db.habitLabel.findMany({ where: { habit: { userId } }, orderBy: [{ habitId: "asc" }, { labelId: "asc" }] }),
  ])
  return { tasks, habits, taskLabels, habitLabels }
}
