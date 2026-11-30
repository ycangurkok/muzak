import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const PLACEHOLDER_TOKENS = new Set([
  "your_discord_bot_token_here",
  "your_discord_application_client_id_here",
]);

export function parseEnvFile(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;

    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
      if (rawLine.slice(eqIndex + 1).trim().startsWith('"')) {
        value = value.replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
      }
    }

    if (key) {
      result[key] = value;
    }
  }
  return result;
}

function formatEnvValue(value: string): string {
  if (/[\s#"'\r\n]/.test(value)) {
    const escaped = value
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\n/g, "\\n");
    return `"${escaped}"`;
  }
  return value;
}

export function serializeEnvFile(values: Record<string, string>): string {
  const lines = [
    "# Muzak Standalone Configuration (managed by Muzak launcher)",
    "",
  ];
  for (const [key, value] of Object.entries(values)) {
    if (!key.trim()) continue;
    lines.push(`${key}=${formatEnvValue(value)}`);
  }
  lines.push("");
  return lines.join("\n");
}

export function loadStandaloneEnv(envPath: string): Record<string, string> {
  if (!fs.existsSync(envPath)) return {};
  return parseEnvFile(fs.readFileSync(envPath, "utf8"));
}

export function saveStandaloneEnv(envPath: string, values: Record<string, string>): void {
  const dir = path.dirname(envPath);
  fs.mkdirSync(dir, { recursive: true });

  const tmpPath = `${envPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, serializeEnvFile(values), { encoding: "utf8", mode: 0o600 });
  if (process.platform !== "win32") {
    fs.chmodSync(tmpPath, 0o600);
  }
  fs.renameSync(tmpPath, envPath);
}

export function ensureInternalSecrets(
  values: Record<string, string>,
): { values: Record<string, string>; changed: boolean } {
  const next = { ...values };
  let changed = false;

  if (!next.LAVALINK_PASSWORD?.trim()) {
    next.LAVALINK_PASSWORD = crypto.randomBytes(24).toString("hex");
    changed = true;
  }
  if (!next.YT_CIPHER_TOKEN?.trim()) {
    next.YT_CIPHER_TOKEN = crypto.randomBytes(24).toString("hex");
    changed = true;
  }

  return { values: next, changed };
}

export function hasRequiredCredentials(values: Record<string, string | undefined>): boolean {
  const token = values.DISCORD_TOKEN?.trim() ?? "";
  const clientId = values.DISCORD_CLIENT_ID?.trim() ?? "";
  if (!token || !clientId) return false;
  if (PLACEHOLDER_TOKENS.has(token) || PLACEHOLDER_TOKENS.has(clientId)) return false;
  return true;
}

function yamlString(value: string): string {
  return JSON.stringify(value);
}

export interface StandaloneLavalinkConfigParams {
  lavalinkPort: number;
  lavalinkPassword: string;
  ytCipherPort: number;
  ytCipherToken: string;
  pluginsDir: string;
  logsDir: string;
  spotifyLavaSrcEnabled: boolean;
  spotifyClientId: string;
  spotifyClientSecret: string;
}

/**
 * Generates an offline-ready Lavalink v4 configuration file in the writable user data directory.
 * Omits `lavalink.plugins:` download entries and points `lavalink.pluginsDir` at the pre-bundled
 * plugin JAR directory so Lavalink boots cleanly even from a read-only AppImage mount.
 */
export function renderStandaloneLavalinkConfig(params: StandaloneLavalinkConfigParams): string {
  const pluginsDir = params.pluginsDir.replace(/\\/g, "/");
  const logsDir = params.logsDir.replace(/\\/g, "/");

  return `server:
  port: ${params.lavalinkPort}
  address: 127.0.0.1
  http2:
    enabled: false

lavalink:
  pluginsDir: ${yamlString(pluginsDir)}
  server:
    password: ${yamlString(params.lavalinkPassword)}
    sources:
      youtube: false
      bandcamp: true
      soundcloud: true
      twitch: true
      vimeo: true
      nico: false
      http: true
      local: false
    filters:
      volume: true
      equalizer: true
      karaoke: true
      timescale: true
      tremolo: true
      vibrato: true
      distortion: true
      rotation: true
      channelMix: true
      lowPass: true
    bufferDurationMs: 400
    frameBufferDurationMs: 5000
    opusEncodingQuality: 10
    resamplingQuality: HIGH
    trackStuckThresholdMs: 10000
    useSeekGhosting: true
    youtubePlaylistLoadLimit: 10
    playerUpdateInterval: 5
    youtubeSearchEnabled: true
    soundcloudSearchEnabled: true
    gc-warnings: true

plugins:
  youtube:
    enabled: true
    allowSearch: true
    allowDirectVideoIds: true
    allowDirectPlaylistIds: true
    remoteCipher:
      url: ${yamlString(`http://127.0.0.1:${params.ytCipherPort}`)}
      password: ${yamlString(params.ytCipherToken)}
      userAgent: "muzak-lavalink"
    clients:
      - IOS
      - TVHTML5_SIMPLY
      - ANDROID_VR
      - ANDROID_MUSIC
      - MWEB
      - WEB
      - WEBEMBEDDED
      - MUSIC
    clientOptions:
      IOS:
        playback: true
        playlistLoading: false
        searching: false
        videoLoading: true
      TVHTML5_SIMPLY:
        playback: true
        playlistLoading: false
        searching: false
        videoLoading: true
      ANDROID_VR:
        playback: true
        playlistLoading: true
        searching: true
        videoLoading: true
      ANDROID_MUSIC:
        playback: true
        playlistLoading: false
        searching: true
        videoLoading: true
      MWEB:
        playback: true
        playlistLoading: true
        searching: true
        videoLoading: true
      WEB:
        playback: false
        playlistLoading: true
        searching: true
        videoLoading: true
      MUSIC:
        playback: false
        playlistLoading: false
        searching: true
        videoLoading: false
      WEBEMBEDDED:
        playback: true
        playlistLoading: false
        searching: false
        videoLoading: true

  lavasrc:
    providers:
      - "ytmsearch:\\"%ISRC%\\""
      - "ytmsearch:%QUERY%"
      - "ytsearch:%QUERY%"
    sources:
      spotify: ${params.spotifyLavaSrcEnabled ? "true" : "false"}
      applemusic: false
      deezer: false
      yandexmusic: false
      flowerytts: false
      youtube: false
    spotify:
      clientId: ${yamlString(params.spotifyClientId)}
      clientSecret: ${yamlString(params.spotifyClientSecret)}
      countryCode: "US"
      playlistLoadLimit: 6
      albumLoadLimit: 6
      resolveArtistsInSearch: true

metrics:
  prometheus:
    enabled: false

sentry:
  dsn: ""
  environment: ""

logging:
  file:
    path: ${yamlString(logsDir)}
  level:
    root: INFO
    lavalink: INFO
  logback:
    rollingpolicy:
      max-file-size: 20MB
      max-history: 3
`;
}
