<div align="center">

<img src="assets/muzak-icon.png" alt="Muzak icon" width="128" />

# Muzak

A fast, low-latency Discord music bot inspired by Groovy — built with **TypeScript**, **`discord.js` v14**, **Lavalink v4**, and embedded **SQLite**.

[Features](#features) • [Commands](#commands) • [Quick Start](#quick-start) • [Development](#development) • [Credits](#credits)

</div>

---

## Features

- **Fast YouTube & Spotify Playback** — Joins voice and resolves YouTube links/playlists or Spotify tracks, albums, and playlists (`open.spotify.com`, `spotify:` URIs, `spotify.link`) in parallel with zero API keys required.
- **Live `/play` & `/playnext` Autocomplete** — Suggests tracks as you type from your recent SQLite history (`🕘`) and live YouTube search suggestions (`🔍`), keeping your exact input selected by default.
- **Floating Live Player Card** — Auto-reposting Now Playing card with progress bar and interactive buttons (`⏮️ Prev`, `⏸️ Pause`, `⏭️ Skip`, `🔄 Restart`, `🔁 Loop`), while utility commands reply ephemerally to keep chat clean.
- **Full Queue Control** — Reorder, jump to, remove, insert next, shuffle, loop (`single` / `playlist` / `off`), and browse multi-page queues with pagination buttons.
- **Autoplay / Radio Mode** — Automatically queues related tracks via YouTube Mix (`RD<videoId>`) with SQLite history deduplication when the queue finishes.
- **Zero-Key Lyrics (`/lyrics`)** — Fetches cleaned, paginated lyrics from LRCLIB for the current track or any search query (with instrumental detection).
- **Smart Auto-Leave & Live Presence** — Reflects playback state in Discord presence and disconnects cleanly when voice channels empty out or stay idle.

---

## Commands

All **21 slash commands** are registered automatically. Set `PREFIX_COMMANDS_ENABLED=true` (and enable *Message Content Intent* in the Discord Developer Portal) to also enable `!` prefix aliases.

| Slash Command | Prefix Alias(es) | What It Does |
| --- | --- | --- |
| `/play <query>` | `!play`, `!p` | Play or queue a link, playlist, or search query *(live autocomplete)* |
| `/playnext <query>` | `!playnext`, `!pn` | Insert a track or playlist right after the current song *(live autocomplete)* |
| `/search <query>` | `!search`, `!find` | Pick from top 5 YouTube results via dropdown |
| `/nowplaying` | `!nowplaying`, `!np` | Bring the live Now Playing card & progress bar to the bottom |
| `/queue [page]` | `!queue`, `!q` | Show the paginated queue (10 tracks/page with Prev/Next buttons) |
| `/pause` / `/resume` | `!pause`, `!resume` (`!unpause`) | Pause or resume playback |
| `/skip` / `/prev` | `!skip` (`!s`), `!prev` (`!b`) | Skip forward or step back through session & SQLite history |
| `/restart` / `/seek <time>` | `!restart`, `!seek` | Restart from `0:00` or seek (`MM:SS` / `HH:MM:SS`) |
| `/jump <pos>` | `!jump`, `!skipto` | Jump directly to position `#` in the queue |
| `/move <from> <to>` | `!move`, `!mv` | Move a queued track to another position |
| `/remove <pos>` | `!remove`, `!rm` | Remove a track from the queue |
| `/shuffle` / `/clear` | `!shuffle` (`!sh`), `!clear` (`!stop`) | Shuffle upcoming tracks or stop & clear the queue |
| `/loop [mode]` | `!loop`, `!repeat`, `!l` | Cycle or set `single`, `playlist`, or `off` |
| `/autoplay [mode]` | `!autoplay`, `!ap`, `!radio` | Toggle Radio Mode (`on` / `off`) when the queue ends |
| `/lyrics [query]` | `!lyrics`, `!ly` | Fetch paginated lyrics for the current track or a query |
| `/history [user] [limit]` | `!history`, `!h` | Replay tracks from SQLite playback history |
| `/leave` | `!leave`, `!dc` | Disconnect from voice and clean up the player |

---

## Quick Start

> **Discord Bot Setup:** Create an app in the [Discord Developer Portal](https://discord.com/developers/applications), copy your **Bot Token** and **Application ID**, and invite it with scopes `bot` + `applications.commands` and permissions: **View Channels**, **Send Messages**, **Embed Links**, **Connect**, **Speak**.

### Option 1: Standalone Click-and-Run (Zero Prerequisites)

Pre-built bundles (including Node 22, Java 21 JRE, Lavalink v4, `yt-cipher`, and `pot-provider`) are published on [GitHub Releases](https://github.com/ycangurkok/muzak/releases):

- **Windows (`x64`):** Run `Muzak-Setup-win-x64.exe` (or unzip `muzak-win-x64.zip` and launch `Muzak.exe`).
- **Linux Desktop (`x64` / `arm64`):** Make `Muzak-linux-*.AppImage` executable (`chmod +x`) and run it.
- **Headless Linux / Raspberry Pi 5 (`arm64`):** Extract `muzak-linux-arm64.tar.gz` and run `./muzak/muzak --headless`.

First launch opens a local setup wizard & dashboard at `http://127.0.0.1:8787` (or a terminal wizard on headless SSH). Data lives in `~/.local/share/muzak` (Linux) or `%APPDATA%\Muzak` (Windows); override with `--data-dir <path>`.

### Option 2: Docker Compose

```bash
cp .env.example .env
# Fill in DISCORD_TOKEN and DISCORD_CLIENT_ID (optional: DISCORD_GUILD_ID for instant command sync)
docker compose up -d --build
```

---

## Development

<details>
<summary>Local Dev Commands (Node.js 22.13+ or Deno 2.x + Lavalink v4)</summary>

```bash
# Node.js
npm install && npm run typecheck && npm test && npm run dev

# Deno 2
deno install && deno task check && deno task test && deno task dev
```

</details>

<details>
<summary>Architecture & Project Layout</summary>

- **Parallel Voice Join + Lookup** — `player.connect()` and track resolution execute concurrently via `Promise.all`.
- **Lavalink v4 Opus Passthrough** — Keeps InnerTube clients warm with automated `poToken` refreshes (`pot-provider`) and remote cipher solving (`yt-cipher`).
- **Embedded SQLite (`node:sqlite` WAL)** — Zero native addons; persists playback history for `/history`, `/prev`, `/play` autocomplete, and `/autoplay` deduplication.

```text
├── .github/workflows/release.yml # Multi-platform standalone release pipeline
├── assets/                       # muzak-icon.png & muzak-icon.ico
├── docker-compose.yml            # yt-cipher + pot-provider + Lavalink v4 + Muzak bot
├── Dockerfile                    # Multi-stage Node.js 22 slim build
├── lavalink/application.yml      # Lavalink v4 + youtube-source + remoteCipher config
├── scripts/standalone/           # Bundle builder, smoke test & OS packagers
├── src/
│   ├── index.ts                  # Bootstrap, Lavalink events & graceful shutdown
│   ├── config.ts                 # Validated environment config
│   ├── db/                       # SQLite WAL migrations & history repository
│   ├── discord/
│   │   ├── commands/             # 21 slash commands + /play autocomplete
│   │   ├── embeds.ts             # Embeds, progress bar, pagination & control rows
│   │   ├── interactions.ts       # Slash, autocomplete, button & select router
│   │   ├── playerCardManager.ts  # Single floating live Now Playing card sync
│   │   ├── autoLeaveManager.ts   # Empty-channel & idle auto-disconnect timers
│   │   ├── prefixCommands.ts     # Optional ! prefix command handler
│   │   └── presenceManager.ts    # Dynamic Discord activity presence
│   ├── music/
│   │   ├── musicService.ts       # Core orchestration, queue & guild locks
│   │   ├── lavalinkAdapter.ts    # Lavalink v4 player manager adapter
│   │   ├── autocomplete.ts       # History + YouTube search suggestion client
│   │   ├── autoplay.ts           # YouTube Mix radio candidate selection
│   │   ├── lyrics.ts             # Zero-key LRCLIB lookup & stanza pagination
│   │   ├── spotify.ts            # Spotify URL parser & match scorer
│   │   ├── potTokenManager.ts    # Automated poToken + visitorData refresh loop
│   │   ├── trackCache.ts         # Short-TTL LRU track cache
│   │   ├── timestamp.ts          # Seek timestamp parser
│   │   └── youtube.ts            # YouTube URL normalization
│   └── standalone/               # Launcher, supervisor, web dashboard & CLI wizard
└── tests/                        # Unit & integration test suite
```

</details>

---

## Acknowledgements

This project is proudly **~95% vibe-coded** and **100% AI-enabled**. An unreasonable number of tokens were sacrificed to turn *"hey, let's make a quick Groovy replacement"* into a full-blown, multi-platform, self-contained executable pipeline with automated PO token refreshing, remote YouTube cipher solving, and a local web dashboard.

No actual human sleep schedules were harmed—mostly because the AI doesn't sleep and the human mostly just typed *"looks good, ship it"*.

## Credits

Built collaboratively by [@ycangurkok](https://github.com/ycangurkok) and **Antigravity** (Google DeepMind).

Muzak stands on the shoulders of these awesome open-source projects & services:

- **[discord.js](https://github.com/discordjs/discord.js)** — Discord API library powering slash commands, autocomplete, embeds, buttons, and voice state
- **[Lavalink](https://github.com/lavalink-devs/Lavalink)** & **[lavalink-client](https://github.com/Tomato6966/lavalink-client)** — Audio node handling 48kHz Opus streaming and TypeScript queue/player management
- **[youtube-source](https://github.com/lavalink-devs/youtube-source)** & **[LavaSrc](https://github.com/topi314/LavaSrc)** — Lavalink YouTube InnerTube & Spotify metadata/playback plugins
- **[yt-cipher](https://github.com/kikkia/yt-cipher)** & **[yt-dlp/ejs](https://github.com/yt-dlp/ejs)** — Remote YouTube signature/nsig cipher solver
- **[bgutil-ytdlp-pot-provider](https://github.com/Brainicism/bgutil-ytdlp-pot-provider)** — Automated Proof-of-Origin (`poToken`) generator
- **[LRCLIB](https://lrclib.net/)** — Free, open lyrics database powering `/lyrics`
- **[Node.js](https://nodejs.org/)**, **[TypeScript](https://www.typescriptlang.org/)**, **[Deno](https://deno.com/)**, & **[Eclipse Temurin](https://adoptium.net/)** — Runtimes, embedded `node:sqlite`, `deno compile`, and `jlink` JRE packaging
- **[AppImage](https://appimage.org/)** & **[Inno Setup](https://jrsoftware.org/isinfo.php)** — Single-file Linux executables and per-user Windows installers
