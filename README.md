# AI Calling Agent

An AI voice agent for student admission outreach. It can place outbound calls and answer inbound calls, talk to students in real time, answer course questions from verified data, and store transcripts and call outcomes in MySQL.

Built with **Node.js (ES Modules)**, **Exotel** (telephony), **Google Gemini Live API** (real-time speech-to-speech) and **MySQL**.

---

## How it works

```
                 outbound call
   Lead  <------------------------->  Exotel
                                         |
                       bidirectional WebSocket (PCM16, 24 kHz, mono)
                                         |
                                         v
                              Node.js server (/voice-stream)
                                         |
                       WebSocket (PCM16 16 kHz in / 24 kHz out)
                                         |
                                         v
                                 Google Gemini Live
```

1. A pending lead is picked and Exotel is asked to dial the student using the **Connect Voice AI API** (`StreamUrl` + `StreamType=bidirectional`). No App Bazaar flow is required.
2. When the student answers, Exotel opens a WebSocket to `/voice-stream` on this server.
3. The server loads the lead and verified course data, builds the agent instructions, and opens a Gemini Live session.
4. Student audio is resampled from 24 kHz to 16 kHz and streamed to Gemini. Gemini's 24 kHz audio is framed into Exotel-compatible chunks and sent back to the student.
5. Transcripts are saved to MySQL. When the conversation ends, the call outcome and lead status are saved.

### Inbound Exotel calls

To have callers reach the AI directly, assign the ExoPhone to an App Bazaar flow that uses the **Voicebot** applet with bidirectional streaming. Set its WebSocket URL to `wss://your-public-host.example.com/voice-stream?token=<EXOTEL_STREAM_TOKEN>` and set the sample rate to `24000`. Use the same secret value configured as `EXOTEL_STREAM_TOKEN` in the server environment. Do not route the incoming call through a Connect applet that dials the caller or the same ExoPhone; that creates a second call leg and leaves the first caller waiting. Inbound calls are matched to an existing lead by caller number; unknown callers are added as inbound leads.

### Audio formats

| Direction | Format |
|---|---|
| Exotel -> server | PCM16 little-endian, mono, 24 kHz (set with `sample-rate=24000` on the stream URL) |
| Server -> Gemini | PCM16, mono, 16 kHz (resampled from 24 kHz) |
| Gemini -> server | PCM16, mono, 24 kHz |
| Server -> Exotel | PCM16, mono, 24 kHz, chunks of 3,200-100,000 bytes and a multiple of 320 |

---

## Features

- Inbound and outbound calls through Exotel with bidirectional audio streaming
- Real-time conversation with Gemini Live, including student interruption (barge-in)
- Assistant and student transcripts stored per call in MySQL
- Course answers grounded in verified data from the database
- Call outcome capture through a `save_call_outcome` tool: qualification, preferred course, interest level, counsellor callback consent and a confirmed callback time (IST)
- Lead status tracking and call lifecycle events
- Exotel status callbacks and optional call recording

---

## Project structure

Adjust the paths below to match your repository.

```
backend/
  config/            Database connection
  models/            call, lead, transcript, event, course and course-fees models
  prompts/           agent.prompt.js (AI instructions)
  services/
    exotel.service.js       Starts outbound calls through Exotel
    realtime.service.js     Gemini Live WebSocket client
    audio-bridge.service.js Connects the Exotel stream to Gemini
    transcript.service.js   Saves transcripts to MySQL
  sockets/
    voice.socket.js         /voice-stream WebSocket server
  middleware/
    internal-auth.middleware.js  Internal API key check for REST routes
```

---

## Requirements

- Node.js 18 or newer
- MySQL 8 or compatible
- An Exotel account with **AgentStream** enabled, an ExoPhone (caller ID), API key and token
- A Google Gemini API key with access to a Live model
- A public HTTPS/WSS URL for the server (for example a reverse proxy or a tunnel during development)

---

## Setup

1. **Clone and install**

   ```bash
   git clone <your-repo-url>
   cd <repo-folder>/backend
   npm install
   ```

2. **Create the environment file**

   ```bash
   cp .env.example .env
   ```

   Fill in the values (see the table below). Never commit `.env`.

3. **Create the database tables**

   The code expects these tables: `leads`, `ai_call_logs`, `ai_call_transcripts`, `ai_call_events`, plus the course and course-fees tables. Apply your schema or migration scripts before starting the server.

4. **Start the server**

   ```bash
   npm start
   ```

   Expected startup logs:

   ```
   Voice WebSocket Server Initialized
   MySQL Database Connected Successfully
   Server is running on port 8000
   ```

---

## Environment variables

| Variable | Description |
|---|---|
| `GEMINI_API_KEY` | Gemini API key |
| `GEMINI_REALTIME_MODEL` | Gemini Live model name |
| `EXOTEL_BASE_URL` | Account-region Exotel API HTTPS origin only (use the host provided for your account; the API path is added by the server) |
| `EXOTEL_API_KEY` | Exotel API key |
| `EXOTEL_API_TOKEN` | Exotel API token |
| `EXOTEL_SID` | Exotel account SID |
| `EXOTEL_CALLER_ID` | Your ExoPhone number |
| `EXOTEL_STREAM_URL` | Public `wss://` URL of `/voice-stream` |
| `EXOTEL_STREAM_TOKEN` | Secret required to authenticate Exotel's voice WebSocket; also appended to outbound stream URLs |
| `EXOTEL_STREAM_SAMPLE_RATE` | Must be `24000` |
| `EXOTEL_RECORD_CALLS` | Set to `false` to disable recording (default: recording on) |
| `EXOTEL_MAX_CALL_SECONDS` | Maximum call length in seconds (default `1800`) |
| `EXOTEL_STATUS_CALLBACK_TOKEN` | Secret token added to the status callback URL |
| `PUBLIC_BASE_URL` | Public HTTPS base URL (used to build the status callback URL) |
| `EXOTEL_STATUS_CALLBACK_URL` | Optional full status callback URL (overrides `PUBLIC_BASE_URL`) |
| `INTERNAL_API_KEY` | Secret for internal REST APIs (sent in the `x-internal-api-key` header) |
| Database variables | Host, user, password and database name, as read by `config/db.js` |

---

## Call lifecycle

1. Lead is claimed (`new` -> `calling`) so it cannot be called twice.
2. Exotel dials the student and the call log is created.
3. On the `start` event the server links the stream to the call log and opens the audio bridge.
4. The assistant greets the student and the conversation runs in real time.
5. The assistant saves the outcome through `save_call_outcome`.
6. On `stop` or disconnect the bridge closes, transcripts are flushed to MySQL, and the call and lead records are finalized.

---

## Security notes

- Keep all secrets in `.env`. Do not commit them or print them in logs.
- REST routes are protected by the internal API key middleware.
- The `/voice-stream` WebSocket authenticates the `token` query parameter against `EXOTEL_STREAM_TOKEN` before accepting a connection.
- Do not use `INTERNAL_API_KEY` as the stream token. Query strings can appear in proxy logs.
- Do not log full audio payloads, API keys or full phone numbers.

---

## Known limitations and roadmap

- Gemini transcription arrives in small pieces. These should be merged per turn before saving.
- The last transcript events can be lost when a call ends, because shutdown does not yet wait for Gemini to finish.
- Audio received while the call is still being set up is dropped.
- The assistant cannot hang up the call by itself yet. An `end_call` tool is planned.
- Gemini disconnects during a call are not handled yet. Session limits and resumption need checking.
- Retry logic for no-answer and busy calls, plus load testing, are still to do.

---

## Testing

There is no automated test for the phone audio path. Test it with real calls:

1. Place a call to your own number and confirm you can hear the assistant.
2. Speak, and confirm your speech is transcribed and saved.
3. Interrupt the assistant mid-sentence and confirm it stops.
4. End the call and check `ai_call_logs`, `ai_call_transcripts` and `leads` for consistent records.

---

## Compliance

Outbound calling is regulated (for example DND/TRAI rules in India, calling hours and consent). Check the rules that apply to your organisation, and tell students they are speaking with an AI assistant and whether the call is recorded.

---

## License

Add a license of your choice, or keep the repository private and unlicensed.
