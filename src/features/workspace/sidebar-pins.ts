/** localStorage keys for sidebar pins; values are JSON arrays of stable paths. */
export const pinnedWorkspacesKey = 'pi-livecraft.pinned-workspaces'
export const pinnedSessionsKey = 'pi-livecraft.pinned-sessions'
/** Stored identifiers stay bounded so malformed or accumulated storage cannot grow forever. */
export const maxPinnedWorkspaces = 50
export const maxPinnedSessions = 200
export const maxPinnedIdLength = 4096

/** Minimal storage surface used by pin persistence, satisfied by `window.localStorage`. */
export interface PinStorage {
  getItem(key: string): string | null
  removeItem(key: string): void
  setItem(key: string, value: string): void
}

/** Returns the browser store, or null when the browser denies storage access. */
export function sidebarPinStorage(): PinStorage | null {
  try {
    return (globalThis as { localStorage?: PinStorage }).localStorage ?? null
  } catch {
    return null
  }
}

/** Reads a bounded set of unique pin identifiers; malformed storage yields an empty set. */
export function readPinnedIds(
  storage: PinStorage | null,
  key: string,
  max: number,
): ReadonlySet<string> {
  if (!storage) return new Set()
  try {
    const stored = storage.getItem(key)
    if (!stored) return new Set()
    const parsed: unknown = JSON.parse(stored)
    if (!Array.isArray(parsed)) return new Set()
    return boundedIdSet(parsed, max)
  } catch {
    return new Set()
  }
}

/** Writes the most recent bounded identifiers, removing the key when the set is empty. */
export function writePinnedIds(
  storage: PinStorage | null,
  key: string,
  ids: ReadonlySet<string>,
  max: number,
): void {
  if (!storage) return
  try {
    const bounded = [...boundedIdSet(ids, max)]
    if (bounded.length === 0) storage.removeItem(key)
    else storage.setItem(key, JSON.stringify(bounded))
  } catch {
    // localStorage may be unavailable
  }
}

/** Adds or removes one identifier; older pins drop first once the set reaches its bound. */
export function togglePinnedId(
  ids: ReadonlySet<string>,
  id: string,
  max: number,
): ReadonlySet<string> {
  if (!isPinnedId(id)) return ids
  if (ids.has(id)) {
    const next = new Set(ids)
    next.delete(id)
    return next
  }
  return boundedIdSet([...ids, id], max)
}

function boundedIdSet(values: Iterable<unknown>, max: number): ReadonlySet<string> {
  const limit = Math.max(0, Math.floor(max))
  if (limit === 0) return new Set()
  const unique: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    if (!isPinnedId(value) || seen.has(value)) continue
    seen.add(value)
    unique.push(value)
  }
  return new Set(unique.slice(-limit))
}

function isPinnedId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxPinnedIdLength
}
