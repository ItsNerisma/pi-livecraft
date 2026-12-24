import assert from 'node:assert/strict'
import test from 'node:test'
import {
  maxPinnedIdLength,
  readPinnedIds,
  togglePinnedId,
  writePinnedIds,
  type PinStorage,
} from '../src/features/workspace/sidebar-pins.ts'
import {
  clampWorkspaceSidebarWidth,
  defaultWorkspaceSidebarWidth,
  maxWorkspaceSidebarWidth,
  minWorkspaceSidebarWidth,
  readWorkspaceSidebarCollapsed,
  readWorkspaceSidebarWidth,
} from '../src/features/workspace/workspace-sidebar.ts'

test('borne et restaure la largeur de la sidebar de sessions', () => {
  assert.equal(clampWorkspaceSidebarWidth(100), minWorkspaceSidebarWidth)
  assert.equal(clampWorkspaceSidebarWidth(999), maxWorkspaceSidebarWidth)
  assert.equal(clampWorkspaceSidebarWidth(320.6), 321)
  assert.equal(readWorkspaceSidebarWidth(null), defaultWorkspaceSidebarWidth)
  assert.equal(readWorkspaceSidebarWidth('invalid'), defaultWorkspaceSidebarWidth)
  assert.equal(readWorkspaceSidebarCollapsed('true'), true)
  assert.equal(readWorkspaceSidebarCollapsed('false'), false)
  assert.equal(readWorkspaceSidebarCollapsed('invalid'), false)
})

class MemoryStorage implements PinStorage {
  values = new Map<string, string>()

  getItem(key: string): string | null {
    return this.values.get(key) ?? null
  }

  removeItem(key: string): void {
    this.values.delete(key)
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value)
  }
}

test('restores bounded unique pin identifiers and ignores malformed storage', () => {
  const storage = new MemoryStorage()
  const key = 'pins'
  storage.setItem(
    key,
    JSON.stringify([
      '/one',
      42,
      '',
      '/two',
      '/one',
      'x'.repeat(maxPinnedIdLength + 1),
      '/three',
    ]),
  )

  assert.deepEqual([...readPinnedIds(storage, key, 2)], ['/two', '/three'], 'keeps the newest')
  assert.deepEqual(readPinnedIds(storage, key, 0), new Set())
  assert.deepEqual([...readPinnedIds(storage, key, 10)], ['/one', '/two', '/three'])

  storage.setItem(key, '{not json')
  assert.deepEqual(readPinnedIds(storage, key, 10), new Set())
  storage.setItem(key, JSON.stringify({ path: '/one' }))
  assert.deepEqual(readPinnedIds(storage, key, 10), new Set())
  assert.deepEqual(readPinnedIds(storage, 'absent', 10), new Set())
  assert.deepEqual(readPinnedIds(null, key, 10), new Set())
})

test('persists pins within their bound and removes empty keys', () => {
  const storage = new MemoryStorage()

  writePinnedIds(storage, 'pins', new Set(['/one', '/two', '/three']), 2)
  assert.equal(storage.getItem('pins'), JSON.stringify(['/two', '/three']))

  writePinnedIds(storage, 'pins', new Set(), 2)
  assert.equal(storage.getItem('pins'), null)

  writePinnedIds(null, 'pins', new Set(['/one']), 2)
  assert.equal(storage.getItem('pins'), null)
})

test('toggles pin identifiers and keeps the most recent within the bound', () => {
  const added = togglePinnedId(new Set(), '/one', 2)
  assert.deepEqual([...added], ['/one'])

  const both = togglePinnedId(added, '/two', 2)
  const capped = togglePinnedId(both, '/three', 2)
  assert.deepEqual([...capped], ['/two', '/three'])
  assert.deepEqual([...togglePinnedId(capped, '/two', 2)], ['/three'])
  assert.equal(togglePinnedId(capped, '', 2), capped, 'blank identifiers are ignored')
  assert.deepEqual([...togglePinnedId(capped, 'x'.repeat(maxPinnedIdLength + 1), 2)], [
    '/two',
    '/three',
  ])
})

test('survives unavailable or throwing localStorage', () => {
  const denied: PinStorage = {
    getItem() {
      throw new Error('denied')
    },
    removeItem() {
      throw new Error('denied')
    },
    setItem() {
      throw new Error('denied')
    },
  }

  assert.deepEqual(readPinnedIds(denied, 'pins', 10), new Set())
  assert.doesNotThrow(() => writePinnedIds(denied, 'pins', new Set(['/one']), 10))
  assert.doesNotThrow(() => writePinnedIds(denied, 'pins', new Set(), 10))
})
