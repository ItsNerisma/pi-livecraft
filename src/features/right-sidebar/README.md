# Right sidebar

The right sidebar keeps workspace tools close without mixing their behavior. `RightSidebar.tsx` renders the "Workspace tools" accordion, its collapsed rail, footer actions, and accessible resizing; `App.tsx` owns the open sections and width because they affect the whole layout.

## Adding a widget

Follow the [step-by-step guide](/docs/HOW-TO-WIDGET.md). Return here for the sidebar-specific contracts below.

Each widget automatically receives an **Open…** palette command and an assignable shortcut via `rightWidgetDefinitions`. Rendering remains explicit: do not introduce a component registry.

Sections render in a fixed order; each toggle expands or collapses its content, and opening a section puts it first in `openWidgets`. A section's content mounts only while it is open. When no section is open on desktop, the sidebar collapses to a rail that keeps the section toggles and footer actions; the mobile drawer always shows labels.

Width is stored in `pi-livecraft.right-sidebar-width` and stays between 240 and 720 px. `pi-livecraft.right-sidebar-widget` stores the first open section (or `none`); reloading reopens only that section, and without a stored preference the default opens Git, Tasks, and Quotas. Legacy `pi-livecraft.git-sidebar-width` and `pi-livecraft.git-sidebar-collapsed` keys are read only as migration fallbacks.

Panel contracts: [Git](/src/features/git/README.md), [quotas](/src/features/quotas/README.md), [todo](/src/features/todo/README.md), and [session analysis](/src/features/session-analysis/README.md). The footer actions from `railActions` — Open folder and [Terminal](/src/features/terminal/README.md) — are immediate actions rather than panels. Registry and width behavior are covered by `test/shortcuts.test.ts` and `test/git-sidebar.test.ts`.
