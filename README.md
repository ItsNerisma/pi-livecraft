<div align="center">

#  ⤿ Pi Livecraft ⤾

**Pi does the agentic stuff. Livecraft gives it a live editable React app.**

The repository is set up to be forked and changed while you use it. 

[![Built with Pi](https://img.shields.io/badge/Built%20with-Pi.dev%20❤️-6C63FF?style=flat-square&logo=terminal&logoColor=white)](https://pi.dev)
[![GitHub stars](https://img.shields.io/github/stars/ItsNerisma/pi-livecraft?style=flat-square&logo=github)](https://github.com/ItsNerisma/pi-livecraft/stargazers)
[![GitHub forks](https://img.shields.io/github/forks/ItsNerisma/pi-livecraft?style=flat-square&logo=github)](https://github.com/ItsNerisma/pi-livecraft/forks)
[![License](https://img.shields.io/github/license/ItsNerisma/pi-livecraft?style=flat-square)](LICENSE)

[Why Livecraft?](#why-livecraft) · [Quick start](#quick-start) · [What is included](#what-is-already-in-the-box) · [Make it yours](#make-it-yours) · [Docs](/docs/README.md)

</div>

<p align="center"><img src="https://github.com/user-attachments/assets/0398eb37-692c-4042-a197-942184f0235c" alt="Pi reshaping the Livecraft interface from a live session" width="960" /></p>
<p align="center"><sub>Just a silly example of live app modification</sub></p>

## Pi still does the work

Pi owns the providers, models, sessions, history, tools, commands, and extensions. It reasons, writes code, and runs tools.

Livecraft sits on top of it.

> Whatever Pi can send, Livecraft can receive. Whatever Pi can read, Livecraft can send.

You configure Pi as usual. Livecraft just calls it instead of keeping a second provider or model configuration.

## Why Livecraft?

**Pi already provides an exceptional experience in the terminal, no doubt about it.**

Sadly, a terminal can't (yet) do it all. A browser is handy for the parts that benefit from space and interactivity: graphs, small buttons, and advanced interactions (images, videos, 3D?).

For example, I embedded a **Session Analysis widget** that lets you monitor usage, token consumption, and cost in real time, as well as identify the costliest tool calls based on multiple criteria.

> "But I can do that in the terminal"

Yeah, you sure can! Now what about representing **all that data in a graph** and clicking on any point to **jump back to the corresponding turn or tool call** in the conversation so you can analyze it further?

> "Technically I can still do that in a terminal"

What about displaying fully interactive HTML pages directly in the tool result block? SVGs? Rendered Markdown? What about spawning confetti when a task ends?

> "Meh"

*Well, maybe Livecraft isn't for you then :3*

**The whole point is that** the UI lives in this repository and is hot-reloaded by Vite while all Pi sessions stay alive, so the model can change it **while** you use it. When something in the interface is annoying, the usual loop is:

1. Ask the model to change it
2. Watch it happen live
3. Use it from now on

All documentation in the project (except this README) is primarily meant to be read by agents (you can still read it, dw). Start with the [documentation index](/docs/README.md).

## Quick start

You need **Node.js 24+**, **npm**, and a configured **Pi**. Native Windows, Linux, and WSL are supported. On Windows, Pi itself requires Bash; Git for Windows is the simplest source, or configure `shellPath` in `~/.pi/agent/settings.json`. A global npm installation should expose `pi.cmd` through `PATH`; Livecraft resolves its package entry point and never sends Pi arguments through `cmd.exe`.

**[Fork the repository](https://github.com/ItsNerisma/pi-livecraft/fork)**, then run:

```bash
git clone https://github.com/YOUR-USERNAME/YOUR-REPOSITORY.git
cd YOUR-REPOSITORY

npm install
npm run dev # this allows hot reloading
```

To launch Livecraft from any directory, link this checkout once in each shell environment you use:

```bash
npm link
pi-livecraft
```

WSL/Linux and native Windows have separate global npm paths: run `npm link` from a checkout visible to each environment. The command always runs this repository's `npm run dev`.

Open the local URL printed by Vite. Without the HTTPS setup below, it is usually [http://127.0.0.1:5173](http://127.0.0.1:5173).

### Use your phone on the same Wi-Fi

Keep the computer awake and run the same `npm run dev` command. The phone records audio, and the computer runs Whisper and Pi. Browsers require a trusted HTTPS connection for microphone access.

1. Install [mkcert](https://github.com/FiloSottile/mkcert) on the computer and run `mkcert -install` once. For a terminal QR code, make `qrencode` or `qrcode-terminal` available on your PATH.
2. Run `mkcert -CAROOT` to locate the authority. Transfer **only `rootCA.pem`** to your phone over a trusted channel, install it as a CA and enable trust for it. Never transfer `rootCA-key.pem`. Trusting this CA allows it to certify any site, so protect its private key.
3. Run `npm run dev`. Open the printed mobile URL or scan its QR code. Sign in as `livecraft` with the generated password in `~/.pi-livecraft/https/password` on the computer. Anyone with access can control Pi. The QR code contains only the URL.
4. Open an existing session or type a project path. Native dialogs and terminals still open on the computer. Allow the browser to use the microphone when prompted.

With a configured mkcert authority, development HTTPS starts automatically on a single private IPv4 address and accepts authenticated clients on that subnet. Set `PI_LIVECRAFT_LAN_IP` to the computer's Wi-Fi IPv4 address if detection is ambiguous, or to `off` to stay local, especially on other networks. Missing prerequisites keep Livecraft local. The phone needs a route to the computer's port; guest Wi-Fi isolation, a firewall or WSL's virtual network can prevent this.

The development certificate is reused until renewal or an address change. Browser preferences and unsent drafts are separate for each browser, address, port and protocol. Changing from HTTP to HTTPS does not move them. Pi sessions stay on the computer.

#### Install on Android

Open the mobile HTTPS URL in Chrome, sign in, then choose **⋮ → Add to Home screen → Install**. Launch **Livecraft** from its icon. If Chrome only offers a shortcut, check that the certificate is trusted and the manifest and icons load after sign-in. Keep the same Wi-Fi address and port: the installed app points to that URL.

The phone gets a compiled interface, not the desktop hot-reload client. While the app is visible it checks for updates about once a minute and when you return. Choose **Reload** to apply an update to this window, or dismiss the notice and keep working. Desktop edits still appear immediately on the PC.

Only versioned interface files go into the service worker cache. Opening the app, loading conversations and sending prompts still require the computer. After sleep or a network change the app reconnects and reads the selected session again. Android can still discard the page under memory pressure; the Pi session keeps running on the computer.

## What is already in the box

> Everything was designed to be easily navigable, extensible, and craftable by an AI agent, so you can try ideas quickly, just like with Pi!

> These are systems already present that you can build on top of or completely replace. You can also build totally new ones. Once the fork is done, it's **YOUR Livecraft**

### Work with Pi

- **Workspace sections and parallel sessions:** start a session in any folder the host can browse, then find it again under a collapsible section named after that folder. Create, switch, reopen, and monitor Pi sessions across workspaces; running and newly completed sessions stay visible with their status

- **A Pi-native composer:** send text and images, dictate a prompt with your voice, use slash commands, stop a request, choose the models, thinking levels, and saved prompts exposed by Pi, and steer, interrupt, or queue follow-ups while Pi is working

- **Isolated prompts:** run a one-off Pi prompt from a widget, command, or anywhere really. By default it uses the cheapest available model in your Pi installation, returns one answer, and does not add anything to the active conversation

- **Extension dialogs:** handle Pi's standard select, confirm, input, and editor requests, plus structured questionnaires from Livecraft extensions

- **Livecraft-specific Pi extensions:** craft extensions meant to be loaded into Pi only when working with Livecraft, to improve your Livecraft's UX/UI.

### See what Pi is doing

- **Live conversations:** responses, activity, tool execution, usage, costs, errors, updates, notifications... I mean, everything Pi sends, Livecraft sees

- **Enhanced tool call rendering:** allow for complex (or simpler) tool call rendering. As an example, HTML, SVG, Markdown, and CSV will render directly, with the source still available and colorized with just a click

- **Contextual chat message actions:** build buttons on any tool call or session message. One example is the embedded copy input/output action available on all messages and tool call results

### Keep workspace tools nearby

- **Session analysis:** real-time usage analysis of the session. All the data is shown as interactive graphs. Click any point to jump back to the corresponding turn or tool call in the session. This one is a very good example of the potential here!

- **Todos:** add tasks before you forget them while the session is running. Morph these todos into real sessions with a single click. They are persisted per workspace (I used this feature heavily while developing Livecraft)

- **Git:** review status, diffs, changed files, and unpushed commits; commit, push, reset, or revert without leaving the conversation

- **Provider quotas:** see Anthropic Claude, OpenAI Codex, OpenCode Go, and GitHub Copilot usage windows in one panel. Providers you have not connected to Pi stay hidden

- **Terminal:** open an installed native Windows, Linux, or WSL terminal in the current workspace from the rail, palette, or a shortcut

### Shape the workbench

- **Editable color themes:** start from Light or Dark, or build from either one. An agent can do it, but save your tokens and edit the theme manually. Choose a theme, then edit its 8 source colors; everything else will be derived from them. You now have your theme

- **Command palette and editable shortcuts:** commands share one registry. Sidebar widgets get their commands automatically. Use `Alt+K` to show the command palette

- **Local preferences:** conversation display, workspace restoration, shortcuts, terminal command, panel sizes, and widget state stay in the browser

- **Flexible layout:** don't like the side panels? **** them; you can do whatever you want

- **Notifications:** routine notices disappear on their own and errors remain until dismissed. An unopened agent completion badges the browser-tab favicon with a red dot until you open that session

## Make it yours

Pi Livecraft's repository is a starting point. **Forks are expected to drift away from upstream**, and there is no requirement to keep them synchronized.

> In fact, DO update the core and do your thing. Upstream won't change except for small bug fixes. No more features!

Use it for a while. When something gets in the way, ask the model to change it and keep the result if it helps :)

Some reasonable first changes to test it:

- turn a repeated prompt or workspace command into a one-click action;
- give an important Pi tool a presentation that matches its output;
- add a right-rail widget for context you repeatedly hunt down;
- combine messages, forms, and actions into a recurring workflow;
- remove every feature you do not use;
- **add something objectively unnecessary but personally delightful**

Upstream stays conservative and mostly takes bug fixes. New workflows and product choices should live in the forks that need them.

## Where to start changing things

The list above shows what exists. The guides below show where a change belongs and which focused check covers it.

| You want to... | Start here |
| --- | --- |
| Change the composer | [Composer guide](/docs/HOW-TO-COMPOSER.md) |
| Add an action to a message or tool call | [Conversation action guide](/docs/HOW-TO-CONVERSATION-ACTION.md) |
| Give a Pi tool a custom presentation | [Tool presentation guide](/docs/HOW-TO-TOOL-PRESENTATION.md) |
| Add a palette command or shortcut | [Palette command guide](/docs/HOW-TO-PALETTE-COMMAND.md) |
| Add a setting or theme | [Settings guide](/docs/HOW-TO-SETTINGS.md) and [theme guide](/docs/HOW-TO-THEME.md) |
| Add a sidebar widget | [Widget guide](/docs/HOW-TO-WIDGET.md) and [widget contracts](/src/features/right-sidebar/README.md) |
| Present UI from a Pi extension | [Dialog contract](/src/features/dialogs/README.md) and [Pi extensions](/pi-extensions/README.md) |
| Send another command to Pi | [Pi RPC guide](/docs/HOW-TO-TALK-TO-PI.md) |
| Run a prompt without touching the session | [Isolated prompt guide](/docs/HOW-TO-RUN-ISOLATED-PROMPT.md) |
| Understand how the browser, local services, and Pi connect | [Architecture guide](/docs/ARCHITECTURE.md) |

The [documentation index](/docs/README.md) links the feature contracts, backend capabilities, widgets, and focused checks behind each surface.

## For my technical folks, briefly

Everything runs locally!

The browser renders the application. A local backend handles Livecraft features and carries Pi's events back to the page.

A **separate manager starts and owns the Pi processes**, so refreshing the browser or restarting the backend does not close them, because the manager lives outside the Vite hot reload domain.

```mermaid
flowchart LR
    subgraph Livecraft["Pi Livecraft"]
        direction LR
        Browser(["React browser"])
        Backend["Local backend"]
        Manager["Pi process manager"]
        Supervisor["Manager supervisor"]

        Browser <-->|"HTTP + SSE"| Backend
        Backend <-->|"Local JSON Lines"| Manager
        Supervisor -.->|"guarded lifecycle"| Manager
    end

    Manager <-->|"Pi public RPC"| Pi(["Pi<br/><code>pi --mode rpc</code>"])
```

Vite can update the frontend while a session stays open. The backend can also restart without closing active Pi processes.

If manager code changes, Livecraft shows a persistent notice and waits. The manager is not replaced until you ask and Pi is idle. Sessions closed during the replacement remain available in history. That's the trick. Cool, right? :)

The manager talks to Pi through its public RPC protocol. Livecraft extensions use Pi's public extension API so you're in good hands.

Git, todos, terminal launching, and browser preferences remain local Livecraft features. There is no Livecraft extension system, so you can break it all!

> Read the [architecture guide](/docs/ARCHITECTURE.md) for the full flow. Read the [manager lifecycle guide](/docs/MANAGER-LIFECYCLE.md) if you want to mess with the manager's process supervision.

## Optional Pi extras

When these extensions are installed and configured in Pi, Livecraft already contains the logic and UI for them, since they are the apples to my Pi (holy...)

- **[@nerisma/pi-agents](https://github.com/ItsNerisma/pi-agents):** adds specialized agents with focused prompts, restricted tool sets, and isolated delegation. When Pi exposes `/agent`, Livecraft displays an agent picker.
- **[@nerisma/pi-auto-title](https://github.com/ItsNerisma/pi-auto-title):** names sessions from their first prompt, which makes parallel histories much easier to scan.

> Just to be clear, these are NOT mandatory. Pi Livecraft can work with anything; these are just my preferences, and they work by default :)

<details>
<summary><strong>Troubleshooting</strong></summary>

- `pi: command not found`: install Pi globally and verify that `pi --version` works in the shell used to start Livecraft. On native Windows, `where.exe pi.cmd` must find the npm launcher.
- The manager or backend is unavailable: check ports `43120` and `43121`, or set `PI_LIVECRAFT_MANAGER_PORT` and `PI_LIVECRAFT_BACKEND_PORT`. After a manager crash, restart `npm run dev`; the supervisor intentionally does not relaunch it automatically.
- A new session cannot answer: launch Pi once, configure a provider with `/login`, and verify that the `/agent` extension is available if your setup expects it.
- Native Windows desktop actions unavailable: verify that Windows PowerShell is available. Terminal selection tries Windows Terminal, Alacritty, WezTerm, PowerShell 7, Windows PowerShell, then Command Prompt.
- Linux desktop actions unavailable: install or expose `xdg-open` and `x-terminal-emulator` in `PATH`.
- Voice dictation unavailable: open the guided setup from the microphone button or the Dictation settings tab. It reports each missing prerequisite, copies the package command, and downloads a model into `~/.local/share/pi-livecraft/models`; point `PI_LIVECRAFT_WHISPER_BIN` or `PI_LIVECRAFT_WHISPER_MODEL` at an existing install instead if you prefer. `ffmpeg` is required to convert the recording.
- WSL desktop actions unavailable: verify that `explorer.exe`, `wslpath`, and `wt.exe` are available in the WSL `PATH`.

</details>

<details>
<summary><strong>Development checks</strong></summary>

Run the narrowest check that covers your change. For a larger change, the full local set is:

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

The Pi RPC integration test additionally requires a configured Pi installation.

</details>

## Built with Pi, for Pi ❤️

Pi provides the agent runtime, sessions, tools, and extension model. It does the actual work; Livecraft is a local web interface built around it.

## Contributing

Focused bug reports and bug fixes are welcome upstream. Workflow features belong in the forks that need them. Do your thing!

## License

Pi Livecraft is available under the [MIT License](/LICENSE).
