# Use Livecraft on your phone

The computer runs Pi, serves the interface and transcribes recordings with local Whisper. The phone needs a browser and a route to the computer on the same private network. Keep the computer awake.

**Anyone who can sign in can control Pi on your computer.** Use a trusted network. Set `PI_LIVECRAFT_LAN_IP=off` before `npm run dev` to stay on loopback. `npm start` doesn't start the phone gateway.

---

### Set up HTTPS

The phone needs a trusted HTTPS connection for microphone access and Android installation. If you already have an mkcert authority, the development server can enable the gateway automatically.

1. Install [mkcert](https://github.com/FiloSottile/mkcert) on the computer and run `mkcert -install` once. For a terminal QR code, make `qrencode` or `qrcode-terminal` available on your `PATH`.
2. Run `mkcert -CAROOT`. Transfer **only `rootCA.pem`** to the phone over a trusted channel, install it as a CA and enable trust for it. Never transfer `rootCA-key.pem`. Trusting this CA allows it to certify any site, so protect its private key.
3. Run `npm run dev` in the [checkout](../README.md#quick-start). Open the printed mobile URL or scan its QR code. The QR code contains only the URL.
4. Sign in as `livecraft` with the generated password stored on the computer in `~/.pi-livecraft/https/password`.
5. Open an existing session or type a project path. Native dialogs and terminals still open on the computer. To dictate, complete [dictation setup](../server/features/dictation/README.md) and allow microphone access when prompted.

On mobile, Enter inserts a newline. Tap Send to submit. Scroll up in the conversation to dismiss the keyboard.

---

### Install on Android

Open the mobile HTTPS URL in Chrome, sign in, then choose **⋮ → Add to Home screen → Install**. Launch **Livecraft** from its icon. If Chrome only offers a shortcut, check that the certificate is trusted and the manifest and icons load after sign-in. Keep the same Wi-Fi address and port: the installed app points to that URL.

The phone gets a compiled interface rather than the desktop hot-reload client. While visible, it checks for updates about once a minute and when you return. Choose **Reload** to update this window, or dismiss the notice and keep working. Desktop edits still appear immediately on the computer.

Only versioned interface files go into the service worker cache. Opening the app, loading conversations and sending prompts still require the computer. After sleep or a network change the app reconnects and reads the selected session again. Android can discard the page under memory pressure without stopping work on the computer.

---

### Troubleshooting

- **No mobile URL:** check that mkcert has a configured authority. If address detection is ambiguous, set `PI_LIVECRAFT_LAN_IP` to the computer's private Wi-Fi IPv4 address before launching. Missing prerequisites keep Livecraft local.
- **Can't connect:** the gateway listens on one private IPv4 address and accepts authenticated clients on that subnet. Guest Wi-Fi isolation, a firewall or WSL's virtual network can prevent access. Don't expose Vite directly to the network.
- **Missing drafts or settings:** each browser, address, port and protocol has its own preferences and unsent drafts. Changing from HTTP to HTTPS doesn't move them. Pi sessions stay on the computer.
- **Slow startup:** append `/?diagnostic=1` to the mobile origin for [local startup timings](../src/features/notifications/README.md#temporary-startup-diagnostic).
