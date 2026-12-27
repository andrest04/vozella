Every meeting, written down. Vozella records your microphone and your computer's audio with no bot in the call, transcribes on your PC by default, and writes the notes.

![The Vozella record screen](https://raw.githubusercontent.com/andrest04/vozella/main/docs/screenshots/record.png)

## Download

**[Download Vozella-Setup.exe](https://github.com/andrest04/vozella/releases/download/v{{VERSION}}/Vozella-Setup.exe)** for Windows x64.

This link is for version {{VERSION}}. [This one](https://github.com/andrest04/vozella/releases/latest/download/Vozella-Setup.exe) always serves the latest build.

## Install

1. Run `Vozella-Setup.exe`.
2. Windows may warn you, because this beta is not signed yet. Choose **More info**, then **Run anyway**.
3. Vozella checks for new versions every few hours and offers to install them. You can also check in Settings, or install a newer build over this one. Your meetings stay in `Documents\Vozella`.

## What's in the app

- **Records without a bot.** Your microphone plus all system audio or a single app. You can also import an audio file or a YouTube link.
- **Transcribes.** A live preview while recording, then a final transcript from the recording.
- **Writes notes.** Summaries, action items and templates.
- **Helps during the call.** A live copilot window, detected questions and "What did I miss?".
- **Notices calls.** A popup when a Zoom, Teams or Meet call is detected.
- **Types what you say.** Dictation into other apps with a global shortcut.
- **Keeps a library.** Projects, search, and chat scoped to a meeting, a project or all meetings.

Transcription and dictation run on your PC unless you choose ElevenLabs with your own API key; then the audio goes to ElevenLabs. Summaries and chat go to the engine you choose: a local model, Claude Code, Codex, or your own API key for OpenAI, Anthropic, Gemini, Groq or a compatible server. Every engine except the local model sends the text to its provider.

## What changed

{{CHANGES}}

## Verify the download

Compare the output of `Get-FileHash Vozella-Setup.exe -Algorithm SHA256` with `Vozella-Setup.exe.sha256`, attached below.
