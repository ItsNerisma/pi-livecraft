# Session usage

`UsageDialog` is a compact modal that aggregates assistant usage across the recent sessions supplied by its parent. It is mounted only while open and receives `{ sessions: readonly RecentSession[], onClose: () => void }`.

The dialog reads nothing until the user activates **Analyze recent sessions**. It scans at most the 30 most recent unique session paths with two concurrent readers through `getSessionTranscript` in `src/api.ts`. Closing the dialog aborts both reads and restores focus. Late responses are ignored. Per-session failures are recorded and the scan continues with the remaining sessions.

## What is aggregated

- Each transcript is reduced to chronological assistant responses (provider, model, timestamp, Pi usage, `durationMs`, and tool-call IDs/count), then discarded. The returned report contains counters and session metadata only: no messages, tool arguments, or text.
- Cost comes from `usage.cost.total`. Cache miss, cache read, cache write, and output come from `usage.input`, `usage.cacheRead`, `usage.cacheWrite`, and `usage.output`. Missing usage is excluded and reported; prices are never derived from tokens.
- Model grouping uses each assistant message's `provider/model`; messages without one appear under `Unknown model`. Projects are grouped by the recent session's `cwd`.
- Observed duration is the sum of finite assistant `durationMs` values. Responses without a measurement are reported, so partial duration is never presented as complete.
- Tool calls count `toolCall` blocks in assistant content.
- Periods are local calendar windows: **Day** starts at local midnight today, **7 days** starts at local midnight six days earlier, **30 days** starts at local midnight 29 days earlier, and **All** has no cutoff. Responses without a timestamp are excluded from windows and included in **All**. All periods are computed during one scan, so switching periods does not read transcripts again.

## Fork deduplication and comparison

Aggregate project/model totals skip an inherited assistant response when its identity is provable: either the provider response ID, or all tool-call IDs together with provider, model, and timestamp. Sessions are merged parent-first when both a parent and its descendants are in the selected set, so an inherited response is attributed to the ancestor that is present. Responses with neither identity remain counted in each branch and are reported as unidentifiable. Inactive branches inside one session file are not available through the transcript endpoint; the active branch is what is read.

The comparison section shows two selected sessions or branches for the chosen period: cost, observed duration, and tool calls. Each session uses its own active-branch totals, including inherited responses, so a fork remains comparable with its parent. Aggregate totals deduplicate the same responses when identity is provable. Cost, duration, and tool figures display `—` or `Unavailable` when no measurement exists rather than zero.

## Limits shown in the dialog

The dialog states its scope and dynamic data limits: unreadable sessions, missing usage, missing duration, undated responses, skipped fork copies, unidentifiable responses, and truncation beyond 30 unique sessions. Compaction, branch-summary, and extension `usage` entries are not represented as transcript assistant messages and therefore are not included. Each session file is read for its active branch only.

## Ownership and validation

`usage.ts` owns selection, bounded scanning, extraction, period filtering, fork deduplication, and aggregation. `usage-format.ts` owns display strings and comparison rows. `UsageDialog.tsx` owns interaction state, focus/Escape handling, and rendering; `usage.css` contains its appearance and imports from the component so bundling follows the dialog. The caller wires the component into the application and palette.

Focused tests: `test/usage-aggregation.test.ts` and `test/usage-format.test.ts`.
