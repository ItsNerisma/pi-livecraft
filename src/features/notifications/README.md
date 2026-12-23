# Notifications

`ToastStack` renders application notices and errors. `App.tsx` owns notification state
because backend connectivity, sessions, commands, and multiple features all publish messages.
Features report failures through callbacks such as `onError`; they do not create a parallel global
notification store.

Each toast has a stable id, a `notice` or `error` kind, a message, and an optional session identity.
`App.tsx` filters visibility for the selected session and coordinates dismissal timing.
`ToastStack` owns only accessible rendering: notices use status semantics, errors use alert
semantics, and every item remains explicitly dismissible.

The mobile update notice has a **Reload** action and no timeout. `mobile-update.ts` watches the
service worker only on the mobile build. An update replaces the previous offer; accepting it asks
the waiting worker to activate and reloads only the window that accepted.

Keep notification state and cross-feature policy in `App.tsx`. Keep presentation and colocated
styles in this directory.

## Temporary startup diagnostic

Open `/?diagnostic=1` in the same browser profile to see timings relative to navigation start. The JS and CSS rows show the last initial asset of each kind to finish. `SW` means the browser consulted a service worker, not necessarily a cache hit. Sizes are encoded body sizes, not network traffic. The first contentful paint appears only when the browser reports it. Conversation readiness means React committed the selected session with its snapshot; it does not include the loading overlay fade.

The report reads the local performance timeline without making requests or storing data. **Copier** copies only the displayed labels, times and sizes. Remove the query parameter to disable it.

## Tab attention

`tab-attention.ts` owns the browser-tab completion badge: a red dot composited onto the current
favicon, the way Discord marks unread tabs. `App.tsx` keeps the badge up while an unseen completion
exists (`unseenCompletion`), from two sources: an unopened completion tracked by
`completedSessionIds`, and `hiddenSessionCompleted`, which covers the session already on screen
settling while nobody watched the tab.

The sidebar stays the single rule for the first source: `hasUnseenCompletion` reuses the `complete`
branch of `sessionIndicator`, so the session on screen is never marked, whatever a restored marker
still names, and completions of sessions that no longer exist are ignored. The badge therefore
cannot disagree with the sidebar, and it clears on the next render after that session is opened.
`hiddenSessionCompleted` is a display-only flag, so it is cleared the moment the tab is watched
again: `visibilitychange` and window `focus` re-check `tabUnwatched()`, the flag re-checks itself
immediately when it is set, and any `pointerdown`/`keydown` ends it. No event is trusted on its own,
so a settle processed just as the tab regains focus cannot leave the badge stuck.

The base icon follows the active theme: `setBaseFavicon` receives the `data:` URL built by
`theme-favicon.ts` from the palette accent and its contrast colour, and `App.tsx` plus the Settings
theme preview call it on every theme change. While the badge is up a new base recomposes it, so a
live theme change keeps the marker visible and restoring brings back the right icon. Keeping the
badge on a canvas instead of shipping a second icon file keeps one source of truth: the module
rasterises the recorded base favicon, draws the badge in its bottom-right corner, and hands the
result back as a `data:` URL. Only the most recent composition is cached, keyed by base href and
ring colour. A write counter prevents a slower composition from overwriting a newer one.

The badge ring uses `--on-accent` so the dot stays readable on saturated accents, which fill the
themed icon. `public/favicon.svg` remains the pre-JavaScript fallback and declares `width`/`height`
so browsers rasterise it at its intrinsic size in the canvas.

The marker is deliberately non-intrusive: it never requests the browser notification permission and
never shows a system notification. The document title stays untouched, so the tab keeps its plain
name; only the favicon changes.

Focused tests: `hasUnseenCompletion` is covered in `test/session-indicator.test.ts`; the favicon URL
is covered in `test/themes.test.ts`. The module itself only touches icon links and visibility APIs.
