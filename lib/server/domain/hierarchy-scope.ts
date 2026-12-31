import { Prisma, type Habit, type HabitLog, type Task } from "@prisma/client"

type Client = Pick<Prisma.TransactionClient, "$queryRaw">

export type LabelLink = { labelId: string; inheritedFromTaskId: string | null }
export type GroupSummary = { id: string; name: string; color: string | null }
export type LabelSummary = { id: string; name: string; color: string | null }

/** `row` and `labels` are the working copy; `saved*` is what the database holds. */
type ScopeItem<Row> = {
  row: Row
  saved: Row
  labels: LabelLink[]
  savedLabels: LabelLink[]
}

export type ScopeTask = ScopeItem<Task>
export type ScopeHabit = ScopeItem<Habit> & {
  logTotal: number
  /** Loaded only for habits requested by id; empty for the rest of the tree. */
  logs: HabitLog[]
}

/**
 * Whole task trees plus their linked habits. Because no tree is ever partial,
 * the pure hierarchy models give the same answer for these rows as they would
 * for the full account.
 */
export type HierarchyScope = {
  userId: string
  tasks: Map<string, ScopeTask>
  habits: Map<string, ScopeHabit>
  groups: Map<string, GroupSummary>
  labels: Map<string, LabelSummary>
}

/** Trees containing the given tasks and habits, or everything the user owns. */
export type ScopeSelection = { taskIds?: string[]; habitIds?: string[] } | "account"

type JsonRow = Record<string, unknown>
type JsonItem = { row: JsonRow; labels: LabelLink[] }
type ScopeResult = {
  tasks: JsonItem[]
  habits: Array<JsonItem & { logTotal: number; logs: JsonRow[] }>
  groups: GroupSummary[]
  labels: LabelSummary[]
}

const DATE_COLUMNS = new Set(["startDate", "deadline", "endDate", "date"])
const TIMESTAMP_COLUMNS = new Set(["createdAt", "updatedAt", "archivedAt"])
const BIGINT_COLUMNS = new Set(["total_weight", "weighted_progress"])

/** Built from parts because years past 9999 are not parseable as ISO strings. */
function dateColumn(value: string): Date {
  const [year, month, day] = value.split("-").map(Number)
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  return date
}

export function toDateColumn(date: Date | null): string | null {
  if (!date) return null
  const year = String(date.getUTCFullYear()).padStart(4, "0")
  const month = String(date.getUTCMonth() + 1).padStart(2, "0")
  return `${year}-${month}-${String(date.getUTCDate()).padStart(2, "0")}`
}

/** Restores the types Prisma would return, keeping only columns in the schema. */
function hydrate<Row>(json: JsonRow, columns: Record<string, string>): Row {
  const entries = Object.keys(columns).map((column) => {
    const value = json[column] ?? null
    if (value === null) return [column, null]
    if (DATE_COLUMNS.has(column)) return [column, dateColumn(value as string)]
    // timestamp columns hold UTC and are rendered without an offset
    if (TIMESTAMP_COLUMNS.has(column)) return [column, new Date(`${value}Z`)]
    if (BIGINT_COLUMNS.has(column)) return [column, BigInt(value as number)]
    return [column, value]
  })
  return Object.fromEntries(entries) as Row
}

export function trackTask(row: Task, labels: LabelLink[] = []): ScopeTask {
  return { row, saved: { ...row }, labels, savedLabels: labels }
}

export function trackHabit(
  row: Habit,
  labels: LabelLink[] = [],
  logTotal = 0,
  logs: HabitLog[] = []
): ScopeHabit {
  return { row, saved: { ...row }, labels, savedLabels: labels, logTotal, logs }
}

export function emptyScope(userId: string): HierarchyScope {
  return { userId, tasks: new Map(), habits: new Map(), groups: new Map(), labels: new Map() }
}

/** Adds the selected trees to `scope`. */
export async function extendScope(
  client: Client,
  scope: HierarchyScope,
  selection: ScopeSelection
): Promise<HierarchyScope> {
  const { userId } = scope
  const taskIds = selection === "account" ? [] : selection.taskIds ?? []
  const habitIds = selection === "account" ? [] : selection.habitIds ?? []

  // Walk up from the requested items, then down from every task reached: the
  // whole tree. UNION (not UNION ALL) also ends the walk if a cycle ever exists.
  const scopedTaskIds = selection === "account"
    ? Prisma.sql`tree AS (SELECT "id" FROM "tasks" WHERE "userId" = ${userId})`
    : Prisma.sql`
      lineage AS (
        SELECT "id", "parentId" FROM "tasks"
        WHERE "userId" = ${userId} AND "id" = ANY(${taskIds}::text[] || ARRAY(
          SELECT "parentTaskId" FROM "habits"
          WHERE "userId" = ${userId} AND "id" = ANY(${habitIds}::text[]) AND "parentTaskId" IS NOT NULL
        ))
        UNION
        SELECT parent."id", parent."parentId" FROM lineage
        JOIN "tasks" AS parent ON parent."id" = lineage."parentId" AND parent."userId" = ${userId}
      ),
      tree AS (
        SELECT "id" FROM lineage
        UNION
        SELECT child."id" FROM tree
        JOIN "tasks" AS child ON child."parentId" = tree."id" AND child."userId" = ${userId}
      )`
  const scopedHabits = selection === "account"
    ? Prisma.sql`TRUE`
    : Prisma.sql`(habit."parentTaskId" = ANY(ARRAY(SELECT "id" FROM tree)) OR habit."id" = ANY(${habitIds}::text[]))`

  const [result] = await client.$queryRaw<ScopeResult[]>`
    WITH RECURSIVE ${scopedTaskIds},
    scoped_tasks AS MATERIALIZED (
      SELECT task.* FROM "tasks" AS task WHERE task."id" = ANY(ARRAY(SELECT "id" FROM tree))
    ),
    scoped_habits AS MATERIALIZED (
      SELECT habit.* FROM "habits" AS habit WHERE habit."userId" = ${userId} AND ${scopedHabits}
    ),
    links AS MATERIALIZED (
      SELECT 'task' AS kind, "taskId" AS "itemId", "labelId", "inheritedFromTaskId" FROM "task_labels"
      WHERE "taskId" = ANY(ARRAY(SELECT "id" FROM scoped_tasks))
      UNION ALL
      SELECT 'habit', "habitId", "labelId", "inheritedFromTaskId" FROM "habit_labels"
      WHERE "habitId" = ANY(ARRAY(SELECT "id" FROM scoped_habits))
    ),
    item_labels AS (
      SELECT kind, "itemId", jsonb_agg(jsonb_build_object(
        'labelId', "labelId", 'inheritedFromTaskId', "inheritedFromTaskId"
      )) AS labels
      FROM links GROUP BY kind, "itemId"
    ),
    log_totals AS (
      SELECT "habitId", SUM("count") AS total FROM "habit_logs"
      WHERE "habitId" = ANY(ARRAY(SELECT "id" FROM scoped_habits)) GROUP BY "habitId"
    )
    SELECT
      COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'row', to_jsonb(task), 'labels', COALESCE(item_labels.labels, '[]')
        ) ORDER BY task."importance" DESC, task."createdAt" DESC, task."id")
        FROM scoped_tasks AS task
        LEFT JOIN item_labels ON item_labels.kind = 'task' AND item_labels."itemId" = task."id"
      ), '[]') AS tasks,
      COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'row', to_jsonb(habit), 'labels', COALESCE(item_labels.labels, '[]'),
          'logTotal', COALESCE(log_totals.total, 0),
          'logs', CASE WHEN habit."id" = ANY(${habitIds}::text[]) THEN COALESCE((
            SELECT jsonb_agg(to_jsonb(log) ORDER BY log."date" DESC)
            FROM "habit_logs" AS log WHERE log."habitId" = habit."id"
          ), '[]') ELSE '[]' END
        ) ORDER BY habit."createdAt", habit."id")
        FROM scoped_habits AS habit
        LEFT JOIN item_labels ON item_labels.kind = 'habit' AND item_labels."itemId" = habit."id"
        LEFT JOIN log_totals ON log_totals."habitId" = habit."id"
      ), '[]') AS habits,
      COALESCE((
        SELECT jsonb_agg(jsonb_build_object('id', "id", 'name', "name", 'color', "color"))
        FROM "groups" WHERE "userId" = ${userId} AND "id" = ANY(ARRAY(
          SELECT "groupId" FROM scoped_tasks UNION SELECT "directGroupId" FROM scoped_tasks
          UNION SELECT "groupId" FROM scoped_habits UNION SELECT "directGroupId" FROM scoped_habits
        ))
      ), '[]') AS groups,
      COALESCE((
        SELECT jsonb_agg(jsonb_build_object('id', "id", 'name', "name", 'color', "color"))
        FROM "labels" WHERE "userId" = ${userId} AND "id" = ANY(ARRAY(SELECT "labelId" FROM links))
      ), '[]') AS labels`

  for (const { row, labels } of result.tasks) {
    const task = hydrate<Task>(row, Prisma.TaskScalarFieldEnum)
    scope.tasks.set(task.id, trackTask(task, labels))
  }
  for (const { row, labels, logTotal, logs } of result.habits) {
    const habit = hydrate<Habit>(row, Prisma.HabitScalarFieldEnum)
    scope.habits.set(habit.id, trackHabit(
      habit,
      labels,
      logTotal,
      logs.map((log) => hydrate<HabitLog>(log, Prisma.HabitLogScalarFieldEnum))
    ))
  }
  for (const group of result.groups) scope.groups.set(group.id, group)
  for (const label of result.labels) scope.labels.set(label.id, label)
  return scope
}

export function loadScope(
  client: Client,
  userId: string,
  selection: ScopeSelection
): Promise<HierarchyScope> {
  return extendScope(client, emptyScope(userId), selection)
}

/** `taskId` itself and every task above it, nearest first. */
export function lineageOf(scope: HierarchyScope, taskId: string | null): ScopeTask[] {
  const lineage: ScopeTask[] = []
  const seen = new Set<string>()
  let next = taskId
  while (next && !seen.has(next)) {
    seen.add(next)
    const task = scope.tasks.get(next)
    if (!task) break
    lineage.push(task)
    next = task.row.parentId
  }
  return lineage
}

/** `taskId` and every task below it. */
export function subtreeIds(scope: HierarchyScope, taskId: string): Set<string> {
  const childIds = new Map<string, string[]>()
  for (const { row } of scope.tasks.values()) {
    if (row.parentId) childIds.set(row.parentId, [...(childIds.get(row.parentId) ?? []), row.id])
  }
  const ids = new Set([taskId])
  for (const id of ids) childIds.get(id)?.forEach((childId) => ids.add(childId))
  return ids
}
