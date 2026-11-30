import type { LogLevel } from "./utils/logger.js";

export interface AppConfig {
  discordToken: string;
  discordClientId: string;
  discordGuildId: string | null;
  lavalink: {
    host: string;
    port: number;
    password: string;
    secure: boolean;
  };
  databasePath: string;
  prefixCommandsEnabled: boolean;
  commandPrefix: string;
  defaultVolume: number;
  trackCacheTtlMs: number;
  trackCacheMaxEntries: number;
  emptyChannelDisconnectMs: number;
  idleDisconnectMs: number;
  spotify: {
    lavaSrcEnabled: boolean;
  };
  potProvider: {
    url: string | null;
    refreshIntervalMs: number;
  };
  logLevel: LogLevel;
}

function requireEnv(env: Record<string, string | undefined>, key: string): string {
  const value = env[key]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

function parseIntEnv(
  env: Record<string, string | undefined>,
  key: string,
  fallback: number,
  min = 0,
): number {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < min) {
    throw new Error(`Invalid integer value for ${key}: "${raw}" (must be >= ${min})`);
  }
  return parsed;
}

function parseBoolEnv(
  env: Record<string, string | undefined>,
  key: string,
  fallback: boolean,
): boolean {
  const raw = env[key]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (raw === "true" || raw === "1" || raw === "yes") return true;
  if (raw === "false" || raw === "0" || raw === "no") return false;
  throw new Error(`Invalid boolean value for ${key}: "${raw}"`);
}

function parseLogLevel(raw: string | undefined): LogLevel {
  const normalized = (raw?.trim().toLowerCase() ?? "info") as LogLevel;
  if (normalized === "debug" || normalized === "info" || normalized === "warn" || normalized === "error") {
    return normalized;
  }
  throw new Error(`Invalid LOG_LEVEL: "${raw}" (expected debug | info | warn | error)`);
}

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const guildId = env.DISCORD_GUILD_ID?.trim() || null;

  return {
    discordToken: requireEnv(env, "DISCORD_TOKEN"),
    discordClientId: requireEnv(env, "DISCORD_CLIENT_ID"),
    discordGuildId: guildId,
    lavalink: {
      host: env.LAVALINK_HOST?.trim() || "localhost",
      port: parseIntEnv(env, "LAVALINK_PORT", 2333, 1),
      password: env.LAVALINK_PASSWORD?.trim() || "youshallnotpass",
      secure: parseBoolEnv(env, "LAVALINK_SECURE", false),
    },
    databasePath: env.DATABASE_PATH?.trim() || "./data/muzak.db",
    prefixCommandsEnabled: parseBoolEnv(env, "PREFIX_COMMANDS_ENABLED", false),
    commandPrefix: env.COMMAND_PREFIX?.trim() || "!",
    defaultVolume: parseIntEnv(env, "DEFAULT_VOLUME", 100, 1),
    trackCacheTtlMs: parseIntEnv(env, "TRACK_CACHE_TTL_MS", 300_000, 0),
    trackCacheMaxEntries: parseIntEnv(env, "TRACK_CACHE_MAX_ENTRIES", 250, 1),
    emptyChannelDisconnectMs: parseIntEnv(env, "EMPTY_CHANNEL_DISCONNECT_MS", 60_000, 0),
    idleDisconnectMs: parseIntEnv(env, "IDLE_DISCONNECT_MS", 300_000, 0),
    spotify: {
      lavaSrcEnabled: parseBoolEnv(env, "SPOTIFY_LAVASRC_ENABLED", false),
    },
    potProvider: {
      url: env.POT_PROVIDER_URL?.trim().replace(/\/+$/, "") || null,
      refreshIntervalMs: parseIntEnv(env, "POT_REFRESH_INTERVAL_MS", 1_800_000, 60_000),
    },
    logLevel: parseLogLevel(env.LOG_LEVEL),
  };
}
