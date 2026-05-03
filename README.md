# FakeTwitchChat

A YouTube live-stream chat simulator powered by the xAI Grok API. Speak into your microphone and watch a fake audience react to everything you say in real time — or let an AI streamer run the whole show.

## How it works

**Human Live mode** — you stream, the AI audience reacts:
1. Your mic audio is streamed to Grok's STT WebSocket
2. Every ~50 words spoken, Grok generates 10 contextual chat messages
3. Messages drip into the chat panel at a realistic pace
4. If you go quiet for 30 seconds, an AI co-host takes over via TTS and keeps the stream going

**Auto Streamer mode** — fully AI-driven:
1. Grok generates a streamer monologue segment (2–6 sentences)
2. The segment is spoken aloud via Grok TTS
3. Chat reactions are generated in parallel and drip in as the segment plays
4. The loop continues, with each round informed by previous exchanges

Between AI generations, filler messages from real-sounding viewers keep the chat from going dead.

## Tech stack

| Layer | Technology |
|-------|-----------|
| Frontend | Angular 21 (`voice-client/`) |
| Backend | .NET 10 ASP.NET Core (`FakeTwitchChat/`) |
| AI | xAI Grok (chat, STT WebSocket, TTS) |
| Audio capture | Web Audio API + AudioWorklet |

## Prerequisites

- [.NET 10 SDK](https://dotnet.microsoft.com/download)
- [Node.js 20+](https://nodejs.org/) and npm 11+
- An [xAI API key](https://console.x.ai/)

## Setup

### 1. Configure the backend API key

Add your xAI key to user secrets (recommended) or `appsettings.json`:

```bash
cd FakeTwitchChat
dotnet user-secrets set "Grok:ApiKey" "your-xai-api-key"
```

Or add it directly to `FakeTwitchChat/appsettings.json`:

```json
{
  "Grok": {
    "ApiKey": "your-xai-api-key"
  }
}
```

### 2. Install frontend dependencies

```bash
cd voice-client
npm install
```

## Running locally

Start both servers — the Angular dev proxy forwards `/api/*` to the backend, so no CORS configuration is needed.

**Backend** (port 5124):
```bash
cd FakeTwitchChat
dotnet run
```

**Frontend** (port 4200):
```bash
cd voice-client
npm start
```

Open [http://localhost:4200](http://localhost:4200) in your browser.

## Configuration

Key constants live in `voice-client/src/app/twitch-chat/twitch-chat.ts`:

| Constant | Default | Description |
|----------|---------|-------------|
| `WORD_THRESHOLD` | 50 | Words spoken before chat is generated |
| `SILENCE_THRESHOLD_MS` | 2000 | ms of silence before triggering generation |
| `TAKEOVER_THRESHOLD_MS` | 30000 | ms of inactivity before AI co-host takes over |
| `DRIP_RATE_MIN_MS` | 350 | Minimum delay between dripped messages |
| `DRIP_RATE_MAX_MS` | 1500 | Maximum delay between dripped messages |
| `MAX_MESSAGES` | 100 | Chat history kept in the panel |

## TTS voices

The following Grok TTS voices are available for both the co-host and auto streamer:

`ara`, `eve`, `rex`, `sal`, `leo`

## Docker

A `Dockerfile` is included for the backend. The frontend should be built separately (`npm run build`) and served via a static host or bundled into the container.

```bash
docker build -t faketwitchchat ./FakeTwitchChat
docker run -e Grok__ApiKey=your-key -p 5124:5124 faketwitchchat
```
