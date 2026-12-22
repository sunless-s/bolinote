# Test BoliNote on your PC (manual audio mode)

The current workflow is manual: record with the browser microphone or upload an audio file, then run Groq transcription and Gemini analysis. While recording, you can optionally enable the separate **Live transcript** preview. It is best-effort browser speech recognition; support and accuracy vary, and some browsers may send preview audio to their speech service. It is not used for final results. **No meeting bot joins calls in this version.** You do not need Docker or WSL on a Windows PC when the app is hosted remotely; Docker Compose is only for running the app/server locally or on a server.

## Before testing

- Open the deployed BoliNote site over HTTPS, or use `http://localhost:3000` for local testing.
- Confirm `GROQ_API_KEY` and `GEMINI_API_KEY` are set on the app server. Never paste either key into a browser field or share it in chat.
- Allow microphone access if recording in the browser.
- Use a short, known-playable audio-only MP3 or WAV under 20 MB for the first test. Uploads also accept M4A, WebM and OGG, up to the app's 25 MB limit.

## Test manual processing

1. Choose **Record** and capture a short test clip, or select a local audio file.
2. If recording, optionally enable **Live transcript** and open its separate panel. Confirm words appear as spoken; if browser recognition is unavailable, recording should still work normally.
3. Select Nepali, Nepanglish or English as the spoken language. The output-language setting applies to final results, not the live draft.
4. Press **Stop & save**, then **Create meeting notes**.
5. Confirm Groq returns a transcript and Gemini produces the cleaned speaker-separated dialogue, summary, key points, action items and meeting minutes.
6. Confirm Word/HTML exports download and the meeting appears in browser history after refresh.
7. Test the browser audio cleanup setting and verify deleting an item removes its locally stored result.

## If an error appears

- **Groq could not process the audio:** try a short playable MP3/WAV under 20 MB, check the app container log, and record the file extension/size. The error does not by itself prove the audio is corrupt. Do not share the recording.
- **Gemini analysis failed:** the project uses `gemini-3.5-flash-lite`; verify the latest source was rebuilt and that the key is loaded. The free tier can impose quotas.
- **Microphone unavailable:** use HTTPS or `localhost`, allow microphone access, and try another browser. If only live speech recognition is unavailable, keep recording and use the normal post-recording workflow.

The live preview is temporary and is not saved or sent to BoliNote's meeting API; depending on the browser, preview audio may go to its speech-recognition service. The final raw recording is sent to Groq for transcription and is not stored to BoliNote server disk in the manual workflow. The final transcript is sent to Gemini; provider-side processing and retention follow their policies. Obtain participant consent and follow applicable laws before recording.

No server bot, automated provider join, waiting-room flow or 24-hour bot-audio retention is part of this current PC test.
