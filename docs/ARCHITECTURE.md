# Project architecture

Pi Livecraft separates the interface, local HTTP API, and Pi processes so that restarting the frontend or backend does not close active sessions.

```text
React browser
    │ HTTP + SSE
    ▼
server/backend.ts ─── JSON Lines over local TCP ──▶ server/manager.ts ─── Pi public RPC ──▶ pi --mode rpc
                                                        ▲
                                                        │ starts; replaces only after an accepted restart
                                             server/manager-supervisor.ts
```

## Development access

`vite.config.ts` keeps Vite on loopback. With a configured mkcert authority and one selected private IPv4 address, `server/dev/mobile-setup.ts` prepares HTTPS credentials outside the checkout. `server/dev/mobile-gateway.ts` binds a second HTTPS listener only on that address. It serves HTTP/2, with an HTTP/1.1 fallback, because browsers cap HTTP/1.1 at six connections per origin: the event stream and a few slow commands would otherwise block every other action. It checks the source subnet, host, origin and HTTP Basic credentials before forwarding `/api/` requests (including SSE) to Vite's proxy. An external navigation from an Android launcher may open only `GET /` as a top-level document, still subject to the subnet, host, origin and password checks. Cross-site API requests, frames and subresources remain blocked. HMR and dev modules stay on loopback. Never bind Vite directly to the LAN. The backend, manager and `npm start` remain local. See [phone setup](/README.md#use-your-phone-on-the-same-wi-fi).

`server/dev/mobile-assets.ts` serves an in-memory build made by `mobile-build.ts` in a production-mode worker. Frontend edits invalidate the build; the next navigation or worker update check publishes a complete replacement, retaining the previous build's hashed assets for in-flight loads. Only this build links the authenticated manifest. Its service worker caches only the emitted `/assets/` paths, never HTML or API data. Navigation always goes through authentication. A waiting worker can take over when old windows close or when a user accepts the update; only the approving window reloads.

## Frontend

`src/App.tsx` remains the cross-cutting orchestrator: it receives the SSE stream, applies effects that span features (dialogs, Git, quotas, notifications, and manager state), and connects the panels. Workspace sections and session lifecycle belong to `useWorkspaceSessions`; selected-conversation snapshots, replay, streaming, and tool execution state belong to `useConversationRuntime`. The active workspace follows the selected session, so workspace-dependent features always read the directory of what is on screen. Area-specific logic and rendering live in `src/features/`:

- `composer/` — input, commands, and image preparation;
- `conversation/` — history, activity, usage, and tool calls;
- `dialogs/` — extension questionnaires and dialogs;
- `git/` — Git widget state and diffs;
- `manager/` — persistent runtime update and restart notice;
- `right-sidebar/` — integrated widgets, rail actions, collapse state, and resizing;
- `workspace/` — workspace sections, folder selection, and recent sessions.

Use the [`src/features/` map](/src/features/README.md) to locate frontend ownership. Features with non-obvious contracts add a short README beside their code rather than expanding this system overview.

`src/api.ts` is the frontend's only HTTP and SSE boundary. It owns request encoding, error conversion, manager-event parsing and validation, and the `EventSource` subscription. Native retry handles transient errors; a terminal `CLOSED` stream gets a new subscription. On mobile, foregrounding the app or coming back online replaces even a seemingly open stream. The first manager event after a gap resynchronizes the session list and selected snapshot. On initial page load the workspace and conversation hooks already started those reads. A component does not communicate directly with the manager or a Pi process.

`src/App.css` orders the stylesheets. Global and responsive rules live in `src/styles/`; feature-specific rules are colocated with their feature.

## Backend and manager

`server/backend.ts` exposes the web API, validates HTTP requests, serves the build, and broadcasts SSE events. `server/event-clients.ts` owns SSE client registration and drops a client whose unsent response backlog exceeds 4 MiB; the browser's native `EventSource` reconnects after the advertised `retry: 500` and resynchronizes from snapshots. Domain behavior for folder picking, Git, quotas, terminal launching, and todos lives in `server/features/`; route definitions remain in the backend. Other neighboring modules provide workspace files, recent sessions, and system integrations.

`server/manager.ts` is the sole owner of `pi --mode rpc` processes. `server/pi-process.ts` starts them with the extensions from `pi-extensions/`, while `server/manager-client.ts` carries backend requests over local JSON Lines. Keeping this ownership outside the backend preserves Pi sessions across backend restarts.

`server/manager-supervisor.ts` starts the manager with the SHA-256 revision of the files declared in `server/manager-runtime-files.json`. It never replaces the manager because files changed or because it crashed: replacement happens only when the manager accepts a restart request and exits with the reserved code. After a crash, the supervisor stays alive and the backend reports the outage.

`server/manager-runtime-monitor.ts` runs in the backend. It compares the running revision with the current declared files, emits `manager_status` through SSE, and coordinates the guarded restart. The manager reconciles live Pi state and rejects the restart while work is active; the monitor rejects concurrent restart requests. Once accepted, the manager closes its Pi children before the supervisor starts the replacement; closed idle sessions remain available in history. The focused [manager lifecycle guide](/docs/MANAGER-LIFECYCLE.md) documents this contract and its validation.

## Shared contracts

`shared/` contains types and protocols exchanged between layers. HTTP, SSE, manager, and RPC formats are observable contracts: an internal move must not change them implicitly.

### Incremental session snapshots

`GET /api/sessions/:id/snapshot` still returns a complete `SessionSnapshot` without a request header. The browser opts into `SessionSnapshotUpdate` with `X-Livecraft-Snapshot: initial`, then echoes the opaque `revision` of its last accepted snapshot for that session. Responses are not HTTP-cacheable.

The backend checks the SHA-256 digest of the requested prefix against the current branch, including fork permissions. On a match, `retainedMessages` is the prefix length and `messages` contains only the suffix. Otherwise `retainedMessages: 0` replaces the client's history. A separate digest covers models, commands and prompt templates: `catalog: null` reuses the previous lists. State, goal, stats and replay events are always fresh. The backend keeps no per-tab history and still requests the complete entries from Pi.

With `X-Livecraft-History: window`, a replacement snapshot returns a lightweight index before `historyStart` and the most recent render batch after it. Large tool results carry previews. Without that opt-in, the existing full-message protocol is unchanged. The digest always covers the original messages, not the previews.

`GET /api/sessions/:id/history?start=N&end=M` requests the half-open range `[N, M)` with the snapshot revision in `X-Livecraft-Snapshot`. `&output=full` requests one complete tool result. The backend rechecks the active branch and rejects a stale or out-of-range page with 409. Appends keep earlier pages valid.

`server/http-encoding.ts` streams large snapshots, history pages, transcripts and recent-session lists through gzip when the browser accepts it. Small updates and the SSE stream stay uncompressed. The browser decodes the response before `src/api.ts` reconstructs the full snapshot and the runtime applies it. A backend that ignores the header continues to work through its full response.

### Incremental session transcripts

`GET /api/sessions/transcript?path=...` still returns a complete `SessionTranscript` without a request header. The follow pane opts into `SessionTranscriptUpdate` with `X-Livecraft-Transcript: initial`, then echoes the opaque `revision` from its last response. Responses are not HTTP-cacheable.

The revision binds the backend run, the canonical session path, the file's device and inode, the message count, a SHA-256 digest of the serialized messages, and a digest of `updatedAt` and `meta`. When the echoed revision matches the current transcript, the backend answers `204` with no body: it neither rebuilds nor serializes the messages. A matching prefix digest returns only the suffix after `retainedMessages` with fresh `sessionPath`, `updatedAt`, `meta`, and `revision`. A changed branch, rewritten or rotated file, malformed or stale revision, or restarted backend returns `retainedMessages: 0` with the complete transcript. The backend keeps no per-client transcript state, bounds its parsed-file caches, and hashes messages with the snapshot protocol.

`src/api.ts` rebuilds the full transcript from `retainedMessages` and `messages`, keeping retained message objects and their references. A backend that ignores the header returns a full transcript, which `getSessionTranscript` accepts unchanged. The follow hook passes an `AbortSignal` so switching sessions or unmounting cancels the read, and keeps the 500 ms poll after the file grew and the 3 s poll otherwise.

## Main flows

1. The frontend calls a function from `src/api.ts`.
2. `server/backend.ts` validates the request and handles local capabilities directly, or forwards it to the manager.
3. The manager creates, reopens, or commands the relevant Pi process.
4. Pi events travel back to the backend and then to the browser through SSE.
5. `App` updates cross-cutting state and delegates rendering to the relevant feature.

## Where to make a change

- New contextual message or tool call action: compose it in `DefaultMessageCard` or `ToolCallCard` and reuse the conversation action styles; follow [`HOW-TO-CONVERSATION-ACTION.md`](/docs/HOW-TO-CONVERSATION-ACTION.md).
- New tool presentation: `src/features/conversation/tool-call-presentations/<tool>.ts`, register in `index.ts`, then its focused test.
- New conversation or composer behavior: the relevant feature, without growing `App` when the state is not cross-cutting.
- New palette command, widget command, or shortcut: read [`../src/features/commands/README.md`](/src/features/commands/README.md).
- New preference or persisted UI state: read [`../src/features/settings/README.md`](/src/features/settings/README.md).
- New right widget: read [`../src/features/right-sidebar/README.md`](/src/features/right-sidebar/README.md).
- Existing local capability: its module under `server/features/`, after reading [`../server/features/README.md`](/server/features/README.md).
- New local route: `server/backend.ts`, then `src/api.ts` if the frontend uses it.
- Manager or Pi process behavior: `server/manager.ts` or `server/pi-process.ts`; keep `server/manager-runtime-files.json` aligned with runtime imports.
- Manager supervision or restart protocol: `server/manager-supervisor.ts` and `server/manager-runtime-monitor.ts`, after explicit approval because this changes the interruption boundary.
