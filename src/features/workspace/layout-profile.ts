import { isObject } from '../../../shared/is-object.ts'
import type { ConversationView } from '../conversation/conversation-view.ts'
import { isRightWidget, type RightWidget } from '../right-sidebar/right-sidebar.ts'

export interface LayoutProfile {
  view: ConversationView
  widgets: RightWidget[]
}

interface LayoutStorage {
  getItem(key: string): string | null | undefined
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

const layoutKey = (path: string) => `pi-livecraft.workspace-layout:${path}`

/** A saved layout is a snapshot, not an instruction to keep overwriting it as the user browses. */
export function readLayout(storage: LayoutStorage, path: string): LayoutProfile | undefined {
  if (!path) return
  try {
    const value: unknown = JSON.parse(storage.getItem(layoutKey(path)) ?? 'null')
    if (!isObject(value)) return
    const { view, widgets } = value
    if (view !== 'simple' && view !== 'detailed' && view !== 'semi-detailed') return
    if (!Array.isArray(widgets) || !widgets.every(isRightWidget)) return
    return { view, widgets: [...new Set(widgets)] }
  } catch {
    return
  }
}

export function saveLayout(storage: LayoutStorage, path: string, layout?: LayoutProfile) {
  if (layout) storage.setItem(layoutKey(path), JSON.stringify(layout))
  else storage.removeItem(layoutKey(path))
}
