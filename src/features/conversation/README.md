# Conversation

`useConversationRuntime` owns state for the selected Pi conversation: snapshots, streamed messages, steering and follow-up queues, activity, tool execution updates, observed durations, event sequences, replay of snapshot `liveEvents`, and the committed plan read from `update_plan` results (see [plan](/src/features/plan/README.md)). It rejects stale snapshot responses. `conversation-stream.ts` applies each event in order and publishes message deltas, tool arguments and partial output together at most once per 16 ms window. Message and tool boundaries flush immediately. `LiveConversation` subscribes directly, so text updates do not redraw the application shell. Session analysis subscribes only while open and ignores partial output and unfinished argument strings until the structured tool data changes.

Live assistant answers paint their first Markdown chunk immediately and throttle later updates to about 33 ms. The active thinking block streams as plain text with line breaks. It switches to Markdown when the next content part arrives or the message settles. History Markdown remains eagerly parsed for mounted batches.

For [incremental snapshots](/docs/ARCHITECTURE.md#incremental-session-snapshots), the runtime keeps only the selected session's last accepted snapshot as a base. `src/api.ts` preserves unchanged message and model references so refreshing session stats does not rebuild the thread or model picker.

The thread indexes each history by user text and assistant timestamp. It compares assistant content only for possible matches, including messages without timestamps, and never caches the serialized content. Stream updates reconcile live messages against this index and materialize only the mounted history range. The runtime replays snapshot events without storing the replay buffer in React state. Matched, settled live messages share their payload with history and retain their React keys. Once the snapshot contains both a tool call and its result, the runtime releases the completed live execution, including partial output.

Queued steering and follow-up prompts are not part of the transcript until Pi delivers them. `App.tsx` renders `PromptQueue.tsx` from the composer feature in the composer context above `<Composer>`, where it shows expandable previews labeled `Waiting to steer` or `After this turn`; `Conversation` no longer renders pending prompts. Each newly appended user message replaces one matching placeholder in the same snapshot update, even if another refresh is pending. Earlier messages with the same text do not count.

Intermediate message and tool completions share a 400 ms window before refreshing the snapshot. Explicit refreshes, reconnects and turn completion supersede that timer. The stream still displays completed content immediately. Switching sessions aborts an in-flight snapshot read for the previous session.

A missed `agent_settled` (backend or manager down for a moment) would otherwise keep the turn stuck as running, so snapshots fetched after the newest applied agent event also reconcile that turn from Pi's state; `agent-turn.ts` reads and gates that adoption.

`App.tsx` keeps only cross-feature Pi effects such as session status, dialogs, Git refreshes, quotas, and notifications. Live and replayed events pass through that orchestration before reaching the runtime so their ordering and sequence deduplication remain consistent.

Pure protocol, reconciliation, and display rules stay separate:

- `tool-protocol.ts` interprets tool calls and execution updates;
- `message-reconciliation.ts` merges history with live messages;
- `message-display.ts` identifies protocol content visible in the thread and extracts its text;
- `tool-presentation.ts` and `tool-call-presentations/` describe tool-specific display;
- `event-sequence.ts` accepts new sequence numbers and rejects duplicates;
- `live-flush-scheduler.ts` coalesces streamed assistant-state updates every 16 ms;
- `agent-turn.ts` reads Pi's reported session activity and gates adopting it from a snapshot.

Presentation follows the same ownership boundaries:

- `Conversation.tsx` assembles the thread and owns scrolling and navigation, including completed plan panels immediately after their final `update_plan` call; on touch devices, scrolling upward dismisses the keyboard by blurring a focused text field;
- `ConversationHeader.tsx` renders the desktop header outside the scrolling transcript: project and session titles, the conversation view selector, the focus-mode toggle, and the Show/Hide workspace tools button (hidden in focus mode);
- `conversation-view.ts` defines the conversation views, their labels, and their descriptions;
- `UserMessageRail.tsx` renders the gutter navigator for user prompts;
- `MessageCard.tsx` renders protocol messages and defines `RequestSummary`, the expandable per-request usage footer that groups turns between user prompts and shows the turn range, tool count, duration, cost, cache/output counters, and local `hh:mm:ss` clock time; `Conversation.tsx` renders it at the end of settled requests;
- `ActivityIndicator.tsx` renders the current Pi activity;
- `Markdown.tsx` owns Markdown and front matter rendering;
- `MermaidBlock.tsx` renders fenced Mermaid diagrams;
- `ToolCallCard.tsx` owns tool state, actions, and expansion;
- `ToolCallOutput.tsx` renders file previews and expanded output;
- `ToolCallEditDiff.tsx` renders edit diffs.

Styles are split by the same surfaces: `conversation.css` for the shell, viewport, and empty/loading states, `messages.css`, `tool-call.css`, `conversation-actions.css`, `user-message-rail.css`, `activity.css`, and `conversation-motion.css`. Composer slash-command styles remain in `composer.css`.

Conversation views are simplified (messages only), semi-detailed (tool headers only; expanded calls show their full output with the existing scroll limits), or detailed (results open by default, with internal scrolling). `App.tsx` owns the selected view and persists it in `pi-livecraft.conversation-view`, reading the legacy `pi-livecraft.detailed-view` preference as a fallback. `ConversationHeader.tsx` presents the selector on desktop; the mobile navigation bar cycles the view.

## History rendering

The first live snapshot and the mounted thread use the same boundary (`shared/history-window.ts`): 50 recent messages, extended to a nearby user turn when possible. Older slots carry the metadata for the user rail, session analysis, usage, plans and navigation. These slots must not be rendered as complete messages. Read-only transcripts still use their full messages.

`useHistoryWindow` fills missing slots before a prepend or jump. Scrolling near the top fetches one batch and anchors the viewport immediately before mounting it. A jump loads the missing range from its target forward. Returning to the bottom cancels a pending prepend. Loaded pages survive incremental appends because the first message retains its identity; a replacement branch or a session switch invalidates them.

Large tool results (over 4096 serialized characters, except `update_plan`) arrive as plain text previews with the original output length. In detailed view, a card fetches its full result when it comes within 800 px of the viewport. Until Pi's numbered diff arrives, a successful `edit` shows the replacements from the call arguments. In semi-detailed view, opening a card fetches its result on demand. A failed fetch leaves the preview available for manual retry. The full response is reused for that thread.

When a reader leaves a session with automatic scrolling paused, `reading-position.ts` keeps the first visible message's index, role, timestamp and offset in memory for up to 30 sessions. Returning to the same session restores that anchor if it still matches, loading older history if necessary. Explicit navigation takes priority. Returning to the bottom forgets the anchor.

## Read-only follow view

`SessionTranscriptPane.tsx` shows a delegated session without starting Pi. A delegated session is written by the process that started it, so opening a second client on the same file would share it; `useSessionTranscript.ts` instead polls `GET /api/sessions/transcript` while the pane is visible: every 500 ms after the file grew, every 3 s while it is stable, and not at all while the tab is hidden. The [incremental transcript protocol](/docs/ARCHITECTURE.md#incremental-session-transcripts) skips unchanged responses and reuses a verified prefix after appends. Switching away aborts the pending read. The backend replays the JSONL like Pi does — `activeSessionMessages` with the leaf recorded by the file, ignoring a half-written trailing record — and caches the result until the append-only file changes size or modification time. The pane feeds those messages to the same `Conversation` renderer with no live stream, executions, steering, or fork actions. The banner reports the last write and offers an explicit `Open session` action that starts Pi for real. It also names the agent and the provider/model and thinking level the run used: Pi records the last two in the child file, while the agent comes from the delegating session's `delegate` result, or from that call itself while it has no result yet and its task matches the child's first prompt.

## User message rail

`UserMessageRail.tsx` renders marks in the thread gutter, one per user prompt. Hovering previews the prompt text and its send time through the shared `Tooltip`; clicking scrolls the thread back to that message and highlights it.

`user-message-anchors.ts` derives history marks once per snapshot and appends unmatched live prompts, so prompts that only carry attachments are labelled instead of dropped. History prompts are addressed by their rendered index (`[data-message-index]`); prompts Pi has not reported yet stay addressable by streamed key (`[data-message-key]`). Both paths reuse the navigation that session-analysis targets already use, which mounts missing history, suspends auto-scroll, and resumes it only when the user returns to the bottom.

The rail renders as soon as the thread holds a user prompt, and stays hidden below 900px, where the message column no longer leaves a gutter.

## Tool call presentations

Tool calls are composed by `ToolCallCard` in `src/features/conversation/ToolCallCard.tsx`; previews and expanded results live in `ToolCallOutput.tsx`. The presentation is selected by `toolCallPresentation()` in `src/features/conversation/tool-presentation.ts`.

The tool name uses the theme accent, or the error colour when the call failed, while its arguments stay muted. By default, the tool header exposes its full title on hover. Once the call is resolved, its status displays the character counts of its serialized JSON arguments (`↘`) and raw text output (`↗`); these values remain available to hover and screen readers. While the call runs, the same status counts the output lines received so far (`↗`). The streamed arguments stay visible until the first nonempty output or the final result replaces them. Edit diffs use the shared `CodeLines` renderer, so the edited file's language colors the rows while changed words stay emphasized. In detailed view, click the heading or output to switch between the full result and its preview. Expanded results, including edit diffs, scroll inside the card above 540 px (380 px for Markdown). Code and text previews show four lines. HTML, SVG, Markdown and CSV previews show a sandboxed iframe, an image, rendered Markdown and a bounded table respectively. Opening the preview shows the file source. When `read` returns a PNG, JPEG, GIF, or WebP attachment, both the preview and expanded card show the image Pi returned, not a fresh read from disk. The expanded card also shows Pi's accompanying text. A `delegate` result with usable text is rendered as Markdown instead of raw text, both in the collapsed preview and when expanded, while errors, empty output, and non-text results keep the raw `<pre>` rendering.

Follow the [step-by-step guide](/docs/HOW-TO-TOOL-PRESENTATION.md) before adding a presentation. Add one only when a tool genuinely provides information that is easier to understand in another form.

## Markdown and diagrams

`Markdown.tsx` renders through React-Markdown with GFM. Assistant messages, `delegate` Markdown results, and Markdown file previews share accent colours for headings, bold text, and list markers; reasoning blocks inside assistant messages stay muted. During streaming, `streaming-markdown.ts` separates independent blocks at blank lines so unchanged blocks skip parsing. Lists, indented continuations and fenced code stay together. Documents with reference definitions or ambiguous HTML stay in one piece. The final message always renders as a single document.

Syntax highlighting waits until the block leaves the active tail or the message ends. Fenced blocks are highlighted only for the languages the shared `CodeHighlighter` registers; every other block stays plain text.

A block tagged `mermaid` is replaced by `MermaidBlock.tsx`, which loads Mermaid on first use and renders SVG. A streaming message keeps the fence as plain code and parses it only once the message is complete, so half-written sources never reach Mermaid. Afterwards the plain code block stays visible while the library loads and replaces the diagram whenever Mermaid rejects the source, so a malformed diagram never costs the reader its text; error rendering is suppressed, so a rejected source cannot paint Mermaid's error diagram into the page.

Every diagram family disables Mermaid's `useMaxWidth`, which keeps its natural width instead of a 300px fallback: wide diagrams scroll horizontally instead of being squashed, and the zoom of 25 % steps up to 300 % scales every family. The block's hover actions also copy the source, and the percentage resets the zoom. Colours come from `conversation-actions.css` rather than Mermaid theme variables, which reject CSS variables because Mermaid derives palettes with khroma; the overrides cover flowchart nodes, clusters, edges, labels, and actor lines, and other diagram types keep Mermaid's neutral palette.

## Contextual conversation actions

Messages and tool calls expose contextual actions through explicit composition rather than a registry. `DefaultMessageCard` in `MessageCard.tsx` owns actions on ordinary messages; `ToolCallCard.tsx` owns actions on tool calls. Both reuse the `.conversation-actions` styles in `conversation-actions.css`, which reveal actions on hover or keyboard focus and keep them visible on touch devices. Unknown custom messages rendered by `DefaultCustomMessage` do not currently expose this surface.

Action components are implementations, not the extension contract. `CopyButton.tsx` uses the browser Clipboard API, while `OpenFileButton.tsx` delegates to the local backend so the operating system can launch the file. Both report failures through `onError` and expose accessible labels through the shared `Tooltip` component.

- Text messages expose one copy action when `visibleText()` returns content.
- Completed assistant answers offer **Run Bash** next to Copy on closed `bash`, `sh`, and `shell` fences. The confirmation shows the whole script and the session directory. Reasoning, tool previews, user messages, and read-only transcripts never offer execution.
- `runConversationBash` sends Pi's `bash` RPC to the original session. The thread shows a pending tool card, then the `bashExecution` entry from the snapshot, even for silent commands. Pi includes that entry on the next model request, so the browser sends a short continuation prompt after success or a nonzero exit, but not after cancellation or an RPC failure. The prompt does not duplicate terminal output.
- Forkable user messages expose an action that starts a Pi fork before that prompt, refreshes the
  active branch, and places Pi's returned prompt text in the composer for editing.
- Tool calls always expose their serialized input (`↘`) and expose raw output (`↗`) once a result exists, including error results.
- Successful `read`, `write`, and `edit` calls expose an action that resolves relative paths from the session working directory and opens the resulting file, including absolute targets outside it.
- Pending calls have no output or file action. Directional markers distinguish copy actions without visible button text.

Follow the [conversation action guide](/docs/HOW-TO-CONVERSATION-ACTION.md) to add another action. Keep actions icon-only, keyboard-accessible, colocated with their owning content, and explicit in the relevant renderer. Do not introduce a registry unless actions need genuinely dynamic selection.
