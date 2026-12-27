<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/vozella-tile-light.svg">
  <img src="docs/brand/vozella-tile-dark.svg" alt="" width="72" height="72">
</picture>

# Vozella

Every meeting, written down.

**Status:** beta, Windows only, unsigned installer. [Download the latest build](https://github.com/andrest04/vozella/releases/latest/download/Vozella-Setup.exe) or build from source.

![The Vozella record screen in the Electron app](docs/screenshots/record.png)

## What it does

- **Records without a bot.** Captures your microphone plus all system audio or a single app, and nothing joins the call. You can also import an audio file or a YouTube link.
- **Transcribes.** Shows a live preview while recording, then writes the final transcript from the recording after you stop. Speaker labels are optional, for up to four voices.
- **Writes notes.** Summaries, action items and templates.
- **Helps during the call.** A live copilot window, detected questions and "What did I miss?".
- **Notices calls.** A popup when a Zoom, Teams or Meet call is detected.
- **Types what you say.** Dictation into other apps with a global shortcut.
- **Keeps a library.** Projects, search, and chat scoped to a meeting, a project or all meetings.

| Option | Choices |
| --- | --- |
| Summary and chat engine | Local (GGUF on this PC, no account), Claude Code or Codex (your own signed-in CLI), or your own API key (OpenAI, Anthropic, Gemini, Groq, or any OpenAI-compatible server) |
| Transcription engine | On this PC (default), or ElevenLabs with your own API key |
| Transcription language | Auto, English, Spanish, Portuguese, French, German, Italian, Dutch, Japanese, Chinese |
| UI and summary language | English, Spanish |

## State

The app lives in `apps/desktop`, `packages/*` and `native/*`. Automated tests pass. It is not yet validated with real meetings, real accounts or the installer.

## Where your data goes

| Data | Where it goes |
| --- | --- |
| Transcription and dictation | Run on this PC by default. The speech model and a small runtime download once during setup. If you choose ElevenLabs with your own API key, the audio goes to ElevenLabs. |
| Summaries and chat | Go to the engine you choose. Local stays on this PC; Claude Code, Codex and API key engines send the text to the provider you set up. An OpenAI-compatible server running on this PC keeps it local. With Claude Code or Codex, live answers can also search the web. |
| Meetings and recordings | Markdown files with their recordings in `Documents\Vozella`. |

## Build and run

Prerequisites:

- Windows on x64
- Node.js 24 or later
- pnpm 12 (`packageManager` pins the version)
- Rust with `cargo` on PATH, and the Visual C++ build tools, for the native addon

```powershell
# Install dependencies
pnpm install

# Run the app in development
pnpm dev

# Typecheck, lint and run the unit tests
pnpm check

# Run the end-to-end tests
pnpm test:e2e

# Build the installer
pnpm package
```

`pnpm package` writes an unsigned NSIS installer to `apps/desktop/release/`.

`pnpm package:store` writes an MSIX package for the Microsoft Store to `apps/desktop/release-store/`. The Store signs it, so it needs no certificate. To upload it, first set the values from the app's Product identity page in Partner Center:

| Variable | Partner Center value |
| --- | --- |
| `VOZELLA_STORE_IDENTITY_NAME` | Package/Identity/Name |
| `VOZELLA_STORE_PUBLISHER` | Package/Identity/Publisher |
| `VOZELLA_STORE_PUBLISHER_NAME` | Package/Properties/PublisherDisplayName |

Without them the package gets a local identity that the Store refuses. The package version is the app version with the major raised by one (0.24.0 becomes 1.24.0.0), because the Store refuses versions that start with 0.

Every push to `main` that touches the app builds the installer on GitHub Actions and publishes it as the latest release, which is what the landing page links to.

## Project layout

| Folder | Contents |
| --- | --- |
| `apps/desktop/` | Electron app: main process, preload, React renderer, workers |
| `packages/contracts/` | Typed IPC schemas and channels |
| `packages/core/` | Pure domain logic by feature, with ports as interfaces |
| `packages/platform/` | Node adapters for the ports, plus fakes |
| `native/vozella-native/` | Rust addon: audio capture, keyboard hook, text input, window scan, child process cleanup |
| `website/` | Landing page |
| `docs/stack.md` | Stack and conventions |
| `docs/design-system.md` | Design system |
| `docs/design/projects.md` | Projects design |
| `docs/brand/` | Logo files |
| `docs/screenshots/` | README and e2e screenshots |
| `scripts/` | Icon generation and release versioning |

The Electron stack and its conventions are in [`docs/stack.md`](docs/stack.md). Agent and contributor guidance is in [AGENTS.md](AGENTS.md).

## Naming

The product is Vozella and the app uses that name throughout. The internal `https://meetinglive.local/meeting/` link scheme is stored in chats and notes and does not change.

## License

[MIT](LICENSE)
