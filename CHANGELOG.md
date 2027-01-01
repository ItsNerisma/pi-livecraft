# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- Keep phone actions responsive while several slow commands are pending, by serving the mobile gateway over HTTP/2.
- Release backend connections when an event stream closes, instead of leaking one per reload or reconnection over HTTPS.

## [2.0.0] - 2026-12-30

### Added

#### Find your work

- Group sessions by folder in collapsible workspace sections. Start a session with the native folder picker, type a path or use `+` on an existing section.
- Pin workspaces and sessions, filter the sidebar by folder, path or session title, and see when each session last changed.
- Press `Alt+P` to search recent sessions. **Also search messages** looks through up to 30 recent transcripts for a matching prompt or reply.
- Retrace your visits with `Alt+Shift+Left` and `Alt+Shift+Right`, or move between siblings with `Alt+Left` and `Alt+Right`.
- Save a conversation view and widget layout for each workspace, or forget the override to use your defaults again.
- Open **View session activity and pending questions** from the palette to see who needs an answer, who finished and who's still working.
- Spot unseen completions from a red dot on the themed browser tab icon.
- Follow delegated sessions read-only under their parent. See the agent, model, thinking level and live activity without starting another Pi process.
- Reload an idle live session from its context menu to pick up changed Pi code and resume the same history.

#### Give Pi instructions

- Dictate prompts with local Whisper. The microphone and Dictation settings guide you through setup, with optional model-assisted cleanup.
- Type `@` to complete a workspace file path. Pick images from disk as well as pasting them.
- Star favorite models and distinguish models with the same name across providers.
- Interrupt a turn to deliver a correction immediately, or preview a queued steer or follow-up. Edit or cancel a single confirmed text-only prompt sent from this browser.
- Track timed plan steps above the composer. Finished plans move into the conversation. Pi gets a reminder when a plan stalls.
- With [pi-goal](https://github.com/Michaelliv/pi-goal) installed, start an objective from the composer, check its state, resume it or clear it.

#### Read and review a session

- Hover over marks in the conversation rail to preview earlier prompts and click to jump back. Switch sessions while reading older messages and return to the same spot when the message still matches.
- Use focus mode to hide side panels, or choose between messages only, tool headers and expanded results in the conversation header.
- Zoom Mermaid diagrams inline. Read delegated results as Markdown and inspect syntax-highlighted edit diffs.
- Review a completed answer's Bash block and working directory before running it. The output goes into the session so Pi can respond.
- See the local time and duration of each turn, running tool output line counts and color warnings as context fills up.
- Open **Review** in Session analysis to retrace files read or modified, commands and failures by request. Jump to the original tool call or recorded diff.
- Compare two requests for changes in scope, cost, duration and tool use.
- Analyze up to 30 recent sessions on demand by project, model and time period. Compare two sessions or forks side by side. Totals skip identifiable inherited responses and flag missing measurements.
- Expand syntax-highlighted working tree and unpushed commit diffs inline in Git. Browse local commits even without a remote reference.
- Check Claude and OpenCode Go usage alongside Codex and Copilot. Quotas hide unconnected providers and highlight the current one.

#### Take it with you

- Open Livecraft over authenticated HTTPS on the same private network, with an optional terminal QR code. Dictate from the phone while Whisper and Pi run on the computer.
- Install Livecraft on Android, choose when to reload an update and reconnect after sleep or network changes. On mobile, Enter inserts a newline and scrolling up dismisses the keyboard.
- Inspect startup timings with `/?diagnostic=1`. On desktop or mobile, **View performance report** in the palette shows session counts, response sizes and average request durations.
- **Upgrade note:** with a configured mkcert authority, `npm run dev` can start the mobile gateway automatically. Set `PI_LIVECRAFT_LAN_IP=off` before launching for desktop-only use. See [phone setup](https://github.com/ItsNerisma/pi-livecraft/blob/2.0.0/docs/MOBILE.md).

### Changed

- Redesigned the conversation, composer and workspaces. Detailed view opens tool results by default with internal scrolling. Compaction summaries start collapsed.
- Git, todos, quotas, terminal and prompt templates follow the selected session's workspace. The sidebar replaces the old main workspace, `Other workspaces` and `Alt+D` picker with **New session**.
- Press `Alt+I` to focus the composer. `Alt+2` now belongs to the thinking selector. Existing custom shortcuts take priority over new defaults.
- Live and recent sessions load independently. Idle Pi processes can shut down automatically and sessions resume from history.
- Large conversations open progressively. Older messages and full tool results load on demand, streamed Markdown reuses unchanged blocks and history refreshes transfer only verified changes when possible.

### Fixed

- Keep typing during compaction, reconcile queued prompts when Pi delivers them and keep session titles through long history refreshes.
- Keep tool previews visible until results arrive, restore image previews in `read` and preserve completed edit diffs in detailed view.
- Keep todo links attached to the right workspace and limit memory held by stalled event streams.

### Coming from 1.0.0?

The bullets above cover 2.0.0. Two earlier releases also added:

- **1.1.0:** native Windows support, session rename and close, a collapsible sidebar, activity sorting and indicators for attached Pi processes.
- **1.1.0:** faster session switching with process reuse, cached Markdown and support for larger histories.
- **1.2.0:** a global `pi-livecraft` launcher, conversation forks with editable prompts and one-click code block copying.
- **1.2.0:** live tool previews as arguments arrive, tool durations, highlighted read ranges and file-type icons in Git and tool calls.

## [1.2.0] - 2026-08-12

### Added

- Copy assistant code blocks to the clipboard with a single click.
- Launch Pi Livecraft from any directory with the global `pi-livecraft` command.
- Fork conversations from user messages and edit the returned prompt before continuing.
- Show partially generated tool calls with inferred built-in names such as `ask_user_question`, streamed scalar arguments and file paths, and a lowercase fallback label.
- Display semantic file-type icons in the Git widget and after tool-call paths.

### Changed

- Highlight tool call names with the app accent color for better readability.
- Display tool call durations in conversation cards.
- Give Git commit file lists the available width while keeping their actions accessible.
- Highlight read ranges with the app accent color.

### Fixed

- Assemble live assistant RPC deltas so streaming replies display as complete, coherent text.
- Show assistant output before blocking questions, instead of hiding it behind the prompt.
- Preserve queued steering when switching sessions.
- Avoid conflicts with Pi's existing `ask_user_question` tool.
- Display Pi error notifications as errors instead of notices.
- Automatically dismiss error notifications after five seconds.
- Open files outside the current working directory from conversation actions.

## [1.1.0] - 2026-08-05

### Added

- Run Pi Livecraft natively on Windows, including process launching, home-path resolution, terminal and directory completion.
- Manage sessions directly from the sidebar: rename them or close running Pi sessions without losing persisted history; the next nearby active session is selected automatically.
- Reclaim sidebar space by collapsing the sessions panel.
- Keep changes safer with CI checks (typecheck, lint, tests) against the latest Pi version.
- See GitHub project interest at a glance with a stars badge in the README.

### Changed

- Display Bash executable names like other tools, without repeating the `bash` prefix.
- Open long conversations much faster: Pi processes are reused instead of restarted; the first three sessions in each workspace keep their own process, and only a process idle for more than three minutes is reassigned afterward. Bursts can temporarily create additional processes.
- Browse conversations faster with cached Markdown rendering and lighter previews.
- Find recent work faster: sessions are sorted by latest activity, with active and ended states clearly distinguished in the sidebar.
- Understand session state at a glance: the sidebar now marks idle sessions that still have an attached Pi process; spacing, alignment and ended-session styling are also clearer.

### Fixed

- Avoid startup race failures: requests now wait briefly for the manager to connect.
- Open long conversations reliably: session histories up to 64 MiB no longer hit the default JSONL record limit.

## [1.0.0] - 2026-08-01

### Added

- Initial release.
