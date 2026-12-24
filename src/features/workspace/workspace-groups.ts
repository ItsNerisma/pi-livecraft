import type { RecentSession, SessionSummary } from '../../../shared/types.ts'
import {
  defaultExpandedWorkspaceSectionCount,
  visibleWorkspaceSessionCount,
} from './workspace-sidebar.ts'

/** One collapsible workspace section of the session sidebar. */
export interface WorkspaceSessionNode extends RecentSession {
  /** Delegated sessions or forks directly created from this session. */
  children: WorkspaceSessionNode[]
}

export interface WorkspaceGroup {
  /** Canonical workspace directory shared by the section's sessions. */
  path: string
  /** Folder basename, qualified by its parent when another section shares it. */
  name: string
  /** Visible session rows, most recent activity first. */
  sessions: RecentSession[]
  /** Sessions arranged by their persisted parent-session paths. */
  sessionTree: WorkspaceSessionNode[]
  /** Newest row timestamp, or 0 for a workspace that has no sessions yet. */
  latestActivity: number
}

/** A section result from `filterWorkspaceGroups`. */
export interface WorkspaceGroupSearchResult extends WorkspaceGroup {
  /**
   * Whether a non-empty query matched the workspace itself or only loaded session titles.
   * Absent for an empty query, which returns every section unchanged.
   */
  matchedBy?: 'workspace' | 'session'
}

/**
 * Builds the sidebar sections from every workspace that owns a visible session,
 * plus the workspaces the user added explicitly.
 *
 * Sections are ordered by their newest session activity. Explicitly added
 * workspaces without sessions keep their insertion order after the active ones.
 */
export function workspaceGroups(
  recentSessions: readonly RecentSession[],
  sentSessions: readonly RecentSession[],
  liveSessions: readonly SessionSummary[],
  workspacePaths: readonly string[],
): WorkspaceGroup[] {
  const rows = sidebarSessionRows(recentSessions, sentSessions, liveSessions)
  const paths = uniquePaths([...workspacePaths, ...rows.map((row) => row.cwd)])
  return paths
    .map((path) => {
      const sessions = rows
        .filter((row) => row.cwd === path)
        .sort(newestActivityFirst)
      return {
        path,
        name: workspaceName(path, paths),
        sessions,
        sessionTree: buildSessionTree(sessions),
        // Unknown activity from an unpersisted live session must not reorder the sections.
        latestActivity: sessions.reduce((latest, row) => Math.max(latest, row.updatedAt), 0),
      }
    })
    .sort((left, right) => right.latestActivity - left.latestActivity)
}

/**
 * Paths a fresh browser starts with collapsed: every section except the most recent ones,
 * so an accumulated history stays scannable instead of unfolding every workspace.
 */
export function defaultCollapsedWorkspacePaths(
  groups: readonly WorkspaceGroup[],
  expandedCount: number = defaultExpandedWorkspaceSectionCount,
): ReadonlySet<string> {
  return new Set(groups.slice(expandedCount).map((group) => group.path))
}

/**
 * Sections whose name or path contains the query, or that hold a loaded session whose title
 * contains it, case-insensitively. Workspace matches keep all their sessions; session-title
 * matches keep the matching rows plus the ancestors needed to place them in the tree.
 * Workspace name prefixes rank first, then other workspace matches, then session titles;
 * an empty query keeps every section in its current order.
 */
export function filterWorkspaceGroups(
  groups: readonly WorkspaceGroup[],
  query: string,
): WorkspaceGroupSearchResult[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return [...groups]
  const matches: { group: WorkspaceGroupSearchResult; rank: number }[] = []
  for (const group of groups) {
    if (
      group.name.toLowerCase().includes(needle)
      || group.path.toLowerCase().includes(needle)
    ) {
      matches.push({ group: { ...group, matchedBy: 'workspace' }, rank: matchRank(group, needle) })
      continue
    }
    const sessionTree = filterSessionTreeByTitle(group.sessionTree, needle)
    if (sessionTree.length === 0) continue
    matches.push({
      group: {
        ...group,
        sessions: group.sessions.filter((session) => titleMatches(session.name, needle)),
        sessionTree,
        matchedBy: 'session',
      },
      rank: 2,
    })
  }
  // Sections are ordered by activity, and a stable sort keeps that order inside each rank.
  return matches.sort((left, right) => left.rank - right.rank).map(({ group }) => group)
}

/** Rendered state of one sidebar section for the current search and layout toggles. */
export interface WorkspaceSectionView {
  /** Whether the section body stays folded. */
  collapsed: boolean
  /** Whether the full root list is shown. */
  expanded: boolean
  /** Root rows visible at this step. */
  visibleSessions: WorkspaceSessionNode[]
  /** Root rows hidden behind the `Show N more` control. */
  hiddenSessionCount: number
  /** Whether folded parent rows stay open so matched descendants remain reachable. */
  revealChildren: boolean
}

/**
 * Computes the rendered section state. Workspace matches keep the user's collapse and
 * pagination state; session-title matches reveal every matching branch without writing
 * those states, so clearing the search restores the previous layout.
 */
export function workspaceSectionView(
  group: WorkspaceGroupSearchResult,
  collapsedWorkspacePaths: ReadonlySet<string>,
  expandedWorkspacePaths: ReadonlySet<string>,
): WorkspaceSectionView {
  const titleSearch = group.matchedBy === 'session'
  const collapsed = titleSearch ? false : collapsedWorkspacePaths.has(group.path)
  const expanded = titleSearch || expandedWorkspacePaths.has(group.path)
  const visibleSessions = expanded
    ? group.sessionTree
    : group.sessionTree.slice(0, visibleWorkspaceSessionCount)
  return {
    collapsed,
    expanded,
    visibleSessions,
    hiddenSessionCount: expanded
      ? 0
      : Math.max(0, group.sessionTree.length - visibleSessions.length),
    revealChildren: titleSearch,
  }
}

function matchRank(group: WorkspaceGroup, needle: string): number {
  return group.name.toLowerCase().startsWith(needle) ? 0 : 1
}

/** Keeps matching nodes and every ancestor needed to reach them. */
function filterSessionTreeByTitle(
  nodes: readonly WorkspaceSessionNode[],
  needle: string,
): WorkspaceSessionNode[] {
  const filtered: WorkspaceSessionNode[] = []
  for (const node of nodes) {
    const children = filterSessionTreeByTitle(node.children, needle)
    if (children.length > 0 || titleMatches(node.name, needle)) {
      filtered.push({ ...node, children })
    }
  }
  return filtered
}

function titleMatches(name: string, needle: string): boolean {
  return name.toLowerCase().includes(needle)
}

/**
 * Orders a sidebar view with pinned workspaces first and pinned sessions first among
 * their siblings. Each partition keeps its original relative order, and pinned children
 * stay beneath their parents. The input sections and session nodes are never mutated.
 */
export function pinWorkspaceGroups(
  groups: readonly WorkspaceGroup[],
  pinnedWorkspacePaths: ReadonlySet<string>,
  pinnedSessionPaths: ReadonlySet<string>,
): WorkspaceGroup[] {
  if (pinnedWorkspacePaths.size === 0 && pinnedSessionPaths.size === 0) return [...groups]
  const orderedGroups = stablePinnedFirst(groups, (group) => pinnedWorkspacePaths.has(group.path))
  if (pinnedSessionPaths.size === 0) return orderedGroups
  return orderedGroups.map((group) => ({
    ...group,
    sessionTree: pinSessionNodes(group.sessionTree, pinnedSessionPaths),
  }))
}

function pinSessionNodes(
  nodes: readonly WorkspaceSessionNode[],
  pinnedSessionPaths: ReadonlySet<string>,
): WorkspaceSessionNode[] {
  return stablePinnedFirst(nodes, (node) => pinnedSessionPaths.has(node.sessionPath))
    .map((node) => ({
      ...node,
      children: pinSessionNodes(node.children, pinnedSessionPaths),
    }))
}

function stablePinnedFirst<T>(items: readonly T[], isPinned: (item: T) => boolean): T[] {
  const pinned: T[] = []
  const rest: T[] = []
  for (const item of items) {
    if (isPinned(item)) pinned.push(item)
    else rest.push(item)
  }
  return [...pinned, ...rest]
}

/** Arranges sessions beneath a listed parent while retaining orphans as roots. */
function buildSessionTree(sessions: readonly RecentSession[]): WorkspaceSessionNode[] {
  const nodes = new Map<string, WorkspaceSessionNode>(
    sessions.map((session) => [session.sessionPath, { ...session, children: [] }]),
  )
  const roots: WorkspaceSessionNode[] = []

  for (const node of nodes.values()) {
    const parent = node.parentSessionPath ? nodes.get(node.parentSessionPath) : undefined
    if (!parent || createsCycle(node, parent, nodes)) {
      roots.push(node)
    } else {
      parent.children.push(node)
    }
  }

  const sortTree = (node: WorkspaceSessionNode): void => {
    node.children.sort(newestActivityFirst)
    node.children.forEach(sortTree)
  }
  roots.sort(newestActivityFirst)
  roots.forEach(sortTree)
  return roots
}

/** Whether a session path belongs to a node's subtree, the node itself included. */
export function sessionTreeContains(
  node: WorkspaceSessionNode,
  sessionPath: string,
): boolean {
  return node.sessionPath === sessionPath
    || node.children.some((child) => sessionTreeContains(child, sessionPath))
}

function createsCycle(
  node: WorkspaceSessionNode,
  parent: WorkspaceSessionNode,
  nodes: ReadonlyMap<string, WorkspaceSessionNode>,
): boolean {
  const seen = new Set<string>()
  let ancestor: WorkspaceSessionNode | undefined = parent
  while (ancestor && !seen.has(ancestor.sessionPath)) {
    if (ancestor.sessionPath === node.sessionPath) return true
    seen.add(ancestor.sessionPath)
    ancestor = ancestor.parentSessionPath
      ? nodes.get(ancestor.parentSessionPath)
      : undefined
  }
  return false
}

/**
 * Merges persisted and optimistically sent sessions, keeping a sent session
 * visible only while persistence does not return it yet.
 */
export function sidebarSessionRows(
  recentSessions: readonly RecentSession[],
  sentSessions: readonly RecentSession[] = [],
  liveSessions: readonly SessionSummary[] = [],
): RecentSession[] {
  const recentIds = new Set(recentSessions.map((session) => session.id))
  const recentPaths = new Set(recentSessions.map((session) => session.sessionPath))
  const pending = sentSessions.filter((session) =>
    !recentIds.has(session.id) && !recentPaths.has(session.sessionPath)
  )
  const visibleIds = new Set([...recentIds, ...pending.map((session) => session.id)])
  const visiblePaths = new Set([...recentPaths, ...pending.map((session) => session.sessionPath)])
  const liveRows: RecentSession[] = []
  for (const session of liveSessions) {
    if (
      !session.sessionPath
      || session.status === 'exited'
      || visibleIds.has(session.id)
      || visiblePaths.has(session.sessionPath)
    ) continue
    liveRows.push({
      id: session.id,
      cwd: session.cwd,
      name: session.name,
      sessionPath: session.sessionPath,
      // Pi summaries do not expose activity timestamps; persisted rows replace these as soon as
      // their history is available, and ordering treats the unknown timestamp as the newest.
      updatedAt: 0,
    })
    visibleIds.add(session.id)
    visiblePaths.add(session.sessionPath)
  }
  return [...pending, ...liveRows, ...recentSessions]
}

/**
 * Orders a section's rows newest first. A live session carries no activity timestamp
 * until Pi persists its history, and it is the newest row by definition: it was just
 * started, so it must stay inside the visible rows instead of unfolding the section.
 */
function newestActivityFirst(left: RecentSession, right: RecentSession): number {
  if (left.updatedAt === 0 || right.updatedAt === 0) {
    if (left.updatedAt === right.updatedAt) return 0
    return left.updatedAt === 0 ? -1 : 1
  }
  return right.updatedAt - left.updatedAt
}

/**
 * Names a workspace after its folder. When two sections share a basename, the
 * parent folder disambiguates them; a full path remains the last resort.
 */
export function workspaceName(path: string, paths: readonly string[]): string {
  const segments = pathSegments(path)
  const base = segments.at(-1) ?? path
  const sharedBase = paths.filter((candidate) => pathSegments(candidate).at(-1) === base).length > 1
  if (!sharedBase) return base
  const parent = segments.at(-2)
  if (!parent) return path
  const qualified = `${parent}/${base}`
  const qualifiedPaths = paths.filter((candidate) =>
    pathSegments(candidate).slice(-2).join('/') === qualified
  )
  return qualifiedPaths.length > 1 ? path : qualified
}

/** Splits a POSIX or Windows path into its non-empty segments. */
function pathSegments(path: string): string[] {
  return path.split(/[\\/]+/).filter((segment) => segment.length > 0)
}

function uniquePaths(paths: readonly string[]): string[] {
  const seen = new Set<string>()
  const unique: string[] = []
  for (const path of paths) {
    if (!path || seen.has(path)) continue
    seen.add(path)
    unique.push(path)
  }
  return unique
}
