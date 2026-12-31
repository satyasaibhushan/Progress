import assert from "node:assert/strict"
import { AsyncLocalStorage } from "node:async_hooks"
import { createRequire } from "node:module"
import { PrismaClient, type User } from "@prisma/client"

/**
 * Calls the real route handlers in-process against DATABASE_URL. Only the
 * session lookup is replaced; validation, SQL and serialization all run.
 */
const session = new AsyncLocalStorage<string | null>()

const localRequire = createRequire(__filename)
const authModulePath = localRequire.resolve("../../lib/auth.ts")
localRequire.cache[authModulePath] = {
  id: authModulePath,
  filename: authModulePath,
  loaded: true,
  exports: {
    auth: async () => {
      const userId = session.getStore()
      return userId ? { user: { id: userId } } : null
    },
  },
} as NodeJS.Module

export type QueryCounter = { statements: number; transactionControl: number; log: string[] | null }
export const queries: QueryCounter = { statements: 0, transactionControl: 0, log: null }

export function resetQueries(capture = false): void {
  queries.statements = 0
  queries.transactionControl = 0
  queries.log = capture ? [] : null
}

const client = new PrismaClient({ log: [{ emit: "event", level: "query" }] })
client.$on("query", (event) => {
  if (/^(BEGIN|COMMIT|ROLLBACK|SET TRANSACTION)/i.test(event.query)) queries.transactionControl += 1
  else queries.statements += 1
  queries.log?.push(event.query)
})
;(globalThis as unknown as { prisma: PrismaClient }).prisma = client
export const db: PrismaClient = client

type Handler = (request: Request, context: { params: Promise<{ id: string }> }) => Promise<Response>
type RouteModule = Partial<Record<string, Handler>>

const ROUTES: Array<[RegExp, () => Promise<unknown>]> = [
  [/^\/api\/overview$/, () => import("@/app/api/overview/route")],
  [/^\/api\/tasks$/, () => import("@/app/api/tasks/route")],
  [/^\/api\/tasks\/([^/]+)$/, () => import("@/app/api/tasks/[id]/route")],
  [/^\/api\/tasks\/([^/]+)\/archive$/, () => import("@/app/api/tasks/[id]/archive/route")],
  [/^\/api\/search$/, () => import("@/app/api/search/route")],
  [/^\/api\/groups\/([^/]+)\/items$/, () => import("@/app/api/groups/[id]/items/route")],
  [/^\/api\/tasks\/([^/]+)\/labels$/, () => import("@/app/api/tasks/[id]/labels/route")],
  [/^\/api\/habits$/, () => import("@/app/api/habits/route")],
  [/^\/api\/habits\/([^/]+)$/, () => import("@/app/api/habits/[id]/route")],
  [/^\/api\/habits\/([^/]+)\/labels$/, () => import("@/app/api/habits/[id]/labels/route")],
  [/^\/api\/habits\/([^/]+)\/log$/, () => import("@/app/api/habits/[id]/log/route")],
  [/^\/api\/groups$/, () => import("@/app/api/groups/route")],
  [/^\/api\/groups\/([^/]+)$/, () => import("@/app/api/groups/[id]/route")],
  [/^\/api\/labels$/, () => import("@/app/api/labels/route")],
  [/^\/api\/labels\/([^/]+)$/, () => import("@/app/api/labels/[id]/route")],
  [/^\/api\/labels\/([^/]+)\/items$/, () => import("@/app/api/labels/[id]/items/route")],
  [/^\/api\/suggestions$/, () => import("@/app/api/suggestions/route")],
]

// Response bodies are inspected structurally by the tests.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any
export type ApiResponse = { status: number; body: Json }

export class ApiClient {
  constructor(readonly userId: string | null) {}

  /** `body` is sent verbatim when it is a string, so malformed JSON can be exercised. */
  async call(method: string, url: string, body?: unknown): Promise<ApiResponse> {
    const parsed = new URL(url, "http://localhost")
    for (const [pattern, load] of ROUTES) {
      const match = pattern.exec(parsed.pathname)
      if (!match) continue
      const handler = ((await load()) as RouteModule)[method]
      if (!handler) return { status: 405, body: null }
      const request = new Request(parsed, {
        method,
        ...(body === undefined
          ? {}
          : {
              headers: { "Content-Type": "application/json" },
              body: typeof body === "string" ? body : JSON.stringify(body),
            }),
      })
      const response = await session.run(this.userId, () =>
        handler(request, { params: Promise.resolve({ id: match[1] ?? "" }) })
      )
      return { status: response.status, body: await response.json() }
    }
    throw new Error(`No route for ${url}`)
  }

  get = (url: string) => this.call("GET", url)
  post = (url: string, body?: unknown) => this.call("POST", url, body)
  put = (url: string, body?: unknown) => this.call("PUT", url, body)
  patch = (url: string, body?: unknown) => this.call("PATCH", url, body)
  delete = (url: string, body?: unknown) => this.call("DELETE", url, body)
}

export async function createTestUser(prefix: string, timezone = "UTC"): Promise<User> {
  return client.user.create({
    data: { email: `${prefix}-${crypto.randomUUID()}@example.test`, timezone },
  })
}

export async function deleteTestUser(userId: string): Promise<void> {
  await client.user.deleteMany({ where: { id: userId } })
}

const testAccounts: string[] = []

/** A client for a throwaway account. Register removeTestAccounts with a file-level `after`. */
export async function createTestAccount(prefix: string): Promise<ApiClient> {
  const user = await createTestUser(prefix)
  testAccounts.push(user.id)
  return new ApiClient(user.id)
}

export async function removeTestAccounts(): Promise<void> {
  await client.user.deleteMany({ where: { id: { in: testAccounts } } })
  await client.$disconnect()
}

/** Asserts the status and returns the body, so a failure shows what the API said. */
export async function expectStatus(status: number, response: Promise<ApiResponse>): Promise<Json> {
  const { status: actual, body } = await response
  assert.equal(actual, status, JSON.stringify(body))
  return body
}

export function daysFromToday(offset: number): string {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
}
