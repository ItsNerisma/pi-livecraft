# Composer

Follow the [step-by-step guide](/docs/HOW-TO-COMPOSER.md) to add a button,
dropdown, or stat. Isolated draft rewrites use the same [isolated prompt](/docs/HOW-TO-RUN-ISOLATED-PROMPT.md)
mechanism; see its guide before changing that flow. Return here for the data flow and internal
state reference below.

## Data flow

`App.tsx` → props → `Composer.tsx` → `onSend()` / `onCommand()` / `onAbort()` /
`onImprovePrompt()` / `onSavePrompt()` → `src/api.ts` → backend or Pi

All data arrives through props. The Composer never calls the backend directly.

## Sub-modules

| Module | Purpose |
|---|---|
| `Composer.tsx` | Form, textarea, images, slash-commands, send/stop, assembly |
| `composer.css` | Composer layout, including the compact toolbar when the sidebars leave little room |
| `PromptQueue.tsx` | Expandable steering and follow-up previews, with edit and cancel actions for a single confirmed local text prompt |
| `ComposerAttachments.tsx` | Paperclip menu and native image picker |
| `composer-images.ts` | Resize and compress picked or pasted images (`maxComposerImages` = 4) |
| `file-reference.ts`, `useFileSuggestions.ts` | Recognize and complete `@` paths, loading only the current directory |
| `composer-dictation.ts` | Microphone recording, `pi-livecraft.dictation` preferences |
| `DictationSetupDialog.tsx` | Guided whisper.cpp setup: prerequisite checklist, copiable command, model download |
| `composer-utils.ts` | Label/token formatting, command detection, compact-command fallback, prompt delivery mapping, draft loading, `isObject` |
| `goal-mode.ts` | Detects the `pi-goal` `/goal` command and reads the goal it publishes from `pi-goal-event` messages |
| `GoalBanner.tsx` | Goal bar above the composer: short objective, pi-goal state, resume and clear controls |
| `prompt-title.ts` | Immediate session title, replaced later by Pi's extension title |
| `selects/ComposerSelect.tsx` | Generic Radix Select wrapper with tone-based icons |
| `selects/AgentSelect.tsx` | Agent picker — derives label from options, calls `onAgentChange` |
| `selects/ModelSelect.tsx` | Model picker — builds RPC `set_model` command from selection |
| `selects/ThinkingSelect.tsx` | Thinking level — maps level to `set_thinking_level` RPC |
| `selects/PromptSelect.tsx` | Prompt templates — previews, inserts, and saves Pi-discovered templates |
| `selects/BehaviorSelect.tsx` | Steer / Interrupt / Follow-up select, only rendered while Pi is running |
| `status-bar/ComposerStatusBar.tsx` | Layout container for session info and stats |
| `status-bar/SessionInfo.tsx` | Session name, cwd, active status dot |
| `status-bar/SessionStats.tsx` | Cost and context usage with progress bar |

## Keyboard and attachments

On coarse-pointer devices, Enter inserts a newline, even with suggestions open. Tap a
suggestion to accept it or the send button to submit. On desktop, Enter sends and
Shift+Enter inserts a newline. With suggestions open, use the arrows and Enter or Tab
to select, or Escape to dismiss.

The paperclip offers **Reference workspace file** and **Attach images**. The first inserts
`@` at the caret. Typing `@` after whitespace or at the start of the draft does the same.
`onListEntries` lists one directory relative to the session cwd via `GET /api/files/entries`.
Selecting a directory continues completion; selecting a file inserts text such as
`@src/App.tsx` or `@"my docs/guide.md"`, not the file contents. Type a leading dot to
include hidden names. The image picker shares the clipboard preview and compression flow.

## Internal state

- `message`, `images` — only the text persists to `localStorage` per session
  (`pi-livecraft.composer-draft.<sessionId>`).
- `completionCaret`, `completionIndex` — shared by slash commands and file references.
- `openSelect` — which dropdown (agent/model/thinking) is open.
- `toolsOpen` — expands the compact toolbar. Delivery mode and send/stop stay in the main row; shortcuts reveal a hidden selector before opening it.
- Goal mode delegates to the [`pi-goal`](https://github.com/Michaelliv/pi-goal) extension and stays hidden when it is not installed. The toggle arms the next message as `/goal <objective>`; the extension owns persistence, continuation, budgets, and completion. Livecraft reads the goal from the `pi-goal` state entries the extension persists on the active branch (`data.goal`), so a goal started from the Pi TUI also appears here, and a clear or completion shows immediately even when pi-goal cannot append its visible `pi-goal-event` message until a later turn. The banner shows the objective while the goal is active or paused, sends `/goal resume` or `/goal clear`, and disappears when the extension reports completion or clearing. The snapshot carries this state, so the selected conversation is re-read whenever pi-goal republishes its status bar.
- `behavior` — `steer`, `interrupt`, or `followUp`; only visible while Pi is running.
  `steer` and `followUp` travel as `streamingBehavior`; `interrupt` sends `abort`
  first, waits for Pi to become idle, then sends a plain `prompt`.
- `submitting` — prevents double-send while a command is being accepted. A `/compact`
  command is dispatched without holding it: Pi answers only when summarization ends, and the
  draft stays editable during the compaction.
- `preparingImages` — blocks send while images are being converted.
- `improving`, `improvePreset`, `suggestion` — isolated rewrite request and explicit comparison.
- `previewingPrompt`, `savedPrompts`, `promptSave`, `savingPrompt` — prompt preview and save flow.
- `dictating` — `idle`, `recording`, or `transcribing`; the microphone button and
  `submit()` share it, so sending during a recording transcribes first.

## Selects

The agent, model, thinking, and prompt dropdowns each live in `selects/` as standalone
components. `ComposerSelect` is the generic Radix Select wrapper they all use.
Each select encapsulates its own option derivation and `onValueChange` logic.
`onCommand()` sends the corresponding RPC command (`set_model`,
`set_thinking_level`) to Pi. `PromptSelect` previews and inserts templates, and saves the
current draft through `onSavePrompt()`.

## Draft persistence

Each session has one draft in `localStorage`. Drafts are cleared on successful
send and restored on failure.

Editing a queued prompt first removes it from Pi, then focuses the empty composer with the
original text and delivery mode. It never resends automatically. An existing draft blocks
editing, not cancellation. Pi's `clear_queue` clears **both** queues and returns only text,
so actions require one matching local text-only send confirmed by `queue_update`. The live
count is rechecked before clearing. This is not atomic across clients: if Pi returns unexpected
messages, their text is recovered in the draft for review.
