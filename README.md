<div align="center">

# ⤿ Pi Livecraft ⤾

**Pi does the agentic stuff. Livecraft gives it a live editable React app.**

Fork it. Open a session in the fork. Ask Pi to change the very interface you're typing in.

[![Built with Pi](https://img.shields.io/badge/Built%20with-Pi.dev%20❤️-6C63FF?style=flat-square&logo=terminal&logoColor=white)](https://pi.dev)
[![GitHub stars](https://img.shields.io/github/stars/ItsNerisma/pi-livecraft?style=flat-square&logo=github)](https://github.com/ItsNerisma/pi-livecraft/stargazers)
[![GitHub forks](https://img.shields.io/github/forks/ItsNerisma/pi-livecraft?style=flat-square&logo=github)](https://github.com/ItsNerisma/pi-livecraft/forks)
[![License](https://img.shields.io/github/license/ItsNerisma/pi-livecraft?style=flat-square)](LICENSE)

[Why Livecraft?](#why-livecraft) · [Quick start](#quick-start) · [What's in the box](#what-is-already-in-the-box) · [Make it yours](#make-it-yours) · [What's new](CHANGELOG.md) · [Docs](docs/README.md)

</div>

<p align="center"><img src="docs/demo.webp" alt="Pi edits Livecraft during a session. I open a new one and a pixel cat bats the π logo around like a ball of yarn." width="960" /></p>
<p align="center"><sub>Four minutes of Pi's time, and now the logo is a cat toy. Real session, sped up. Cat not included.</sub></p>

---

### Pi still does the work

Pi owns the providers, models, sessions, history, tools, commands, and extensions. It reasons, writes code, and runs tools.

Livecraft sits on top of it. You configure Pi as usual. There's no second set of API keys or models to maintain.

---

### Why Livecraft?

**Pi already provides an exceptional experience in the terminal, no doubt about it.**

I wanted to know where all my tokens were going. So I added a **Session analysis** widget to show usage and cost as Pi works.

> "But I can do that in the terminal"

Yeah, you sure can! Now what about plotting all that data on a graph and **clicking the big scary spike to jump straight to the tool call** that caused it?

> "Technically I can still do that in a terminal"

What about displaying interactive HTML pages directly in the tool result? SVGs? Zoomable Mermaid diagrams? What about spawning confetti when a task ends?

> "Meh"

*Well, maybe Livecraft isn't for you then :3*

**The whole point is that the UI lives in this repository.** Vite hot-reloads it while Pi keeps working. When something in the interface is annoying, the usual loop is:

1. Ask the model to change it.
2. Watch it happen live.
3. Use it from now on.

---

### Quick start

You need **Node.js 24+**, **npm**, **Git** and a configured [Pi](https://pi.dev). Try `pi` in a terminal first. If you haven't connected a provider yet, use `/login`. On native Windows, Pi needs Bash. Git for Windows is the simplest option.

**[Fork the repository](https://github.com/ItsNerisma/pi-livecraft/fork)**, then replace `YOUR-USERNAME` with your GitHub username:

```bash
git clone https://github.com/YOUR-USERNAME/pi-livecraft.git
```

```bash
cd pi-livecraft
```

```bash
npm ci
```

```bash
npm run dev
```

Open the desktop URL printed by Vite, usually [http://127.0.0.1:5173](http://127.0.0.1:5173). Choose **New session** and select **the checkout you just cloned** if you want Pi to edit Livecraft itself. Pick any other project to work on that instead.

**Desktop only?** If you've already set up a local certificate authority with mkcert, `npm run dev` can also start a password-protected HTTPS gateway on your private network. Set `PI_LIVECRAFT_LAN_IP=off` before starting to disable it. `npm start` runs a local build without hot reload.

<details>
<summary><strong>Launch from any directory</strong></summary>

From the checkout, run this once:

```bash
npm link
```

Then, from any directory:

```bash
pi-livecraft
```

The command runs this checkout's `npm run dev`. Native Windows and WSL have separate global npm paths. Link the checkout in each environment you use.

</details>

#### Use your phone on the same Wi-Fi

Start a task at your desk, answer Pi's questions from the couch. The phone can record a prompt, too. Whisper and Pi run on the computer, so keep it awake. See [phone setup and Android installation](docs/MOBILE.md) for HTTPS, sign-in and troubleshooting.

---

### What is already in the box

You can build on these, replace them or get rid of them entirely. Once you've forked it, it's **YOUR Livecraft**.

#### Work on more than one thing at a time

- **Workspaces.** Group sessions by folder, pin the ones you keep coming back to and save a different conversation view and widget layout for each project.
- **Session search.** `Alt+P` finds recent sessions by title or path. Forgot what you called one? Turn on **Also search messages**. `Alt+Shift+Left` takes you back to the session you just left.
- **Parallel work.** Check which sessions are waiting for an answer, follow a delegated session read-only under its parent and spot unseen completions by the red dot on the tab.
- **Todos.** Jot something down while Pi is busy. Turn it into a session in one click and come back to it from the task. I used this one a lot while building Livecraft.

#### Talk to Pi

- **Composer.** Type `@` to complete a workspace path, pick or paste an image, dictate with local Whisper, use slash commands, save prompts and star your favorite models.
- **Mid-turn corrections.** Steer Pi, queue a follow-up or interrupt the current turn. If there's just one queued text prompt from this browser, you can edit or cancel it once Pi confirms it.
- **Plans and questions.** Watch Pi tick off timed steps above the composer. Answer Pi's select, confirm, input and editor requests or fill out a multi-step questionnaire.
- **Forks.** Go back to a user message and try a different prompt without giving up the original conversation.

#### See what actually happened

- **Conversation.** Jump between your prompts, expand tool results and inspect highlighted edits. Preview HTML, SVG, Markdown, CSV, images and Mermaid diagrams inline. Review a Bash block from Pi's reply before running it in the session and letting Pi respond to the output.
- **Session analysis.** Click through the graphs, or switch to **Review** to see which files Pi read or changed, which commands ran and what failed. Compare two requests and jump to the recorded diff when available.
- **Usage across sessions.** Compare two branches or break down reported cost, tokens and tool calls by project or model. The scan runs on demand over up to 30 recent sessions.
- **Git.** Inspect working tree and unpushed commit diffs inline, then commit, push, reset or revert without leaving the conversation.
- **Provider quotas.** See usage windows for connected Claude, Codex, OpenCode Go and GitHub Copilot subscriptions. The current model's provider is highlighted.

#### Shape the workbench

- **Themes.** Edit eight source colors and let Livecraft derive the rest. An agent can do it, but save your tokens :)
- **Commands and shortcuts.** Open the palette with `Alt+K`. Widgets get commands automatically. You can also launch a native terminal in the current workspace.
- **Your own actions.** Add a button to a message, render a tool result your way or run an isolated Pi prompt from a widget without adding anything to the conversation.

---

### Make it yours

**Forks are expected to drift away from upstream.** No need to keep yours synchronized.

> I did say "No more features!" in an earlier README. Anyway, here's how to use Livecraft on your phone.

Want to try the demo? Start Livecraft with `npm run dev`, open a session in your fork and give Pi the same prompt I used:

> Can you replace “Session ready” with a big animated pixel cat batting the π logo around like a ball of yarn? Make it loop!

When Pi finishes, click `+` next to your fork in the sidebar. That's where the cat lives now.

Some other reasonable first changes:

- Give a tool you use every day a presentation that matches its output.
- Add a sidebar widget for something you repeatedly hunt down.
- Remove every feature you don't use.
- **Add something objectively unnecessary but personally delightful.**

---

### For my technical folks, briefly

The browser renders the app. A local backend handles workspace tools and streams Pi's events back to the page. A **separate manager owns the Pi processes**, so refreshing the browser or restarting the backend doesn't kill the session.

```mermaid
graph TB
    accTitle: How Livecraft talks to Pi
    accDescr: The browser connects to a local backend. A separately supervised manager owns the Pi RPC processes.
    subgraph Livecraft["Pi Livecraft"]
        Browser(["React browser"]) <-->|"HTTP + SSE"| Backend["Local backend"]
        Backend <-->|"Local JSON Lines"| Manager["Pi process manager"]
        Supervisor["Manager supervisor"] -.->|"guarded restart"| Manager
    end
    Manager <-->|"Public RPC"| Pi(["pi --mode rpc"])
```

If manager code changes, Livecraft shows a notice and waits. The manager isn't replaced until you ask and Pi is idle. Sessions closed during replacement remain available in history. That's the trick. Cool, right? :)

Livecraft runs on your computer. Where your prompts go still depends on the provider you configured in Pi.

---

### Optional Pi extras

These are the apples to my Pi (holy...)

- **[@nerisma/pi-agents](https://github.com/ItsNerisma/pi-agents)** adds specialized agents and delegation. When Pi exposes `/agent`, Livecraft shows an agent picker.
- **[@nerisma/pi-auto-title](https://github.com/ItsNerisma/pi-auto-title)** names sessions from their first prompt. Very handy once you've got a few going in parallel.
- **[pi-goal](https://github.com/Michaelliv/pi-goal)** adds `/goal`. Livecraft shows the objective above the composer with controls to resume or clear it.

None of these are required. Use whatever you like in Pi.

<details>
<summary><strong>Troubleshooting</strong></summary>

- **Pi not found:** verify `pi --version` in the shell that starts Livecraft. On native Windows, `where.exe pi.cmd` must find the global npm launcher. If Pi can't find Bash, configure `shellPath` in Pi's settings.
- **Manager or backend unavailable:** check ports `43120` and `43121` or set `PI_LIVECRAFT_MANAGER_PORT` and `PI_LIVECRAFT_BACKEND_PORT`. After a manager crash, restart `npm run dev`. The supervisor intentionally doesn't relaunch it automatically.
- **New session can't answer:** launch Pi once and configure a provider with `/login`.
- **Desktop actions unavailable:** check Windows PowerShell on native Windows, `xdg-open` and `x-terminal-emulator` on Linux, or `explorer.exe`, `wslpath` and `wt.exe` in the WSL `PATH`.
- **Voice dictation unavailable:** open setup from the microphone or the Dictation settings tab. You'll need `ffmpeg`, Whisper and a model. Set `PI_LIVECRAFT_WHISPER_BIN` or `PI_LIVECRAFT_WHISPER_MODEL` to reuse an existing install. See [dictation setup](server/features/dictation/README.md).

</details>

<details>
<summary><strong>Development checks</strong></summary>

For a small change, run the focused check in the relevant feature README. For a full pass:

```bash
npm run format:check
```

```bash
npm run lint
```

```bash
npm run build
```

```bash
npm test
```

The build includes typechecking. The RPC integration test needs a configured Pi installation.

</details>

---

### Built with Pi, for Pi ❤️

Pi does the actual work. Livecraft is the bit you get to mess with.

Focused bug reports and bug fixes are welcome upstream. Build your own workflows in your fork. Do your thing!

Pi Livecraft is available under the [MIT License](LICENSE).

---

### Where to start changing things

The [documentation index](docs/README.md) is mostly written for agents (you can still read it, dw). Point Pi at the guide closest to your idea.

| You want to... | Start here |
| --- | --- |
| Change the composer | [Composer](docs/HOW-TO-COMPOSER.md) |
| Add a button to a message or tool result | [Conversation actions](docs/HOW-TO-CONVERSATION-ACTION.md) |
| Give a tool a custom display | [Tool presentations](docs/HOW-TO-TOOL-PRESENTATION.md) |
| Add a command or shortcut | [Command palette](docs/HOW-TO-PALETTE-COMMAND.md) |
| Add a preference or theme | [Settings](docs/HOW-TO-SETTINGS.md) and [themes](docs/HOW-TO-THEME.md) |
| Add a sidebar widget | [Widgets](docs/HOW-TO-WIDGET.md) |
| Present UI from Pi | [Dialogs](src/features/dialogs/README.md) and [Pi extensions](pi-extensions/README.md) |
| Send a command or run a one-off prompt | [Pi RPC](docs/HOW-TO-TALK-TO-PI.md) and [isolated prompts](docs/HOW-TO-RUN-ISOLATED-PROMPT.md) |
| Understand the processes | [Architecture](docs/ARCHITECTURE.md) and [manager lifecycle](docs/MANAGER-LIFECYCLE.md) |
