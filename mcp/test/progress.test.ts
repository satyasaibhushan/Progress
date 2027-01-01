import assert from 'node:assert/strict'
import test from 'node:test'
import { read } from '#neon'

test('missing Neon configuration returns unavailable without invoking SQL', async () => {
  const result = await read([], () => ({}), () => undefined, async () => {
    assert.fail('Unexpected database call')
  })
  assert.equal(result.available, false)
})

test('a failed read says so without repeating the error', async () => {
  const result = await read([], () => ({}), () => ({ uri: 'postgres://fixture.example.test/db', owner: 'fixture-owner' }), async () => {
    throw Error('fixture-private-detail')
  })
  assert.deepEqual(result, { available: false, reason: 'progress read failed' })
})
