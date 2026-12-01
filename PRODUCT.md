# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

Electron desktop app (`apps/desktop`), Windows x64 only today; macOS is a possible later target. The landing page lives in `website/`.

## Users

An individual professional with a steady load of calls (Zoom, Teams, Meet, or anything with audio) on their own Windows PC. During the call they want to stay present and not lose the thread; afterwards they want a reliable transcript, a summary, and their action items, and later they want to find what was already decided. They work alone: there is no team account, shared workspace, or admin role.

## Product Purpose

Vozella writes every meeting down. It records the user's microphone plus system audio (or a single app), transcribes on the PC, then produces notes, summaries and action items, and keeps a searchable library the user can chat with. Success means the user never has to take notes by hand during a call and can answer "what did we decide?" from their own meetings.

## Positioning

- **Nothing joins the call.** No bot, no invite, no extra guest; capture happens on the user's PC.
- **Transcription is local by default.** The speech model (NeMo Nemotron) runs on the PC. The saved transcript is generated from the recording after the user stops; the live text is only a preview. The only cloud alternative is ElevenLabs, with the user's own API key, for both the saved transcript and the live text; while it is selected, the meeting audio goes to ElevenLabs, and the product says so.
- **The user chooses who reads the transcript.** Summaries and chat run on a local GGUF model (no account) or on an engine the user picks: their own signed-in Claude Code or Codex CLI, or their own API key (OpenAI, Anthropic, Gemini, or any OpenAI-compatible server). Cloud engines send the text to that provider, and the product says so.
- **Meetings are files.** Each meeting is a Markdown file with its recording next to it in `Documents\Vozella`, usable in any editor and kept if the user stops using Vozella.

## Operating Context

- Used alongside a live call: a recording pill, a Live copilot window that stays on top, detected questions, and "What did I miss?".
- Proactive entry point: a popup when a Zoom, Teams or Meet call is detected.
- After the call: transcript, summary, action items (open items with a date can be saved to a calendar file, `.ics`), templates; optional speaker labels for up to four voices.
- Projects: a flat list of projects (no nesting). A project holds related meetings, written instructions that shape summaries and answers, and context files copied into the project. Its page has Meetings and Chats tabs and a primary action, "Start meeting in this project". Meetings that belong to no project are listed under "No project".
- Library: every meeting in one flat list, filtered by project, date and status, with search, and chat scoped to one meeting, a project, or all meetings. Chats are saved per project (or per no project) and can be reopened, renamed and deleted. Answers link back to source meetings.
- Audio can also be imported.
- Dictation, any time, with or without a recording: a global shortcut (Ctrl+Shift+Space by default, changeable in Settings) listens to the microphone, all computer audio, or one chosen app, transcribes it with the selected engine, and types the text into the focused field of the app in front. Press the shortcut again to stop; Esc cancels. A small overlay that never takes focus shows listening, transcribing, typed, or why nothing could be typed. The text is typed key by key (the clipboard is never used), apps running as administrator cannot receive it, and recent dictations stay in Settings to copy. With ElevenLabs selected, the dictated audio goes to ElevenLabs too.

## Capabilities and Constraints

- Status: beta, Windows only, unsigned NSIS installer published from GitHub Actions on pushes to `main`.
- Transcription languages: auto, English, Spanish, Portuguese, French, German, Italian, Dutch, Japanese, Chinese. UI and summary languages: English and Spanish (both locales must stay in sync).
- Stack: Electron + React renderer, typed IPC contracts, pure core packages, Node platform adapters, and a Rust native addon for audio capture and per-app audio sessions, window lookups, typing dictated text into other apps, and child process cleanup.
- The app has passing automated tests but is not yet validated with real meetings, real accounts, or the installer.
- Terminology: "meeting", "recording", "transcript", "summary", "action items", "Live copilot", "library", "engine", "project", "No project" (a meeting that is in no project), "instructions", "context files", "chat history", "dictation". "Folder" means only a folder on disk, such as the Library location; nothing in the library is a folder.

## Brand Commitments

- Name: Vozella. Tagline: "Every meeting, written down."
- Logo files in `docs/brand/` (light and dark tiles).
- Voice, as used across the README and landing page: plain, short, factual sentences; says what happens to the user's data without hedging; no hype.
- Dev and test runs never use `Documents\MeetingLive` or `Documents\Vozella`.

## Evidence on Hand

- App screenshots: `docs/screenshots/` (for example `record.png`).
- Landing page copy and sample meeting content: `website/index.html`.
- No customers, testimonials, usage numbers, press, pricing, or benchmarks exist. Do not invent them.

## Product Principles

1. Stay out of the call: capture must never be visible to other participants.
2. Be honest about data: every place text leaves the PC is named, chosen by the user, and off by default where optional.
3. The user owns the meetings: plain files on their disk, no lock-in.
4. Help without pulling attention: during a call, assistance is glanceable and never makes the user lose their place.
5. The recording is the source of truth: live output is a preview; the final transcript and notes come from the recording.
