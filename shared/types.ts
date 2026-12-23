export type JsonObject = Record<string, unknown>

export interface SessionSummary {
  id: string
  cwd: string
  name: string
  sessionPath?: string
  activeAgent?: string
  status: 'starting' | 'idle' | 'running' | 'exited'
  pendingUi: JsonObject[]
}

export interface RecentSession {
  id: string
  cwd: string
  name: string
  sessionPath: string
  parentSessionPath?: string
  /** The newest entry still expects work, which is how a delegated session reports progress. */
  pendingWork?: boolean
  updatedAt: number
}

export interface DirectoryEntry {
  name: string
  path: string
}

export interface DirectoryListing {
  path: string
  parentPath: string | null
  directories: DirectoryEntry[]
}

/** Result of asking the host for a folder through its native dialog. */
export interface DirectoryPickResult {
  /** Canonical directory chosen by the user, or null when they cancelled. */
  path: string | null
  /** Set when the host offers no native dialog, so the interface falls back to typed input. */
  unavailable?: boolean
}

export interface GitFileChange {
  path: string
  status: 'added' | 'deleted' | 'modified' | 'renamed'
  additions: number | null
  deletions: number | null
}

export interface GitCommit {
  hash: string
  subject: string
  files: GitFileChange[]
}

export interface GitSnapshot {
  repository: boolean
  root: string | null
  branch: string | null
  files: GitFileChange[]
  ahead: number
  commits: GitCommit[]
}

export interface GitActionResult {
  committed: boolean
  pushed: boolean
  pushError?: string
}

export interface GitPushResult {
  pushed: boolean
  pushError?: string
}

export interface GitResetResult {
  hash: string
}

export interface GitRevertResult {
  hash: string
}

export interface GitFileDiff {
  path: string
  diff: string
}

export interface WorkspaceFile {
  path: string
  content: string
}

export interface TodoSessionLink {
  id: string
  name: string
  sessionPath: string
  /** Workspace directory, omitted only by links saved before multi-workspace navigation. */
  cwd?: string
}

export interface TodoItem {
  id: string
  text: string
  completed: boolean
  session?: TodoSessionLink
}

export interface ManagerRuntimeIdentity {
  instanceId: string
  startedAt: string
  runtimeRevision: string | null
  supervised: boolean
}

export type ManagerRuntimeState =
  | 'checking'
  | 'current'
  | 'stale'
  | 'restarting'
  | 'disconnected'
  | 'unknown'

export interface ManagerRuntimeStatus {
  state: ManagerRuntimeState
  canRestart: boolean
  error?: string
}

export interface ManagerRequest {
  id: string
  action:
    | 'list'
    | 'create'
    | 'open'
    | 'close'
    | 'reload'
    | 'rename'
    | 'command'
    | 'improve_prompt'
    | 'run_prompt'
    | 'status'
    | 'restart'
  sessionId?: string
  cwd?: string
  name?: string
  sessionPath?: string
  command?: JsonObject
  prompt?: string
  systemPrompt?: string
  thinkingLevel?: string
  model?: { provider: string; modelId: string }
  extensions?: string[]
  tools?: string[]
  includeContextFiles?: boolean
  direction?: string
}

export interface ManagerResponse {
  kind: 'response'
  id: string
  ok: boolean
  data?: unknown
  error?: string
}

export interface ManagerEvent {
  kind: 'event'
  event:
    | 'session_created'
    | 'session_exited'
    | 'session_reassigned'
    | 'manager_connected'
    | 'manager_disconnected'
    | 'manager_status'
    | 'pi'
  sessionId: string
  data?: unknown
  sequence?: number
}

export type ManagerMessage = ManagerResponse | ManagerEvent

export interface SessionStats {
  cost?: number
  userMessages?: number
  assistantMessages?: number
  toolCalls?: number
  toolResults?: number
  totalMessages?: number
  tokens?: {
    input?: number
    output?: number
    cacheRead?: number
    cacheWrite?: number
    total?: number
  }
  contextUsage?: {
    tokens?: number | null
    contextWindow?: number | null
    percent?: number | null
  }
}

export interface PromptTemplate {
  name: string
  content: string
  description?: string
}

export interface ConversationMessage extends JsonObject {
  role?: unknown
  forkEntryId?: string
  /** A large tool result has only a preview; the count describes the complete text. */
  deferredOutputLength?: number
}

/** Model, thinking level, and agent a session ran with, as recorded in its file. */
export interface SessionTranscriptMeta {
  agent?: string
  provider?: string
  model?: string
  thinkingLevel?: string
}

export interface SessionTranscript {
  sessionPath: string
  updatedAt: number
  meta: SessionTranscriptMeta
  messages: ConversationMessage[]
}

/** Goal state pi-goal persisted on the active branch; completed or cleared goals are absent. */
export interface SessionGoal {
  objective: string
  status: 'active' | 'paused' | 'budget_limited'
}

export interface SessionSnapshot {
  state: JsonObject | null
  messages: ConversationMessage[]
  goal: SessionGoal | null
  models: JsonObject[]
  commands: JsonObject[]
  promptTemplates: PromptTemplate[]
  stats: SessionStats | null
  liveEvents: Array<{ data: JsonObject; sequence: number }>
}

/** History indexes are absolute within the validated active branch. End is exclusive. */
export interface HistoryPage {
  start: number
  messages: ConversationMessage[]
}

/** Opt-in HTTP snapshot. The client already holds the first `retainedMessages` messages. */
export interface SessionSnapshotUpdate
  extends Pick<SessionSnapshot, 'state' | 'stats' | 'liveEvents' | 'messages' | 'goal'>
{
  revision: string
  retainedMessages: number
  /** On a windowed reset, earlier slots carry index metadata, not renderable messages. */
  historyStart?: number
  /** Null only when all three lists match the revision supplied by the client. */
  catalog: Pick<SessionSnapshot, 'models' | 'commands' | 'promptTemplates'> | null
}

/** Rate-limit window reported as remaining allowance, shared by percent-based providers. */
export interface RateWindow {
  period: '5h' | '7d' | 'month'
  remainingPercent: number
  resetsAt?: number
}

export interface CopilotQuotaWindow {
  name: string
  used: number
  limit: number
  resetsAt?: number
}

export interface QuotaProviderSnapshot<T> {
  data: T[]
  updatedAt?: number
  stale: boolean
  /** Absent until Pi reports whether the provider holds a subscription credential. */
  connected?: boolean
  error?: string
}

export interface QuotaSnapshot {
  claude: QuotaProviderSnapshot<RateWindow>
  opencode: QuotaProviderSnapshot<RateWindow>
  openai: QuotaProviderSnapshot<RateWindow>
  copilot: QuotaProviderSnapshot<CopilotQuotaWindow>
  refreshing: boolean
  sessionRequired: boolean
}

/** Provider reading plus whether Pi holds a subscription credential for it. */
export type QuotaProviderReport<T> =
  | { connected: true; ok: true; data: T[] }
  | { connected: true; ok: false; error: string }
  | { connected: false }

export interface QuotaReport {
  protocol: 'pi-livecraft.quotas'
  version: 2
  refreshedAt: number
  claude: QuotaProviderReport<RateWindow>
  opencode: QuotaProviderReport<RateWindow>
  openai: QuotaProviderReport<RateWindow>
  copilot: QuotaProviderReport<CopilotQuotaWindow>
}
