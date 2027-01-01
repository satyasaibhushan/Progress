import { constants, openSync, closeSync, existsSync, fstatSync, readSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isTest, record, toolName, type Data } from '#runtime'

// Grants saved in the older shared directory keep working until they are moved.
export function grantPath(name: string, home = homedir()) {
  const own = join(home, '.config', toolName, name)
  const shared = join(home, '.config', 'kaira', name)
  return !existsSync(own) && existsSync(shared) ? shared : own
}

export function credential(name: string, path?: string): string | undefined {
  if (isTest() || !/^[a-z][a-z0-9.-]*$/.test(name)) return
  try {
    const fd = openSync(path ?? grantPath(name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600) return
      const bytes = Buffer.alloc(32_769)
      let size = 0
      while (size < bytes.length) {
        const count = readSync(fd, bytes, size, bytes.length - size, null)
        if (count === 0) break
        size += count
      }
      return size < bytes.length ? bytes.subarray(0, size).toString('utf8').trim() || undefined : undefined
    } finally {
      closeSync(fd)
    }
  } catch {
    return
  }
}

export function config(name: string, path?: string): Data | undefined {
  const value = credential(name, path)
  try {
    return value === undefined ? undefined : record(JSON.parse(value))
  } catch {
    return
  }
}

export const secret = (value: unknown) => typeof value === 'string' && value.length > 0 && !/\s/.test(value) ? value : undefined

export function endpoint(value: unknown, loopback = false) {
  if (typeof value !== 'string') return
  try {
    const url = new URL(value)
    if (url.username || url.password || url.hash) return
    if (url.protocol === 'https:' || (loopback && url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname))) return url
  } catch {
    return
  }
}

export class Rejected extends Error {
  readonly status: number
  constructor(status: number) {
    super('Service rejected the request')
    this.status = status
  }
}

export async function request(url: string | URL, init: RequestInit = {}, send = fetch) {
  const response = await send(url, { ...init, signal: AbortSignal.timeout(20_000), redirect: 'error' })
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new Rejected(response.status)
  }
  return response
}

export async function bounded(response: Response) {
  const reader = response.body?.getReader()
  if (!reader) throw Error()
  const decoder = new TextDecoder()
  let size = 0
  let body = ''
  for (;;) {
    const chunk = await reader.read()
    if (chunk.done) return body + decoder.decode()
    size += chunk.value.length
    if (size > 4_000_000) {
      await reader.cancel().catch(() => {})
      throw Error()
    }
    body += decoder.decode(chunk.value, { stream: true })
  }
}

export async function json(url: string | URL, init?: RequestInit, send?: typeof fetch): Promise<unknown> {
  return JSON.parse(await bounded(await request(url, init, send)))
}

export function bearer(token: string, body?: unknown): RequestInit {
  return {
    headers: { Authorization: 'Bearer ' + token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
  }
}

export function object(value: unknown) {
  const found = record(value)
  if (!found) throw Error()
  return found
}

export function rows(value: unknown): Data[] {
  if (!Array.isArray(value)) throw Error()
  return value.map(object)
}
