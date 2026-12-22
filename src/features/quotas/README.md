# Provider quotas widget

The quotas widget gives a quick answer to a practical question: how much of the current provider allowance is left? The rail shows a compact percentage for the provider used by the selected model, while the panel keeps every connected provider available for comparison.

## What it shows

- Anthropic Claude, OpenAI Codex, and OpenCode Go five-hour and seven-day windows, with the remaining percentage and reset time; OpenCode Go adds its monthly window;
- GitHub Copilot usage categories, with used and total values plus reset times when available;
- the section matching the provider of the model used in the current session, marked `Current model` and tinted so the relevant allowance stands out while the order stays stable;
- only providers Pi can read: the subscription providers need an OAuth credential, OpenCode Go needs an API key with a Go plan, and anything else stays hidden;
- when the reading was last updated;
- a stale marker when the latest refresh failed but an older valid reading is still available;
- provider errors without hiding valid data from the other provider.

The widget never invents a missing limit or treats absent data as zero. An open Pi session is required to request a fresh reading. The last valid snapshot can remain visible while stale, which is more useful than replacing known data with an empty panel.

## Refresh behavior

When the selected session's snapshot identifies a supported provider, Livecraft requests a reading even if the widget is closed. Session changes, reconnects, and completed turns share the 30-second automatic refresh limit. A recent provider reading is reused across sessions.

The refresh button asks Pi for a new provider report and remains disabled while that request is running. The backend deduplicates concurrent refreshes and restores cached readings after its own restart.

Claude and OpenCode Go report through metered endpoints that tolerate few requests, so the extension keeps each of those readings for three minutes. A refused request leaves that reading marked stale instead of clearing it.

For the rail summary, Claude, Codex, and OpenCode Go prefer their five-hour window. Copilot uses the first quota category returned by its provider report. A stale rail value carries an additional warning marker.

## Ownership and data flow

`App.tsx` owns the shared quota snapshot. `QuotaWidget` renders it, and `quota-display.ts` derives the compact rail value for the active provider.

Requests travel through `src/api.ts` and the [quotas backend capability](/server/features/quotas/README.md). Pi Livecraft's quota extension publishes a validated, versioned (v2) status payload through Pi rather than reading provider state directly from the browser.

Focused coverage: `test/quotas.test.ts`.
