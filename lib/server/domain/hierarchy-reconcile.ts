import { Prisma, type HabitLog } from "@prisma/client"
import { deriveEffectiveGroups } from "@/lib/group-inheritance-model"
import {
  clampScheduleToBounds,
  clampScheduleToChangedAncestor,
  deriveRepairedSchedules,
  UNBOUNDED,
  type EffectiveDateBounds,
} from "@/lib/hierarchy-bounds"
import { deriveInheritedLabelSources } from "@/lib/label-inheritance-model"
import { deriveProgressModel, type ProgressModel } from "@/lib/progress-model"
import {
  loadScope,
  subtreeIds,
  toDateColumn,
  type HierarchyScope,
  type LabelLink,
} from "@/lib/server/domain/hierarchy-scope"
import { mutateAccount } from "@/lib/server/domain/account-transaction"

export type Aspect = "groups" | "labels" | "progress" | "schedules"

const MUTATION_ASPECTS: Aspect[] = ["groups", "labels", "progress"]

/** Sets one habit's count for one day; zero removes the log. */
export type DayCount = { habitId: string; date: Date; count: number }

export function deriveScopeProgress(scope: HierarchyScope): ProgressModel {
  return deriveProgressModel(
    [...scope.tasks.values()].map(({ row }) => row),
    [...scope.habits.values()].map(({ row, logTotal }) => ({ ...row, habitLogs: [{ count: logTotal }] }))
  )
}

/** Pulls everything below `taskId` inside the bounds that task now imposes. */
export function clampDescendants(
  scope: HierarchyScope,
  taskId: string,
  bounds: EffectiveDateBounds
): void {
  const ids = subtreeIds(scope, taskId)
  for (const { row } of scope.tasks.values()) {
    if (row.id === taskId || !ids.has(row.id)) continue
    const { startDate, endDate } = clampScheduleToChangedAncestor(row.startDate, row.deadline, bounds)
    Object.assign(row, { startDate, deadline: endDate })
  }
  for (const { row } of scope.habits.values()) {
    if (!row.parentTaskId || !ids.has(row.parentTaskId)) continue
    Object.assign(row, clampScheduleToChangedAncestor(row.startDate, row.endDate, bounds))
  }
}

function deriveGroups(scope: HierarchyScope): void {
  const { taskGroups, habitGroups } = deriveEffectiveGroups(
    [...scope.tasks.values()].map(({ row }) => row),
    [...scope.habits.values()].map(({ row }) => row)
  )
  for (const { row } of scope.tasks.values()) row.groupId = taskGroups.get(row.id) || null
  for (const { row } of scope.habits.values()) row.groupId = habitGroups.get(row.id) || null
}

function deriveLabels(scope: HierarchyScope): void {
  const directLinks = (links: LabelLink[]) => links.filter((link) => link.inheritedFromTaskId === null)
  const directIds = (items: Map<string, { labels: LabelLink[] }>) =>
    new Map([...items].map(([id, { labels }]) => [
      id,
      new Set(directLinks(labels).map((link) => link.labelId)),
    ]))
  const { taskSources, habitSources } = deriveInheritedLabelSources(
    [...scope.tasks.values()].map(({ row }) => row),
    [...scope.habits.values()].map(({ row }) => row),
    directIds(scope.tasks),
    directIds(scope.habits)
  )
  const apply = (items: Map<string, { labels: LabelLink[] }>, sources: Map<string, Map<string, string>>) => {
    for (const [id, item] of items) {
      const inherited = [...(sources.get(id) ?? [])].map(
        ([labelId, inheritedFromTaskId]) => ({ labelId, inheritedFromTaskId })
      )
      item.labels = [...directLinks(item.labels), ...inherited]
    }
  }
  apply(scope.tasks, taskSources)
  apply(scope.habits, habitSources)
}

function deriveProgress(scope: HierarchyScope): void {
  const model = deriveScopeProgress(scope)
  for (const { row, logTotal } of scope.habits.values()) row.currentCount = logTotal
  for (const { row } of scope.tasks.values()) {
    const derived = model.tasks.get(row.id)!
    if (!derived.isLeaf) row.progress = derived.progress
    row.total_weight = derived.isLeaf ? null : BigInt(derived.totalWeight)
    row.weighted_progress = derived.isLeaf ? null : BigInt(derived.weightedProgress)
  }
}

function deriveSchedules(scope: HierarchyScope): void {
  const schedules = deriveRepairedSchedules([...scope.tasks.values()].map(({ row }) => row))
  for (const { row } of scope.tasks.values()) {
    const { startDate, deadline } = schedules.get(row.id)!
    Object.assign(row, { startDate, deadline })
  }
  for (const { row } of scope.habits.values()) {
    const bounds = schedules.get(row.parentTaskId ?? "")?.bounds ?? UNBOUNDED
    Object.assign(row, clampScheduleToBounds(row.startDate, row.endDate, bounds))
  }
}

/** Derived columns and their SQL types. */
const TASK_CACHE_COLUMNS = {
  groupId: "text",
  startDate: "date",
  deadline: "date",
  progress: "float8",
  total_weight: "bigint",
  weighted_progress: "bigint",
} as const
const HABIT_CACHE_COLUMNS = { groupId: "text", startDate: "date", endDate: "date" } as const

/** Column values that differ from the database, as JSON holds them. */
function changedColumns<Row>(
  saved: Row,
  next: Row,
  columns: Partial<Record<keyof Row, string>>
): Record<string, unknown> {
  const toJson = (value: unknown) => {
    if (value instanceof Date) return toDateColumn(value)
    return typeof value === "bigint" ? value.toString() : value
  }
  const changes: Record<string, unknown> = {}
  for (const column of Object.keys(columns) as Array<keyof Row & string>) {
    const value = toJson(next[column])
    if (value !== toJson(saved[column])) changes[column] = value
  }
  return changes
}

/** Assigns the columns present in `next.changes` and keeps the row's current value for the rest. */
const assignChanged = (columns: Record<string, string>) => Prisma.raw(
  Object.entries(columns).map(([column, type]) =>
    `"${column}" = CASE WHEN next.changes ? '${column}'
      THEN (next.changes->>'${column}')::${type} ELSE item."${column}" END`
  ).join(", ")
)

type ItemLabel = { itemId: string } & LabelLink

function labelChanges(items: Map<string, { labels: LabelLink[]; savedLabels: LabelLink[] }>) {
  const written: ItemLabel[] = []
  const removed: ItemLabel[] = []
  for (const [itemId, { labels, savedLabels }] of items) {
    const saved = new Map(savedLabels.map((link) => [link.labelId, link.inheritedFromTaskId]))
    const next = new Set(labels.map((link) => link.labelId))
    for (const link of labels) {
      if (saved.get(link.labelId) !== link.inheritedFromTaskId) written.push({ itemId, ...link })
    }
    for (const link of savedLabels) {
      if (!next.has(link.labelId)) removed.push({ itemId, ...link })
    }
  }
  return { written, removed }
}

/** One text parameter per batch keeps the statement stable whatever the row count. */
const recordset = (rows: unknown[]) => Prisma.sql`jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb)`

function labelStatements(
  items: Map<string, { labels: LabelLink[]; savedLabels: LabelLink[] }>,
  table: "task_labels" | "habit_labels",
  itemColumn: "taskId" | "habitId"
): Prisma.Sql[] {
  const { written, removed } = labelChanges(items)
  const statements: Prisma.Sql[] = []
  const [target, item] = [Prisma.raw(`"${table}"`), Prisma.raw(`"${itemColumn}"`)]
  // The two statements never share a key, so their order does not matter.
  if (removed.length > 0) {
    statements.push(Prisma.sql`${Prisma.raw(`removed_${table}`)} AS (
      DELETE FROM ${target} AS link USING ${recordset(removed)} AS gone("itemId" text, "labelId" text)
      WHERE link.${item} = gone."itemId" AND link."labelId" = gone."labelId"
    )`)
  }
  if (written.length > 0) {
    statements.push(Prisma.sql`${Prisma.raw(`written_${table}`)} AS (
      INSERT INTO ${target} (${item}, "labelId", "inheritedFromTaskId")
      SELECT "itemId", "labelId", "inheritedFromTaskId"
      FROM ${recordset(written)} AS link("itemId" text, "labelId" text, "inheritedFromTaskId" text)
      ON CONFLICT (${item}, "labelId") DO UPDATE SET "inheritedFromTaskId" = EXCLUDED."inheritedFromTaskId"
    )`)
  }
  return statements
}

/**
 * Writes every difference between the working copy and the database as one
 * statement, after locking any habit whose count needs repair, and nothing at
 * all when they agree. Unchanged columns are left as
 * they are now, not as they were read. Returns the day's log row when
 * `dayCount` leaves one behind; its habit must be locked, see `mutateAccount`.
 */
async function saveScope(
  tx: Prisma.TransactionClient,
  scope: HierarchyScope,
  dayCount?: DayCount
): Promise<HabitLog | null> {
  const now = new Date()
  const timestamp = Prisma.sql`${now.toISOString()}::text::timestamp`
  const statements: Prisma.Sql[] = []

  const tasks = [...scope.tasks.values()]
    .map((task) => ({ item: task, changes: changedColumns(task.saved, task.row, TASK_CACHE_COLUMNS) }))
    .filter(({ changes }) => Object.keys(changes).length > 0)
  if (tasks.length > 0) {
    const rows = tasks.map(({ item, changes }) => ({ id: item.row.id, changes }))
    statements.push(Prisma.sql`saved_tasks AS (
      UPDATE "tasks" AS item SET ${assignChanged(TASK_CACHE_COLUMNS)}, "updatedAt" = ${timestamp}
      FROM ${recordset(rows)} AS next("id" text, "changes" jsonb)
      WHERE item."id" = next."id"
    )`)
  }

  // The habit_logs trigger will add this change to currentCount by itself, so
  // it does not count as drift.
  const pendingDelta = (habitId: string) => {
    if (dayCount?.habitId !== habitId) return 0
    const previous = scope.habits.get(habitId)!.logs.find(({ date }) => date.getTime() === dayCount.date.getTime())
    return dayCount.count - (previous?.count ?? 0)
  }
  const habits = [...scope.habits.values()]
    .map((habit) => ({
      item: habit,
      changes: changedColumns(habit.saved, habit.row, HABIT_CACHE_COLUMNS),
      drifted: habit.row.currentCount - pendingDelta(habit.row.id) !== habit.saved.currentCount,
    }))
    .filter(({ changes, drifted }) => drifted || Object.keys(changes).length > 0)
  if (habits.length > 0) {
    const rows = habits.map(({ item, changes, drifted }) => ({ id: item.row.id, changes, drifted }))
    const driftedIds = rows.filter(({ drifted }) => drifted).map(({ id }) => id)
    // Another writer may have logged or repaired a drifted habit since it was
    // read. Locking it first, in a statement of its own, stops further log
    // changes and lets the save below sum every committed log. That sum excludes
    // the day's log written alongside it, which the trigger adds afterwards.
    if (driftedIds.length > 0) {
      await tx.$queryRaw`
        SELECT "id" FROM "habits" WHERE "id" = ANY(${driftedIds}::text[]) ORDER BY "id" FOR UPDATE`
    }
    statements.push(Prisma.sql`saved_habits AS (
      UPDATE "habits" AS item SET ${assignChanged(HABIT_CACHE_COLUMNS)},
        "currentCount" = CASE WHEN next."drifted" THEN COALESCE((
          SELECT SUM(log."count") FROM "habit_logs" AS log WHERE log."habitId" = item."id"
        ), 0)::int ELSE item."currentCount" END,
        "updatedAt" = ${timestamp}
      FROM ${recordset(rows)} AS next("id" text, "changes" jsonb, "drifted" boolean)
      WHERE item."id" = next."id"
    )`)
  }

  statements.push(
    ...labelStatements(scope.tasks, "task_labels", "taskId"),
    ...labelStatements(scope.habits, "habit_labels", "habitId")
  )

  if (dayCount) {
    const date = Prisma.sql`${toDateColumn(dayCount.date)}::text::date`
    statements.push(dayCount.count > 0
      ? Prisma.sql`day_log AS (
          INSERT INTO "habit_logs" ("id", "habitId", "date", "count", "createdAt", "updatedAt")
          VALUES (${newId()}, ${dayCount.habitId}, ${date}, ${dayCount.count}, ${timestamp}, ${timestamp})
          ON CONFLICT ("habitId", "date") DO UPDATE SET "count" = EXCLUDED."count", "updatedAt" = EXCLUDED."updatedAt"
          RETURNING *
        )`
      : Prisma.sql`day_log AS (
          DELETE FROM "habit_logs" WHERE "habitId" = ${dayCount.habitId} AND "date" = ${date}
        )`)
  }

  if (statements.length === 0) return null
  const outcome = dayCount && dayCount.count > 0
    ? Prisma.sql`SELECT * FROM day_log`
    : Prisma.sql`SELECT 1 AS saved`
  const rows = await tx.$queryRaw<HabitLog[]>`WITH ${Prisma.join(statements, ", ")} ${outcome}`

  for (const { item } of [...tasks, ...habits]) item.row.updatedAt = now
  for (const item of [...scope.tasks.values(), ...scope.habits.values()]) {
    item.saved = { ...item.row } as typeof item.saved
    item.savedLabels = item.labels
  }
  return dayCount && dayCount.count > 0 ? rows[0] : null
}

/** Same shape as the ids Prisma generates for the other rows. */
function newId(): string {
  return `c${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`
}

/**
 * Recomputes the derived columns and inherited labels of every item in `scope`
 * with the shared pure models, then saves what changed. A `dayCount` must
 * already be reflected in the habit's `logTotal`, but not in its `logs`.
 */
export async function reconcileScope(
  tx: Prisma.TransactionClient,
  scope: HierarchyScope,
  { aspects = MUTATION_ASPECTS, dayCount }: { aspects?: Aspect[]; dayCount?: DayCount } = {}
): Promise<HabitLog | null> {
  if (aspects.includes("groups")) deriveGroups(scope)
  if (aspects.includes("schedules")) deriveSchedules(scope)
  if (aspects.includes("labels")) deriveLabels(scope)
  if (aspects.includes("progress")) deriveProgress(scope)
  return saveScope(tx, scope, dayCount)
}

/** Repairs one aspect of everything the user owns. */
export async function reconcileAccount(userId: string, aspects: Aspect[]): Promise<void> {
  await mutateAccount(userId, async (tx) => {
    await reconcileScope(tx, await loadScope(tx, userId, "account"), { aspects })
  })
}
