# Muzak — High-Performance Discord Music Bot

A low-latency Discord music bot inspired by Groovy, built with **TypeScript**, **`discord.js` v14**, **Lavalink v4** (`youtube-source` + `yt-cipher`), and embedded **SQLite** (`node:sqlite`).

## Features

- **Fast voice join & YouTube playback (`/play`)**: Joins your voice channel and resolves the YouTube link/playlist **in parallel**, streaming via Lavalink's Opus passthrough (zero FFmpeg transcoding overhead).
- **Queueing & Clearing (`/queue`, `/clear`)**: Adding songs while playing queues them without interruption; `/clear` stops playback and empties the queue while staying in voice.
- **Playback Controls (`/pause`, `/resume`, `/skip`, `/prev`, `/restart`, `/seek`)**:
  - `/pause` & `/resume`: Pause and resume playback cleanly.
  - `/skip` & `/prev`: Step forward and backward through the queue and history (putting the current track back at `#1` on `/prev`).
  - `/restart`: Restart the currently playing track from `0:00`.
  - `/seek <timestamp>`: Seek to an exact second using `MM:SS` (or `HH:MM:SS` for tracks longer than 1 hour).
- **Playback History (`/history [user] [limit]`)**: Browse recently played tracks (optionally filtered by a specific friend) and pick any track from the dropdown to play or queue it immediately from SQLite without re-searching YouTube.
- **Leave (`/leave`)**: Disconnect cleanly from the voice channel and destroy the active player.
- **Interactive Controls**: `⏮️ Prev`, `⏸️ Pause / ▶️ Resume`, `⏭️ Skip`, and `🔄 Restart` buttons attached directly to playback embeds.
- **Optional Prefix Commands**: Set `PREFIX_COMMANDS_ENABLED=true` in `.env` (after enabling *Message Content Intent* in the Discord Developer Portal) to also use `!play` (`!p`), `!pause`, `!resume`, `!skip` (`!s`), `!prev` (`!b`), `!restart`, `!seek`, `!clear` (`!stop`), `!queue` (`!q`), `!history` (`!h`), and `!leave` (`!dc`).

## Architecture Highlights

- **Parallel Voice Connect + Track Resolution**: `player.connect()` and YouTube track resolution run concurrently via `Promise.all` to cut time-to-first-audio.
- **Lavalink v4 + `youtube-source`**: Keeps YouTube InnerTube clients warm in memory (no `yt-dlp` cold starts) and streams native 48kHz Opus directly to Discord.
- **Short-TTL LRU Track Cache**: Normalizes YouTube links (`youtube.com`, `youtu.be`, `music.youtube.com`, `shorts`) and caches recent lookups so repeat plays skip search latency.
- **SQLite Play History (`data/muzak.db`)**: Uses WAL-mode `node:sqlite` (`DatabaseSync`) with zero native C++ build dependencies, logging every played track (including Lavalink's encoded payload and requester) to power `/prev` persistence and future custom playlists/history features.

---

## Quick Start (Docker Compose — Recommended)

1. **Create a Discord Bot** in the [Discord Developer Portal](https://discord.com/developers/applications):
   - Copy the **Bot Token** and **Application (Client) ID**.
   - Invite the bot to your server with scopes `bot` + `applications.commands` and permissions: **View Channels**, **Send Messages**, **Embed Links**, **Connect**, **Speak**.
2. **Configure environment variables**:
   ```bash
   cp .env.example .env
   ```
   Fill in `DISCORD_TOKEN` and `DISCORD_CLIENT_ID` (and optionally `DISCORD_GUILD_ID` for instant slash-command registration during development).
3. **Start Lavalink + Muzak**:
   ```bash
   docker compose up --build
   ```

---

## Local Development (Without Docker for Bot)

Requirements: **Node.js 22.13+** (or **Deno 2.x**) and a running **Lavalink v4** instance using `lavalink/application.yml`.

```bash
# Node.js
npm install
npm run typecheck
npm test
npm run build
npm run dev

# Or with Deno 2
deno install
deno task check
deno task test
deno task dev
```

## Project Layout

```text
├── docker-compose.yml            # yt-cipher + Lavalink v4 + Muzak bot containers
├── Dockerfile                    # Multi-stage Node.js 22 slim build
├── lavalink/application.yml      # Lavalink v4 + youtube-source + remoteCipher config
├── src/
│   ├── index.ts                  # Bot bootstrap, Lavalink wiring & shutdown
│   ├── config.ts                 # Validated environment configuration
│   ├── db/
│   │   ├── database.ts           # SQLite (WAL mode) + schema migrations
│   │   └── historyRepository.ts  # Guild play history persistence
│   ├── music/
│   │   ├── musicService.ts       # Core playback, queue, seek, and history orchestration
│   │   ├── lavalinkAdapter.ts    # Lavalink v4 client adapter
│   │   ├── timestamp.ts          # MM:SS and HH:MM:SS seek timestamp parser
│   │   ├── trackCache.ts         # TTL + LRU resolved track cache
│   │   └── youtube.ts            # YouTube URL normalization & parsing
│   └── discord/
│       ├── commands/             # /play, /pause, /resume, /skip, /prev, /restart, /seek, /clear, /queue, /history, /leave
│       ├── embeds.ts             # Discord embeds, button controls & history select menu
│       ├── interactions.ts       # Slash command, button & select menu router
│       └── prefixCommands.ts     # Optional ! prefix command handler
└── tests/                        # Unit & integration test suite
```

## Credits

Built collaboratively by [@ycangurkok](https://github.com/ycangurkok) and **Antigravity** (Google DeepMind).
