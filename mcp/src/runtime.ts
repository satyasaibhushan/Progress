import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util'
import { z } from 'zod'
import manifest from '../tool.json' with { type: 'json' }

export type Data = Record<string, unknown>
export const unavailable = (reason: string) => ({ available: false as const, reason })
export function available(): { available: true }
export function available<T extends Data>(data: T): T & { available: true }
export function available(data: Data = {}) {
  return { ...data, available: true as const }
}
export const record = (value: unknown): Data | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Data : undefined
// A bare `node --test` must not reach live services either.
export const isTest = () => process.env.MCP_TEST === '1' || process.env.KAIRA_TEST === '1' || process.env.NODE_TEST_CONTEXT !== undefined
export const toolName = manifest.name
export const text = (max = 200) => z.string().trim().min(1).max(max)
export const limit = z.number().int().min(1).max(100).optional()
export const instant = z.number().int().positive().max(8_640_000_000_000_000)
export const day = z.iso.date()

type Operation = {
  description: string
  schema: z.ZodObject
  run: (input: unknown) => Promise<Data | undefined>
}
export type Operations = Record<string, Operation>

export function operation<T extends z.ZodRawShape>(
  description: string,
  shape: T,
  run: (input: z.output<z.ZodObject<T>>) => Promise<Data> | Data,
): Operation {
  const schema = z.strictObject(shape)
  return {
    description, schema,
    async run(input) {
      const parsed = schema.safeParse(input)
      if (!parsed.success) return undefined
      if (isTest()) return unavailable('Live access is disabled in test mode')
      try {
        return await run(parsed.data)
      } catch {
        return unavailable('Operation failed')
      }
    },
  }
}

const specs: Record<string, { tier: number }> = manifest.ops
function tools(operations: Operations) {
  return Object.entries(operations).map(([name, op]) => {
    const readOnlyHint = specs[name].tier === 0
    return {
      name, description: op.description,
      inputSchema: z.toJSONSchema(op.schema, { target: 'draft-7', io: 'input' }),
      annotations: { readOnlyHint, destructiveHint: false, openWorldHint: name !== 'health' },
    }
  })
}

async function jsonInput() {
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk)
    length += bytes.length
    if (length > 2_000_000) throw Error()
    chunks.push(bytes)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
}

export async function cli(operations: Operations, argv = process.argv.slice(2)) {
  const print = (value: unknown) => process.stdout.write(JSON.stringify(value) + '\n')
  const [name, ...args] = argv[0] === '--json' ? argv.slice(1) : argv
  if (name === '--help' || name === undefined) {
    print({ commands: tools(operations) })
    return
  }
  const op = Object.hasOwn(operations, name) ? operations[name] : undefined
  if (!op) {
    print(unavailable('Unknown command. Use --help for the command list.'))
    process.exitCode = 2
    return
  }
  let result: Data | undefined
  try {
    const options: ParseArgsOptionsConfig = { json: { type: 'boolean' }, input: { type: 'string' } }
    const keys = Object.keys(op.schema.shape)
    const flags = new Map(keys.map((key) => [key.replace(/[A-Z]/g, (char) => '-' + char.toLowerCase()), key]))
    for (const flag of [...keys, ...flags.keys()]) options[flag] = { type: 'string' }
    const { values } = parseArgs({ args, options })
    const { json: _, input: stdin, ...provided } = values
    if (stdin !== undefined) {
      if (stdin !== '-' || Object.keys(provided).length) throw Error()
      result = await op.run(await jsonInput())
    } else {
      const schema = z.toJSONSchema(op.schema, { target: 'draft-7', io: 'input' })
      const input: Data = Object.create(null)
      for (const [flag, value] of Object.entries(provided)) {
        const key = flags.get(flag) ?? flag
        if (Object.hasOwn(input, key)) throw Error()
        const property = record(record(schema.properties)?.[key])
        const convert = property?.type === 'number' || property?.type === 'integer' ||
          property?.type === 'boolean' || property?.type === 'object' || property?.type === 'array'
        input[key] = convert && typeof value === 'string' ? JSON.parse(value) : value
      }
      result = await op.run(input)
    }
  } catch {
    // Flag values and input can contain private data.
  }
  print(result ?? unavailable('Invalid arguments. Use --help for accepted flags.'))
  if (!result) process.exitCode = 2
}

const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
type RequestId = string | number | null
const reply = (id: RequestId, result: Data) => ({ jsonrpc: '2.0', id, result })
const fault = (id: RequestId, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } })

export async function serve(operations: Operations, argv = process.argv.slice(2)) {
  const [mode = '--read-only', only] = argv
  const allowed = mode === '--only' && argv.length === 2 && only && Object.hasOwn(specs, only) && specs[only].tier > 0
    ? Object.fromEntries(Object.entries(operations).filter(([name]) => name === only))
    : argv.length <= 1 && mode === '--read-only'
      ? Object.fromEntries(Object.entries(operations).filter(([name]) => specs[name].tier === 0))
      : undefined
  if (!allowed) {
    process.stderr.write('Use --read-only or --only with a write operation.\n')
    process.exitCode = 2
    return
  }
  let protocol: string | undefined
  let ready = false

  async function handle(line: string) {
    let message: Data | undefined
    try {
      message = record(JSON.parse(line))
    } catch {
      return fault(null, -32700, 'Parse error')
    }
    const id = message?.id
    if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string' ||
      (id !== undefined && typeof id !== 'string' && typeof id !== 'number')) {
      return fault(null, -32600, 'Invalid request')
    }
    if (id === undefined) {
      if (protocol && message.method === 'notifications/initialized') ready = true
      return
    }
    const params = record(message.params)
    switch (message.method) {
      case 'initialize':
        if (typeof params?.protocolVersion !== 'string') return fault(id, -32602, 'Invalid protocol version')
        if (protocol) return fault(id, -32600, 'Server already initialized')
        protocol = versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0]
        return reply(id, { protocolVersion: protocol, capabilities: { tools: {} }, serverInfo: { name: manifest.name, version: '0.1.0' } })
      case 'ping':
        return reply(id, {})
      case 'tools/list':
        return ready ? reply(id, { tools: tools(allowed ?? {}) }) : fault(id, -32002, 'Server not initialized')
      case 'tools/call': {
        if (!ready || !allowed) return fault(id, -32002, 'Server not initialized')
        const name = params?.name
        const op = typeof name === 'string' && Object.hasOwn(allowed, name) ? allowed[name] : undefined
        if (!op) return fault(id, -32602, 'Unknown tool')
        const result = await op.run(params?.arguments === undefined ? {} : params.arguments)
        if (!result) return fault(id, -32602, 'Invalid tool arguments')
        return reply(id, {
          content: [{ type: 'text', text: JSON.stringify(result) }],
          ...(protocol && protocol >= '2025-06-18' && { structuredContent: result }),
          ...(result.available === false && { isError: true }),
        })
      }
      default:
        return fault(id, -32601, 'Method not found')
    }
  }

  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false })
  for await (const line of lines) {
    if (!line.trim()) continue
    const result = await handle(line)
    if (result && !process.stdout.write(JSON.stringify(result) + '\n')) await once(process.stdout, 'drain')
  }
}
