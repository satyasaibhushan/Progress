import assert from "node:assert/strict"
import test from "node:test"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js"
import { createProgressMcpServer, type ProgressMcpDataSource } from "../lib/mcp/server"
import { readMcpAuthConfig } from "../lib/mcp/config"
import type { McpPrincipal } from "../lib/mcp/auth"
import { ValidationError } from "../lib/errors"
import { DomainError } from "../lib/server/domain/domain-error"

const config = readMcpAuthConfig({
  NEXTAUTH_URL: "https://progress.example.com",
  MCP_RESOURCE_URL: "https://progress.example.com/mcp",
  MCP_AUTH_REQUIRED_SCOPES: "progress:read",
})

const principal: McpPrincipal = {
  userId: "progress-user",
  issuer: config.issuer,
  subject: "provider-subject",
  clientId: "dynamic-client",
  scopes: ["progress:read"],
}

const authInfo: AuthInfo = {
  token: "test-token",
  clientId: principal.clientId,
  scopes: principal.scopes,
  resource: config.resourceUrl,
  extra: {
    userId: principal.userId,
  },
}

type JsonRpcResponse = {
  result?: {
    tools?: Array<{
      name: string
      annotations?: Record<string, unknown>
      _meta?: Record<string, unknown>
    }>
    content?: Array<{ type: string; text?: string }>
    structuredContent?: Record<string, unknown>
    isError?: boolean
    _meta?: Record<string, unknown>
  }
  error?: {
    code: number
    message: string
  }
}

async function invokeMcp(
  body: Record<string, unknown>,
  dataSource: ProgressMcpDataSource,
  requestAuthInfo: AuthInfo = authInfo,
  scopes: string[] = principal.scopes,
): Promise<{ response: Response; body: JsonRpcResponse }> {
  const server = createProgressMcpServer({ ...principal, scopes }, config, dataSource)
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  await server.connect(transport)

  const response = await transport.handleRequest(
    new Request(config.resourceUrl, {
      method: "POST",
      headers: {
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2025-11-25",
      },
      body: JSON.stringify(body),
    }),
    {
      authInfo: requestAuthInfo,
    },
  )
  const parsed = await response.json() as JsonRpcResponse
  await server.close()
  return { response, body: parsed }
}

function createDataSource() {
  const calls: Array<{ action: string; userId: string; input?: unknown }> = []
  const dataSource: ProgressMcpDataSource = {
    async overview(userId) {
      calls.push({ action: "overview", userId })
      return { overallProgress: 42 }
    },
    async listTasks(userId, options) {
      calls.push({ action: "listTasks", userId, input: options })
      return {
        totalMatched: 1,
        tasks: [{ id: "task-1", title: "Ship MCP", progress: 42 }],
      }
    },
    async listHabits(userId, options) {
      calls.push({ action: "listHabits", userId, input: options })
      return { totalMatched: 0, habits: [] }
    },
    async getItem(userId, kind, id) {
      calls.push({ action: "getItem", userId, input: { kind, id } })
      return { kind, item: { id } }
    },
    async setHabitDay(userId, input) {
      calls.push({ action: "setHabitDay", userId, input })
      if (input.count > 5) throw new DomainError(400, "Max count per day is 5")
      if (input.id === "broken") throw new Error("connection lost")
      return { habitId: input.id, previousCount: 1, count: input.count }
    },
    async addTask(userId, input) {
      calls.push({ action: "addTask", userId, input })
      if (input.title === "Taken") throw new ValidationError("A task with this title already exists at this level")
      if (input.title === "Broken") throw new Error("connection lost")
      return { id: input.id }
    },
    async addHabit(userId, input) {
      calls.push({ action: "addHabit", userId, input })
      return { id: input.id }
    },
    async setTaskArchived(userId, input) {
      calls.push({ action: "setTaskArchived", userId, input })
      return { ...input, changed: true }
    },
  }

  return { dataSource, calls }
}

test("MCP server exposes only read-only OAuth-protected progress tools", async () => {
  const { dataSource } = createDataSource()
  const { response, body } = await invokeMcp(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    },
    dataSource,
  )

  assert.equal(response.status, 200)
  assert.deepEqual(
    body.result?.tools?.map((tool) => tool.name),
    [
      "get_progress_overview",
      "list_tasks",
      "list_habits",
      "get_progress_item",
    ],
  )

  for (const tool of body.result?.tools || []) {
    assert.equal(tool.annotations?.readOnlyHint, true)
    assert.equal(tool.annotations?.destructiveHint, false)
    assert.deepEqual(tool._meta?.securitySchemes, [{
      type: "oauth2",
      scopes: ["progress:read"],
    }])
  }
})

test("MCP tool calls use the authenticated user and validated defaults", async () => {
  const { dataSource, calls } = createDataSource()
  const { body } = await invokeMcp(
    {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "list_tasks",
        arguments: {},
      },
    },
    dataSource,
  )

  assert.equal(body.result?.isError, undefined)
  assert.deepEqual(body.result?.structuredContent, {
    totalMatched: 1,
    tasks: [{ id: "task-1", title: "Ship MCP", progress: 42 }],
  })
  assert.deepEqual(calls, [{
    action: "listTasks",
    userId: "progress-user",
    input: {
      status: "all",
      search: undefined,
      limit: 50,
    },
  }])
})

test("MCP tools reject a mismatched transport identity before loading data", async () => {
  const { dataSource, calls } = createDataSource()
  const { body } = await invokeMcp(
    {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "get_progress_overview",
        arguments: {},
      },
    },
    dataSource,
    {
      ...authInfo,
      extra: {
        userId: "different-user",
      },
    },
  )

  assert.equal(body.result?.isError, true)
  assert.match(
    String(body.result?._meta?.["mcp/www_authenticate"]),
    /insufficient_scope/,
  )
  assert.deepEqual(calls, [])
})

const logScopes = ["progress:read", "progress:log"]
const setDay = (args: Record<string, unknown>) => ({
  jsonrpc: "2.0",
  id: 4,
  method: "tools/call",
  params: { name: "set_habit_day", arguments: { id: "habit-1", date: "2026-03-02", count: 2, ...args } },
})

test("habit logging exists only for a connection that was granted it", async () => {
  const { dataSource, calls } = createDataSource()
  const list = { jsonrpc: "2.0", id: 5, method: "tools/list", params: {} }
  const granted = await invokeMcp(list, dataSource, { ...authInfo, scopes: logScopes }, logScopes)
  const tool = granted.body.result?.tools?.find(({ name }) => name === "set_habit_day")
  assert.equal(tool?.annotations?.readOnlyHint, false)
  assert.deepEqual(tool?._meta?.securitySchemes, [{ type: "oauth2", scopes: logScopes }])

  const readOnly = await invokeMcp(setDay({}), dataSource)
  assert.ok(readOnly.body.error || readOnly.body.result?.isError)
  // The token that came with the call decides too, not only the one the server was built for.
  const stale = await invokeMcp(setDay({}), dataSource, authInfo, logScopes)
  assert.equal(stale.body.result?.isError, true)
  assert.deepEqual(calls, [])
})

test("set_habit_day sets the user's day and tells a refusal from a failure", async () => {
  const { dataSource, calls } = createDataSource()
  const call = async (args: Record<string, unknown>) =>
    (await invokeMcp(setDay(args), dataSource, { ...authInfo, scopes: logScopes }, logScopes)).body.result
  assert.deepEqual((await call({}))?.structuredContent, { habitId: "habit-1", previousCount: 1, count: 2 })
  assert.deepEqual(calls, [{ action: "setHabitDay", userId: "progress-user", input: { id: "habit-1", date: "2026-03-02", count: 2 } }])

  const refused = await call({ count: 6 })
  assert.equal(refused?.isError, true)
  assert.deepEqual(refused?.structuredContent, { refused: "Max count per day is 5" })
  const failed = await call({ id: "broken" })
  assert.equal(failed?.isError, true)
  assert.equal(failed?.structuredContent, undefined)

  const before = calls.length
  for (const bad of [{ count: -1 }, { count: 1.5 }, { date: "today" }]) assert.equal((await call(bad))?.isError, true)
  assert.equal(calls.length, before)
})

const editScopes = ["progress:read", "progress:edit"]
const NEW_ID = "a".repeat(32)
const callTool = (name: string, args: Record<string, unknown>) => ({
  jsonrpc: "2.0", id: 6, method: "tools/call", params: { name, arguments: args },
})

test("adding and archiving exist only for a connection that was granted them, and nothing deletes", async () => {
  const { dataSource, calls } = createDataSource()
  const names = async (scopes: string[]) => (await invokeMcp(
    { jsonrpc: "2.0", id: 7, method: "tools/list", params: {} }, dataSource, { ...authInfo, scopes }, scopes,
  )).body.result?.tools?.slice(4).map(({ name }) => name)
  assert.deepEqual(await names(logScopes), ["set_habit_day"])
  assert.deepEqual(await names(editScopes), ["add_task", "add_habit", "set_task_archived"])

  for (const [name, args] of [
    ["add_task", { id: NEW_ID, title: "Read" }],
    ["add_habit", { id: NEW_ID, title: "Pages", type: "DAILY", targetCount: 30 }],
    ["set_task_archived", { id: "task-1", archived: true }],
  ] as const) {
    const logOnly = await invokeMcp(callTool(name, args), dataSource, { ...authInfo, scopes: logScopes }, logScopes)
    assert.ok(logOnly.body.error || logOnly.body.result?.isError)
    const stale = await invokeMcp(callTool(name, args), dataSource, authInfo, editScopes)
    assert.equal(stale.body.result?.isError, true)
  }
  assert.deepEqual(calls, [])
})

test("adding a task tells a refusal from a failure", async () => {
  const { dataSource, calls } = createDataSource()
  const add = async (args: Record<string, unknown>) => (await invokeMcp(
    callTool("add_task", { id: NEW_ID, title: "Read", ...args }), dataSource, { ...authInfo, scopes: editScopes }, editScopes,
  )).body.result
  assert.deepEqual((await add({ parentId: "task-1" }))?.structuredContent, { id: NEW_ID })
  assert.deepEqual(calls, [{ action: "addTask", userId: "progress-user", input: { id: NEW_ID, title: "Read", parentId: "task-1" } }])
  assert.deepEqual((await add({ title: "Taken" }))?.structuredContent, { refused: "A task with this title already exists at this level" })
  const failed = await add({ title: "Broken" })
  assert.deepEqual([failed?.isError, failed?.structuredContent], [true, undefined])
  for (const bad of [{ id: "short" }, { title: "" }, { deadline: "tomorrow" }]) assert.equal((await add(bad))?.isError, true)
  assert.equal(calls.length, 3)
})
