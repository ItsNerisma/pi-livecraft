import { useEffect, useMemo, useRef, useState } from 'react'
import type { RecentSession } from '../../../shared/types.ts'
import type { WorkspaceGroup } from './workspace-groups.ts'

export interface SessionTrail {
  paths: string[]
  index: number
}

/** Only consume a Back/Forward request once the destination has actually opened. */
export function recordVisit(trail: SessionTrail, path: string, destination?: number): SessionTrail {
  if (!path || trail.paths[trail.index] === path) return trail
  if (destination !== undefined && trail.paths[destination] === path) {
    return { paths: trail.paths, index: destination }
  }
  const paths = [...trail.paths.slice(0, trail.index + 1), path].slice(-50)
  return { paths, index: paths.length - 1 }
}

/** Resolve against current rows, never stale copies of a file's ownership or location. */
export function trailTarget(
  trail: SessionTrail,
  direction: -1 | 1,
  rows: Map<string, RecentSession>,
) {
  for (
    let index = trail.index + direction;
    index >= 0 && index < trail.paths.length;
    index += direction
  ) {
    const path = trail.paths[index]
    const row = rows.get(path)
    if (row && path !== trail.paths[trail.index]) return { index, row }
  }
}

export function useSessionTrail(
  path: string,
  groups: WorkspaceGroup[],
  open: (row: RecentSession) => Promise<void>,
) {
  const [trail, setTrail] = useState<SessionTrail>({ paths: [], index: -1 })
  const pending = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!path) return
    const destination = pending.current
    pending.current = undefined
    setTrail((current) => recordVisit(current, path, destination))
  }, [path])

  return useMemo(() => {
    const rows = new Map(
      groups.flatMap(group => group.sessions.map(row => [row.sessionPath, row] as const)),
    )
    const back = trailTarget(trail, -1, rows)
    const forward = trailTarget(trail, 1, rows)
    return {
      back,
      forward,
      move(direction: -1 | 1) {
        const target = direction === -1 ? back : forward
        if (!target) return
        pending.current = target.index
        return open(target.row)
      },
    }
  }, [groups, open, trail])
}
