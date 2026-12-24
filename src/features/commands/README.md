# Commands

The command registry is the shared source for the palette, global keyboard handling, and editable shortcuts. `App.tsx` supplies execution and availability because commands act on cross-cutting state.

Open the palette with `Alt+K` or the button next to Settings. Type to filter, use the arrow keys to move between available actions and Enter to run one. `Alt+I` focuses the composer; `Alt+2` opens the thinking selector. Old preferences that assigned both to `Alt+2` move focus to `Alt+I` unless that key was already taken. The agent picker appears only when the selected Pi session advertises `/agent`.

The palette also opens [session search, activity and workspace layouts](/src/features/workspace/README.md#finding-and-revisiting-sessions), the [usage comparison](/src/features/usage/README.md) and a performance report. The report takes a single reading of the browser's resource buffer and current session counts. It lists response sizes and average request durations, not process memory or CPU usage. It never includes URLs, prompts or session IDs.

## Adding a command

Follow the [step-by-step guide](/docs/HOW-TO-PALETTE-COMMAND.md). Return here for the registry rules below.

Sidebar widgets are the exception to step 1: adding their identity to `rightWidgetDefinitions` automatically creates an `open-widget-*` command. It appears in the palette and Settings without a separate registration. Add custom availability in `App.tsx` only when the widget itself is conditional.

Read the [right sidebar guide](/src/features/right-sidebar/README.md) only when adding or rendering a widget.
