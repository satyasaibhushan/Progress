import { NextResponse } from "next/server"
import { getAuthenticatedUser, handleApiError } from "@/lib/api-helpers"

/** Returns the parsed body, or throws its parse error, when the workflow asks for it. */
export type RequestBody = () => unknown

type RouteContext = {
  userId: string
  request: Request
  searchParams: URLSearchParams
}

type ItemContext = RouteContext & { id: string }

async function respond(
  request: Request,
  handle: (context: RouteContext) => Promise<Response>
): Promise<Response> {
  try {
    const { userId } = await getAuthenticatedUser()
    return await handle({ userId, request, searchParams: new URL(request.url).searchParams })
  } catch (error) {
    return handleApiError(error)
  }
}

export function collectionRoute(handle: (context: RouteContext) => Promise<Response>) {
  return (request: Request) => respond(request, handle)
}

export function itemRoute(handle: (context: ItemContext) => Promise<Response>) {
  return (request: Request, { params }: { params: Promise<{ id: string }> }) =>
    respond(request, async (context) => handle({ ...context, id: (await params).id }))
}

/**
 * Reads the body before any transaction opens, so a slow client never holds the
 * account lock, while a missing item still wins over a malformed body.
 */
export async function readBody(request: Request): Promise<RequestBody> {
  try {
    const body: unknown = await request.json()
    return () => body
  } catch (error) {
    return () => {
      throw error
    }
  }
}

export function json(body: unknown, status = 200): Response {
  return NextResponse.json(body, { status })
}
