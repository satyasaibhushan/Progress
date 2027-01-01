import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import manifest from '../tool.json' with { type: 'json' }
import { config, credential, grantPath } from '#access'

const specs: Record<string, { tier: number }> = manifest.ops
const root = new URL('../src/', import.meta.url)
const hello = [
  { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
  { jsonrpc: '2.0', method: 'notifications/initialized' },
  { jsonrpc: '2.0', id: 2, method: 'tools/list' },
]
const call = (name: string, args: object, id: number) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })

function run(file: string, args: string[], input = '') {
  const child = spawnSync(process.execPath, [new URL(file, root).pathname, ...args], {
    input, encoding: 'utf8', timeout: 5000, env: { PATH: process.env.PATH, NODE_ENV: 'test', MCP_TEST: '1' },
  })
  assert.ifError(child.error)
  assert.equal(child.stderr, '')
  return child
}
function rpc(args: string[], ...calls: object[]) {
  const child = run('mcp.ts', args, [...hello, ...calls].map((body) => JSON.stringify(body)).join('\n') + '\n')
  assert.equal(child.status, 0)
  return child.stdout.trim().split('\n').map((line) => JSON.parse(line))
}

test('test mode refuses a private file before reading it', async (t) => {
  const root = await mkdtemp('/var/tmp/mcp-fixture-')
  t.after(() => rm(root, { force: true, recursive: true }))
  const dir = join(root, '.config', manifest.name)
  await mkdir(dir, { recursive: true })
  const file = join(dir, 'sample.json')
  await writeFile(file, JSON.stringify({ token: 'fictional-fixture' }), { mode: 0o600 })
  assert.equal(credential('sample.json', file), undefined)
  assert.equal(config('sample.json', file), undefined)
})

test('a grant in the older shared directory is found until the tool has its own', async (t) => {
  const home = await mkdtemp('/var/tmp/mcp-fixture-')
  t.after(() => rm(home, { force: true, recursive: true }))
  const own = join(home, '.config', manifest.name, 'sample.json')
  const shared = join(home, '.config', 'kaira', 'sample.json')
  assert.equal(grantPath('sample.json', home), own)
  for (const file of [shared, own]) {
    await mkdir(join(file, '..'), { recursive: true })
    await writeFile(file, '{}', { mode: 0o600 })
    assert.equal(grantPath('sample.json', home), file)
  }
})

test('CLI accepts --json in either position and hides invalid arguments', () => {
  const a = run('cli.ts', ['--json', 'health'])
  const b = run('cli.ts', ['health', '--json'])
  assert.equal(a.status, 0)
  assert.equal(b.status, 0)
  assert.equal(a.stdout, b.stdout)
  assert.equal(JSON.parse(a.stdout).available, false)
  const bad = run('cli.ts', ['health', '--unexpected', 'fictional-fixture'])
  assert.equal(bad.status, 2)
  assert.equal(bad.stdout.includes('fictional-fixture'), false)
  assert.equal(JSON.parse(bad.stdout).available, false)
})

test('stdio lists exact read operations and handles health and invalid calls', () => {
  const writes = Object.keys(specs).filter((name) => specs[name].tier > 0)
  const [init, list, health, invalid, forbidden] = rpc([],
    call('health', {}, 3), call('health', { extra: 'untrusted' }, 4), call(writes[0] ?? 'constructor', {}, 5),
  )
  assert.equal(init.result.serverInfo.name, manifest.name)
  assert.deepEqual(list.result.tools.map((tool: { name: string }) => tool.name).sort(),
    Object.keys(specs).filter((name) => specs[name].tier === 0).sort())
  assert.equal(health.result.structuredContent.available, false)
  assert.equal(invalid.error.code, -32602)
  assert.equal(forbidden.error.code, -32602)
})

for (const [name, spec] of Object.entries(specs)) {
  if (spec.tier === 0) continue
  test('stdio isolates ' + name + ' in its own write process', () => {
    const [, list, forbidden] = rpc(['--only', name], call('health', {}, 3))
    assert.equal(list.result.tools.length, 1)
    assert.equal(list.result.tools[0].name, name)
    assert.equal(list.result.tools[0].annotations.readOnlyHint, false)
    assert.equal(forbidden.error.code, -32602)
  })
}
