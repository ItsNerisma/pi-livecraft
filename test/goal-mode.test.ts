import assert from 'node:assert/strict'
import test from 'node:test'
import { goalCommandAvailable, goalSummary } from '../src/features/composer/goal-mode.ts'

test('detects the pi-goal command among session commands', () => {
  assert.equal(goalCommandAvailable([{ name: 'goal' }, { name: 'agent' }]), true)
  assert.equal(goalCommandAvailable([{ name: 'agent' }]), false)
  assert.equal(goalCommandAvailable([]), false)
})

test('collapses the objective onto one short banner line', () => {
  assert.equal(goalSummary('  Ship   the\nfeature  '), 'Ship the feature')
  const long = goalSummary('x'.repeat(400))
  assert.equal(long.length, 158)
  assert.ok(long.endsWith('…'))
})
