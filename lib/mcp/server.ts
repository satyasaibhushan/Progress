import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js"
import { HabitType } from "@prisma/client"
import { z } from "zod"
import {
  getBearerChallenge,
  type McpAuthConfig,
} from "@/lib/mcp/config"
import {
  logMcpAuditEvent,
  type McpPrincipal,
} from "@/lib/mcp/auth"
import { ValidationError } from "@/lib/errors"
import { EDIT_SCOPE, HABIT_LOG_SCOPE } from "@/lib/oauth/config"
import { DomainError } from "@/lib/server/domain/domain-error"
import { setHabitDay } from "@/lib/server/domain/habit-logs"
import { addHabit, addTask, setTaskArchived } from "@/lib/mcp/progress-changes"
import {
  getProgressItem,
  getProgressOverview,
  listProgressHabits,
  listProgressTasks,
  MCP_HABIT_TYPES,
  MCP_ITEM_STATUSES,
  type McpHabitListOptions,
  type McpListOptions,
} from "@/lib/mcp/progress-data"

type JsonObject = Record<string, unknown>

export type ProgressMcpDataSource = {
  overview(userId: string): Promise<JsonObject>
  listTasks(userId: string, options: McpListOptions): Promise<JsonObject>
  listHabits(userId: string, options: McpHabitListOptions): Promise<JsonObject>
  getItem(userId: string, kind: "task" | "habit", id: string, includeArchived?: boolean): Promise<JsonObject>
  setHabitDay(userId: string, input: Parameters<typeof setHabitDay>[1]): Promise<JsonObject>
  addTask(userId: string, input: Parameters<typeof addTask>[1]): Promise<JsonObject>
  addHabit(userId: string, input: Parameters<typeof addHabit>[1]): Promise<JsonObject>
  setTaskArchived(userId: string, input: Parameters<typeof setTaskArchived>[1]): Promise<JsonObject>
}

const defaultDataSource: ProgressMcpDataSource = {
  overview: getProgressOverview,
  listTasks: listProgressTasks,
  listHabits: listProgressHabits,
  getItem: getProgressItem,
  setHabitDay,
  addTask,
  addHabit,
  setTaskArchived,
}

const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const

function securityMetadata(scopes: string[]): Record<string, unknown> {
  return {
    securitySchemes: [
      {
        type: "oauth2",
        scopes,
      },
    ],
  }
}

function toolResult(data: JsonObject) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data),
      },
    ],
    structuredContent: data,
  }
}

function toolAuthError(config: McpAuthConfig, message: string) {
  return {
    content: [
      {
        type: "text" as const,
        text: message,
      },
    ],
    isError: true,
    _meta: {
      "mcp/www_authenticate": [
        getBearerChallenge(config, {
          error: "insufficient_scope",
          description: message,
        }),
      ],
    },
  }
}

/** An expected refusal, in words for the caller, or null for a fault. */
function refusalOf(error: unknown): { status: number; message: string } | null {
  if (error instanceof DomainError) return { status: error.status, message: error.message }
  if (error instanceof ValidationError) return { status: 400, message: error.message }
  if (error instanceof z.ZodError) return { status: 400, message: error.issues[0]?.message ?? "Invalid input" }
  return null
}

function authorizeTool(
  authInfo: AuthInfo | undefined,
  principal: McpPrincipal,
  config: McpAuthConfig,
  requiredScopes: string[] = config.requiredScopes,
) {
  if (authInfo?.extra?.userId !== principal.userId) {
    return toolAuthError(config, "Authentication context is missing or invalid")
  }

  const grantedScopes = new Set(authInfo.scopes)
  const missingScopes = requiredScopes.filter(
    (scope) => !grantedScopes.has(scope),
  )
  if (missingScopes.length > 0) {
    return toolAuthError(
      config,
      `Missing required scope${missingScopes.length === 1 ? "" : "s"}: ${missingScopes.join(", ")}`,
    )
  }

  return null
}

export function createProgressMcpServer(
  principal: McpPrincipal,
  config: McpAuthConfig,
  dataSource: ProgressMcpDataSource = defaultDataSource,
): McpServer {
  const server = new McpServer({
    name: "progress",
    version: "1.0.0",
  })
  const metadata = securityMetadata(config.requiredScopes)

  server.registerTool(
    "get_progress_overview",
    {
      title: "Get progress overview",
      description: "Summarize the authenticated user's task and habit progress, including priorities and overdue counts.",
      annotations: readOnlyAnnotations,
      _meta: metadata,
    },
    async (extra) => {
      const authError = authorizeTool(extra.authInfo, principal, config)
      if (authError) return authError
      const requestId = String(extra.requestId)

      try {
        const data = await dataSource.overview(principal.userId)
        logMcpAuditEvent({
          requestId,
          outcome: "allowed",
          action: "get_progress_overview",
          principal,
          status: 200,
        })
        return toolResult(data)
      } catch (error) {
        logMcpAuditEvent({
          requestId,
          outcome: "error",
          action: "get_progress_overview",
          principal,
          status: 500,
        })
        throw error
      }
    },
  )

  server.registerTool(
    "list_tasks",
    {
      title: "List tasks",
      description: "List the authenticated user's tasks with derived progress, hierarchy, labels, group, dates, and status.",
      inputSchema: {
        status: z.enum(MCP_ITEM_STATUSES).default("all"),
        search: z.string().trim().max(200).optional(),
        limit: z.number().int().min(1).max(100).default(50),
      },
      annotations: readOnlyAnnotations,
      _meta: metadata,
    },
    async ({ status, search, limit }, extra) => {
      const authError = authorizeTool(extra.authInfo, principal, config)
      if (authError) return authError
      const requestId = String(extra.requestId)

      try {
        const data = await dataSource.listTasks(principal.userId, {
          status,
          search,
          limit,
        })
        logMcpAuditEvent({
          requestId,
          outcome: "allowed",
          action: "list_tasks",
          principal,
          status: 200,
        })
        return toolResult(data)
      } catch (error) {
        logMcpAuditEvent({
          requestId,
          outcome: "error",
          action: "list_tasks",
          principal,
          status: 500,
        })
        throw error
      }
    },
  )

  server.registerTool(
    "list_habits",
    {
      title: "List habits",
      description: "List the authenticated user's habits with cumulative progress, current-period progress, streaks, labels, group, and status.",
      inputSchema: {
        status: z.enum(MCP_ITEM_STATUSES).default("all"),
        type: z.enum(MCP_HABIT_TYPES).default("all"),
        search: z.string().trim().max(200).optional(),
        limit: z.number().int().min(1).max(100).default(50),
      },
      annotations: readOnlyAnnotations,
      _meta: metadata,
    },
    async ({ status, type, search, limit }, extra) => {
      const authError = authorizeTool(extra.authInfo, principal, config)
      if (authError) return authError
      const requestId = String(extra.requestId)

      try {
        const data = await dataSource.listHabits(principal.userId, {
          status,
          type,
          search,
          limit,
        })
        logMcpAuditEvent({
          requestId,
          outcome: "allowed",
          action: "list_habits",
          principal,
          status: 200,
        })
        return toolResult(data)
      } catch (error) {
        logMcpAuditEvent({
          requestId,
          outcome: "error",
          action: "list_habits",
          principal,
          status: 500,
        })
        throw error
      }
    },
  )

  server.registerTool(
    "get_progress_item",
    {
      title: "Get task or habit",
      description: "Get one authenticated user's task or habit by ID, including detailed progress fields and recent habit logs.",
      inputSchema: {
        kind: z.enum(["task", "habit"]),
        id: z.string().trim().min(1).max(128),
        includeArchived: z.boolean().optional()
          .describe("Also find an archived task, given back with archived: true"),
      },
      annotations: readOnlyAnnotations,
      _meta: metadata,
    },
    async ({ kind, id, includeArchived }, extra) => {
      const authError = authorizeTool(extra.authInfo, principal, config)
      if (authError) return authError
      const requestId = String(extra.requestId)

      try {
        const data = await dataSource.getItem(principal.userId, kind, id, includeArchived)
        logMcpAuditEvent({
          requestId,
          outcome: "allowed",
          action: "get_progress_item",
          principal,
          status: 200,
        })
        return toolResult(data)
      } catch (error) {
        const refusal = refusalOf(error)
        if (refusal) {
          logMcpAuditEvent({ requestId, outcome: "denied", action: "get_progress_item", principal, status: refusal.status })
          return { ...toolResult({ refused: refusal.message }), isError: true }
        }
        logMcpAuditEvent({
          requestId,
          outcome: "error",
          action: "get_progress_item",
          principal,
          status: 500,
        })
        throw error
      }
    },
  )

  async function runChange(
    action: string,
    scopes: string[],
    extra: { authInfo?: AuthInfo; requestId: string | number },
    run: () => Promise<JsonObject>,
  ) {
    const authError = authorizeTool(extra.authInfo, principal, config, scopes)
    if (authError) return authError
    const audit = (outcome: "allowed" | "denied" | "error", status: number) => logMcpAuditEvent({
      requestId: String(extra.requestId),
      outcome,
      action,
      principal,
      status,
    })

    try {
      const data = await run()
      audit("allowed", 200)
      return toolResult(data)
    } catch (error) {
      const refusal = refusalOf(error)
      if (refusal) {
        audit("denied", refusal.status)
        // Tells a refusal, where nothing changed, from a failure that proves nothing.
        return { ...toolResult({ refused: refusal.message }), isError: true }
      }
      audit("error", 500)
      throw error
    }
  }

  // A connection is not even told of the changes it was not granted.
  if (principal.scopes.includes(HABIT_LOG_SCOPE)) {
    const scopes = [...config.requiredScopes, HABIT_LOG_SCOPE]

    server.registerTool(
      "set_habit_day",
      {
        title: "Log a habit",
        description: "Set how often the authenticated user did one habit on one day. count is the total for that day, not an amount to add, and 0 clears the day. Returns previousCount, so the change can be taken back.",
        inputSchema: {
          id: z.string().trim().min(1).max(128),
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("YYYY-MM-DD in the user's timezone"),
          count: z.number().int().min(0).max(1000),
          expectedCount: z.number().int().min(0).max(1000).optional()
            .describe("Refuse when the day's count is not this any more"),
        },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        _meta: securityMetadata(scopes),
      },
      (input, extra) => runChange("set_habit_day", scopes, extra, () => dataSource.setHabitDay(principal.userId, input)),
    )
  }

  if (principal.scopes.includes(EDIT_SCOPE)) {
    const scopes = [...config.requiredScopes, EDIT_SCOPE]
    const annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    const newId = z.string().regex(/^[a-z0-9]{20,64}$/)
      .describe("A random id you choose for the new item. The same id again adds nothing more.")
    const title = z.string().trim().min(1).max(200)
    const description = z.string().max(2000).optional()
    const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("YYYY-MM-DD").optional()

    server.registerTool(
      "add_task",
      {
        title: "Add a task",
        description: "Add a top-level task, or a subtask when parentId is given. The progress of a parent is counted from what is under it.",
        inputSchema: {
          id: newId,
          title,
          description,
          startDate: date,
          deadline: date,
          parentId: z.string().trim().min(1).max(128).optional(),
        },
        annotations,
        _meta: securityMetadata(scopes),
      },
      (input, extra) => runChange("add_task", scopes, extra, () => dataSource.addTask(principal.userId, input)),
    )

    server.registerTool(
      "add_habit",
      {
        title: "Add a habit",
        description: "Add a habit, on its own or under the task parentTaskId names.",
        inputSchema: {
          id: newId,
          title,
          description,
          type: z.nativeEnum(HabitType),
          targetCount: z.number().int().min(1).max(1_000_000).describe("How often in all until it is complete"),
          countPerPeriod: z.number().int().min(1).max(1000).optional()
            .describe("How often each week, month or year. Required unless DAILY"),
          maxCountPerDay: z.number().int().min(1).max(1000).optional(),
          activeDays: z.array(z.number().int().min(0).max(6)).max(7).optional()
            .describe("For DAILY: the weekdays it runs, 0 is Sunday. Every day when left out"),
          startDate: date,
          endDate: date,
          parentTaskId: z.string().trim().min(1).max(128).optional(),
        },
        annotations,
        _meta: securityMetadata(scopes),
      },
      (input, extra) => runChange("add_habit", scopes, extra, () => dataSource.addHabit(principal.userId, input)),
    )

    server.registerTool(
      "set_task_archived",
      {
        title: "Archive or restore a task",
        description: "Archive a top-level task with everything under it, or restore it. Nothing is deleted. changed is false when it already was as asked.",
        inputSchema: {
          id: z.string().trim().min(1).max(128),
          archived: z.boolean(),
        },
        annotations,
        _meta: securityMetadata(scopes),
      },
      (input, extra) => runChange("set_task_archived", scopes, extra, () => dataSource.setTaskArchived(principal.userId, input)),
    )
  }

  return server
}
