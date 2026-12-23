import assert from 'node:assert/strict'
import test from 'node:test'
import { startupReport } from '../src/features/notifications/startup-timing.ts'

function entry(path: string, startTime: number, responseStart: number, responseEnd: number) {
  return {
    name: `https://private.example${path}`,
    startTime,
    responseStart,
    responseEnd,
    workerStart: 0,
    encodedBodySize: 0,
  }
}

test('startup report separates overlapping downloads, paint and snapshot commit without exposing URLs', () => {
  const report = startupReport(
    entry('/?diagnostic=1', 0, 20, 35),
    [
      entry('/assets/runtime.js', 35, 40, 100),
      { ...entry('/assets/index.js', 36, 90, 20_000), workerStart: 37, encodedBodySize: 1025 },
      entry('/assets/index.css', 37, 45, 70),
      entry('/assets/lazy.js', 21_000, 22_000, 23_000),
      entry('/api/sessions/sensitive-id/snapshot?token=private', 20_200, 39_800, 40_000),
      entry('/api/sessions/next/snapshot', 42_000, 42_050, 42_060),
    ],
    20_150,
    20_100,
    40_100,
  )
  assert.match(report, /JS \(SW\) : 36 ms → 90 ms → 20000 ms · 2 Kio/)
  assert.match(report, /CSS : 37 ms → 45 ms → 70 ms/)
  assert.match(report, /Premier contenu : 20150 ms/)
  assert.match(report, /Conversation : 20200 ms → 39800 ms → 40000 ms/)
  assert.match(report, /Conversation prête : 40100 ms/)
  assert.doesNotMatch(report, /private|sensitive-id|token|lazy|42060/)
})

test('missing paint and incomplete conversation do not look like instant results', () => {
  const report = startupReport(
    undefined,
    [entry('/api/sessions', 15, 0, 60)],
    undefined,
    12,
    undefined,
  )
  assert.match(report, /Actives : 15 ms → — → 60 ms/)
  assert.match(report, /Conversation prête : —/)
  assert.doesNotMatch(report, /Premier contenu|NaN|undefined/)
})
