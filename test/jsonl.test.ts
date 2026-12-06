import assert from 'node:assert/strict'
import test from 'node:test'
import { JsonLineDecoder, MAX_SESSION_RECORD_SIZE } from '../server/jsonl.ts'

test('decodes session records larger than the default JSONL limit', () => {
  const values: unknown[] = []
  const decoder = new JsonLineDecoder((value) => values.push(value), MAX_SESSION_RECORD_SIZE)
  const payload = 'x'.repeat(5 * 1024 * 1024)

  decoder.push(`${JSON.stringify({ payload })}\n`)

  assert.equal(values.length, 1)
  assert.equal((values[0] as { payload: string }).payload.length, payload.length)
})

test('reassembles records split across byte chunks and multibyte characters', () => {
  const values: unknown[] = []
  const decoder = new JsonLineDecoder((value) => values.push(value))
  const bytes = Buffer.from(
    `${JSON.stringify({ text: 'déjà vu — ok' })}\r\n\n${JSON.stringify({ tail: true })}`,
  )

  for (let offset = 0; offset < bytes.length; offset += 3) {
    decoder.push(bytes.subarray(offset, offset + 3))
  }
  decoder.end()

  assert.deepEqual(values, [{ text: 'déjà vu — ok' }, { tail: true }])
})

test('rejects a record that exceeds its limit before or after a newline', () => {
  assert.throws(() => new JsonLineDecoder(() => undefined, 4).push('12345'), /exceeds/)
  assert.throws(() => new JsonLineDecoder(() => undefined, 4).push('123456789\n'), /exceeds/)
})
