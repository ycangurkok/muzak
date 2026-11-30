# Muzak — High-Performance Discord Music Bot

A low-latency Discord music bot inspired by Groovy, built with **TypeScript**, **`discord.js` v14**, **Lavalink v4** (`youtube-source` + `yt-cipher` + automated `pot-provider`), and embedded **SQLite** (`node:sqlite`).

## Features

- **Fast voice join & YouTube/Spotify playback (`/play`)**: Joins your voice channel and resolves YouTube links/playlists or Spotify tracks/playlists/albums (`open.spotify.com`, `spotify:` URIs, `spotify.link` short links) **in parallel**. YouTube streams via Lavalink's Opus passthrough; Spotify works out of the box with zero API keys (lazy-resolving playlist tracks on YouTube Music) and optionally supports native LavaSrc credentials.
- **Interactive YouTube Search (`/search`)**: Search YouTube directly and pick from the top 5 results via a dropdown menu to play immediately or append to the queue.
- **Queueing & Clearing (`/queue`, `/shuffle`, `/clear`)**: Adding songs while playing queues them without interruption; `/shuffle` randomizes the upcoming queue; `/clear` stops playback and empties the queue while staying in voice.
- **Playback Controls (`/pause`, `/resume`, `/skip`, `/prev`, `/restart`, `/seek`, `/loop`)**:
  - `/pause` & `/resume`: Pause and resume playback cleanly.
  - `/skip` & `/prev`: Step forward and backward through the queue and history (putting the current track back at `#1` on `/prev`).
  - `/restart`: Restart the currently playing track from `0:00`.
  - `/seek <timestamp>`: Seek to an exact second using `MM:SS` (or `HH:MM:SS` for tracks longer than 1 hour).
  - `/loop [single|playlist|off]`: Loop a single song, loop the entire queue/playlist, turn looping off, or omit the option to cycle modes.
- **Playback History (`/history [user] [limit]`)**: Browse recently played tracks (optionally filtered by a specific friend) and pick any track from the dropdown to play or queue it immediately from SQLite without re-searching YouTube.
- **Dynamic Bot Presence**: Automatically reflects live playback state (now playing track & artist, duration, requester, paused indicator, loop mode, queue count, or idle `/play` hint) in Discord's member list and profile popout.
- **Leave (`/leave`)**: Disconnect cleanly from the voice channel and destroy the active player.
- **Interactive Controls**: `⏮️ Prev`, `⏸️ Pause / ▶️ Resume`, `⏭️ Skip`, `🔄 Restart`, and `🔁 Loop` buttons attached directly to playback embeds.
- **Optional Prefix Commands**: Set `PREFIX_COMMANDS_ENABLED=true` in `.env` (after enabling *Message Content Intent* in the Discord Developer Portal) to also use `!play` (`!p`), `!search` (`!find`), `!pause`, `!resume`, `!skip` (`!s`), `!prev` (`!b`), `!restart`, `!seek`, `!loop` (`!l`), `!shuffle` (`!sh`), `!clear` (`!stop`), `!queue` (`!q`), `!history` (`!h`), and `!leave` (`!dc`).

## Architecture Highlights

- **Parallel Voice Connect + Track Resolution**: `player.connect()` and YouTube track resolution run concurrently via `Promise.all` to cut time-to-first-audio.
- **Lavalink v4 + `youtube-source`**: Keeps YouTube InnerTube clients warm in memory (no `yt-dlp` cold starts) and streams native 48kHz Opus directly to Discord.
- **Short-TTL LRU Track Cache**: Normalizes YouTube links (`youtube.com`, `youtu.be`, `music.youtube.com`, `shorts`) and caches recent lookups so repeat plays skip search latency.
- **SQLite Play History (`data/muzak.db`)**: Uses WAL-mode `node:sqlite` (`DatabaseSync`) with zero native C++ build dependencies, logging every played track (including Lavalink's encoded payload and requester) to power `/prev` persistence and future custom playlists/history features.

---

## Quick Start (Standalone Click-and-Run — Zero Prerequisites)

Pre-built, 100% self-contained releases (bundling Node 22, a minimal Java 21 JRE, Lavalink v4 + plugins, `yt-cipher`, and `pot-provider`) are published automatically on [GitHub Releases](https://github.com/ycangurkok/muzak/releases):

- **Windows (`x64`):** Download and run **`Muzak-Setup-win-x64.exe`** (per-user installer, no admin prompt) or unzip **`muzak-win-x64.zip`** and double-click `Muzak.exe`.
- **Linux Desktop (`x64` / `arm64`):** Download **`Muzak-linux-x86_64.AppImage`** (or `Muzak-linux-aarch64.AppImage`), run `chmod +x Muzak-*.AppImage`, and double-click or execute it.
- **Headless Linux / Raspberry Pi 5 (`arm64`):** Download **`muzak-linux-arm64.tar.gz`**, extract, and run:
  ```bash
  ./muzak/muzak --headless
  ```
- On first launch, Muzak opens a local setup wizard & live status dashboard in your browser (`http://127.0.0.1:8787`, or an interactive terminal setup wizard on headless SSH) to enter your Discord Bot Token and Application ID. Config, SQLite history, and logs are saved in your OS user data folder (`~/.local/share/muzak` on Linux, `%APPDATA%\Muzak` on Windows; override anytime with `--data-dir <path>`).

---

## Quick Start (Docker Compose)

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
├── .github/workflows/release.yml # Multi-platform GitHub Actions standalone release pipeline
├── assets/                       # muzak-icon.png (1024x1024) & multi-size muzak-icon.ico
├── docker-compose.yml            # yt-cipher + pot-provider + Lavalink v4 + Muzak bot containers
├── Dockerfile                    # Multi-stage Node.js 22 slim build
├── lavalink/application.yml      # Lavalink v4 + youtube-source + remoteCipher config
├── scripts/standalone/           # Self-contained bundle builder, smoke test & OS packagers
├── src/
│   ├── index.ts                  # Bot bootstrap, Lavalink wiring & shutdown
│   ├── config.ts                 # Validated environment configuration
│   ├── standalone/               # Standalone launcher, service supervisor, web UI & CLI wizard
│   ├── db/
│   │   ├── database.ts           # SQLite (WAL mode) + schema migrations
│   │   └── historyRepository.ts  # Guild play history persistence
│   ├── music/
│   │   ├── musicService.ts       # Core playback, queue, search, seek, and history orchestration
│   │   ├── lavalinkAdapter.ts    # Lavalink v4 client adapter
│   │   ├── potTokenManager.ts    # Automated poToken + visitorData refresh loop for Lavalink
│   │   ├── spotify.ts            # Spotify URL parser, embed resolver & match scorer
│   │   ├── timestamp.ts          # MM:SS and HH:MM:SS seek timestamp parser
│   │   ├── trackCache.ts         # TTL + LRU resolved track cache
│   │   └── youtube.ts            # YouTube URL normalization & parsing
│   └── discord/
│       ├── commands/             # /play, /search, /pause, /resume, /skip, /prev, /restart, /seek, /loop, /shuffle, /clear, /queue, /history, /leave
│       ├── embeds.ts             # Discord embeds, button controls & history/search select menus
│       ├── interactions.ts       # Slash command, button & select menu router
│       ├── prefixCommands.ts     # Optional ! prefix command handler
│       └── presenceManager.ts    # Dynamic Discord bot presence & activity formatter
└── tests/                        # Unit & integration test suite
```

## Acknowledgements

This project is proudly **~95% vibe-coded** and **100% AI-enabled**. An unreasonable number of tokens were sacrificed to turn *"hey, let's make a quick Groovy replacement"* into a full-blown, multi-platform, self-contained executable pipeline with automated PO token refreshing, remote YouTube cipher solving, and a local web dashboard.

No actual human sleep schedules were harmed—mostly because the AI doesn't sleep and the human mostly just typed *"looks good, ship it"*.

## Credits

Built collaboratively by [@ycangurkok](https://github.com/ycangurkok) and **Antigravity** (Google DeepMind).

Muzak stands on the shoulders of these awesome open-source projects:

- **[discord.js](https://github.com/discordjs/discord.js)** — Discord API library powering slash commands, embeds, buttons, and voice state
- **[Lavalink](https://github.com/lavalink-devs/Lavalink)** — Standalone audio sending node handling 48kHz Opus streaming and filters
- **[lavalink-client](https://github.com/Tomato6966/lavalink-client)** — TypeScript Lavalink v4 client and queue/player manager
- **[youtube-source](https://github.com/lavalink-devs/youtube-source)** — Lavalink YouTube plugin keeping InnerTube playback alive
- **[LavaSrc](https://github.com/topi314/LavaSrc)** — Multi-source Lavalink plugin for Spotify metadata & playback integration
- **[yt-cipher](https://github.com/kikkia/yt-cipher)** & **[yt-dlp/ejs](https://github.com/yt-dlp/ejs)** — Remote YouTube signature/nsig cipher solver
- **[bgutil-ytdlp-pot-provider](https://github.com/Brainicism/bgutil-ytdlp-pot-provider)** — Automated Proof-of-Origin (`poToken`) generator
- **[Node.js](https://nodejs.org/)**, **[TypeScript](https://www.typescriptlang.org/)**, **[Deno](https://deno.com/)**, & **[Eclipse Temurin (OpenJDK)](https://adoptium.net/)** — Core runtimes, embedded `node:sqlite`, `deno compile`, and `jlink` JRE packaging
- **[AppImage](https://appimage.org/)** & **[Inno Setup](https://jrsoftware.org/isinfo.php)** — Single-file Linux executables and per-user Windows installers
