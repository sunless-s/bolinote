# BoliNote — manual audio workflow deployment

## Current scope

The current version is the manual audio workflow: a user records from the browser microphone or uploads a recording, then starts processing. There is **no automatic meeting bot** in the current UI. The server meeting worker source remains in the repository but is optional and is not started by the default Compose command.

The pipeline uses Groq Whisper for transcription and Gemini 3.5 Flash-Lite for cleanup and analysis. It creates a cleaned transcript, summary, key points, action items, formal Nepali minutes and Word/HTML documents. Results/history are kept in the user's browser storage. Raw audio is sent to Groq; the transcript is sent to Gemini. Review current provider data-use and retention policies.

## 1. Requirements and secrets

- A Node.js host (Node 20.19 or newer) or Docker.
- HTTPS in production. Microphone capture requires a secure context; `localhost` is allowed for local testing.
- `GROQ_API_KEY` and `GEMINI_API_KEY` in `.env.local` or the deployment's secret manager.
- For production, set `BOLINOTE_ACCESS_PASSWORD` to a random secret of at least 16 characters.

The manual audio endpoint does not persist raw audio to server disk. Meeting history/results are saved in the browser's `localStorage`, not a shared server database. Clearing browser storage removes that local history.

## 2. Configure the server

```bash
cp .env.example .env.local
```

Set the required values:

```dotenv
BOLINOTE_ACCESS_PASSWORD=replace-with-a-long-random-secret-at-least-16-characters
GROQ_API_KEY=your_groq_key
GEMINI_API_KEY=your_gemini_key
```

Keep `.env.local` private and never expose provider keys through `NEXT_PUBLIC_*` variables. Free tiers have provider-specific quotas and may change; no paid-plan upgrade is required for initial testing as long as both accounts remain within their free allowances.

## 3. Docker Compose deployment

The default Compose configuration starts **only the app**. It does not start the server meeting bot.

```bash
docker compose config
docker compose up --build -d
docker compose ps
docker compose logs -f app
```

The app binds to `127.0.0.1:3000` on the host. Put an HTTPS reverse proxy in front of it and keep port 3000 private. Example Caddy configuration:

```caddyfile
notes.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

If you previously started the optional worker, stop it without deleting data:

```bash
docker compose stop bot-worker
```

Do not run `docker compose down -v` as a way to change modes; it removes named volumes. The manual workflow does not require the worker or server-side meeting data directory.

## 4. Direct Node.js deployment

From the source checkout:

```bash
npm ci
npm run build
npm start
```

Set the environment variables through the process supervisor/secret manager. `npm start` serves the app; there is no separate worker required for the current manual flow.

## 5. Browser workflow, audio formats and privacy

1. Open BoliNote and grant microphone permission, or upload an existing recording.
2. Use an audio-only MP3, WAV, M4A, WebM or OGG file. The current UI limit is 25 MB; Groq's free upload limit is also 25 MB. For troubleshooting, start with a short, playable MP3 or WAV below 20 MB.
3. Press **Process meeting**. The app sends audio to Groq Whisper; after transcription, it sends the transcript to Gemini for analysis and documents.
4. Results and meeting history are stored in this browser profile. BoliNote does not write the raw recording to server disk in this path.

The browser's audio cleanup setting controls whether the queued audio is discarded after processing. It cannot erase data already sent to Groq or Gemini. Obtain participant consent and comply with applicable laws and provider terms before recording.

## 6. Verification checklist

Run automated checks:

```bash
npm run typecheck
npm test
npm run lint
npm run build
```

On the target deployment, verify:

- Missing/invalid access password is rejected in production; valid unlock works.
- A short known-good MP3 or WAV transcribes through Groq and produces Gemini analysis/documents.
- Nepali, Nepanglish and English language modes behave as expected.
- Local history remains after refresh and can be deleted by the user.
- Free-provider quotas, request failures and retry behavior are handled without exposing API keys or transcripts in logs.
- The app is served over HTTPS in production.

A Groq 4xx audio error usually points to the submitted audio/request (format, payload size or provider validation), not to Gemini. The app may use a generic safe message; check `docker compose logs app` and test with a short MP3/WAV. Do not share the recording or API keys in support messages.

## 7. Optional future server bot (disabled for now)

The earlier server-run meeting bot remains in source but is not part of this deployment mode; the dashboard control is hidden. The Compose worker is under the opt-in `meeting-bot` profile. Do not enable it for the current workflow. If reactivated later, it requires Linux, Playwright Chromium, PulseAudio, FFmpeg and shared persistent storage; new meeting-job UI would also need to be restored.

The optional bot's selected unclaimed-original-audio expiry remains **24 hours** by default, configurable from 1–168 hours via `SERVER_AUDIO_RETENTION_HOURS`. That setting applies only if the server-bot workflow is re-enabled; it does not apply to manual browser audio.

## 8. Legacy code

The Electron Windows Companion, pairing APIs and server meeting-worker implementation remain in the source tree for compatibility/future work. They are not active in the current manual recording and transcription workflow.
