import { ActivityType, type PresenceData } from "discord.js";
import type { LoopMode, MusicTrack } from "../types/music.js";
import type { Logger } from "../utils/logger.js";
import { formatDuration } from "./embeds.js";

const MAX_PRESENCE_LENGTH = 128;
const DEFAULT_DEBOUNCE_MS = 300;

export interface GuildPlaybackSummary {
  guildId: string;
  currentTrack: MusicTrack | null;
  playing: boolean;
  paused: boolean;
  upcomingCount: number;
  loopMode: LoopMode;
  autoplay?: boolean;
}

export interface PresenceFormatOptions {
  prefixCommandsEnabled: boolean;
  commandPrefix: string;
}

export interface PresenceManagerDeps {
  setBotPresence: (data: PresenceData) => void;
  getPlayers: () => GuildPlaybackSummary[];
  formatOptions: PresenceFormatOptions;
  logger: Logger;
  debounceMs?: number;
}

export function truncateText(text: string, maxLength: number): string {
  if (maxLength <= 0) return "";
  if (text.length <= maxLength) return text;
  if (maxLength === 1) return "…";
  return `${text.slice(0, maxLength - 1).trimEnd()}…`;
}

function normalizeAlphanumeric(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function formatTrackDisplay(track: Pick<MusicTrack, "title" | "author">): string {
  const title = track.title.trim() || "Unknown Title";
  const cleanedAuthor = track.author.trim().replace(/\s*-\s*topic$/i, "").trim();

  if (!cleanedAuthor || cleanedAuthor.toLowerCase() === "unknown artist") {
    return title;
  }

  const normalizedAuthor = normalizeAlphanumeric(cleanedAuthor);
  const normalizedTitle = normalizeAlphanumeric(title);
  if (normalizedAuthor && normalizedTitle.includes(normalizedAuthor)) {
    return title;
  }

  return `${title} — ${cleanedAuthor}`;
}

export function buildPresencePayload(
  players: readonly GuildPlaybackSummary[],
  options: PresenceFormatOptions,
): PresenceData {
  const active = players.filter((p) => p.currentTrack !== null && (p.playing || p.paused));

  if (active.length === 0) {
    const hint = options.prefixCommandsEnabled
      ? `/play or ${options.commandPrefix}play`
      : "/play";
    return {
      status: "online",
      activities: [
        {
          type: ActivityType.Listening,
          name: truncateText(hint, MAX_PRESENCE_LENGTH),
        },
      ],
    };
  }

  if (active.length === 1) {
    const player = active[0]!;
    const track = player.currentTrack!;
    const trackLabel = formatTrackDisplay(track);

    const suffixParts: string[] = [];
    if (player.loopMode === "single") {
      suffixParts.push("🔂 Loop");
    } else if (player.loopMode === "playlist") {
      suffixParts.push("🔁 Loop");
    }
    if (player.autoplay) {
      suffixParts.push("📻 Radio");
    }
    if (player.upcomingCount > 0) {
      suffixParts.push(`+${player.upcomingCount} queued`);
    }
    const suffix = suffixParts.length > 0 ? ` • ${suffixParts.join(" • ")}` : "";

    const stateParts: string[] = [formatDuration(track.durationMs, track.isStream)];
    if (track.requester.tag && track.requester.tag !== "Unknown") {
      stateParts.push(`req: ${track.requester.tag}`);
    }
    const stateLine = truncateText(stateParts.join(" • "), MAX_PRESENCE_LENGTH);

    if (player.paused) {
      const prefix = "⏸️ Paused: ";
      const maxTrackLen = Math.max(8, MAX_PRESENCE_LENGTH - prefix.length - suffix.length);
      const customState = truncateText(
        `${prefix}${truncateText(trackLabel, maxTrackLen)}${suffix}`,
        MAX_PRESENCE_LENGTH,
      );
      return {
        status: "idle",
        activities: [
          {
            type: ActivityType.Custom,
            name: "Paused",
            state: customState,
          },
        ],
      };
    }

    const maxTrackLen = Math.max(8, MAX_PRESENCE_LENGTH - suffix.length);
    const activityName = truncateText(
      `${truncateText(trackLabel, maxTrackLen)}${suffix}`,
      MAX_PRESENCE_LENGTH,
    );
    return {
      status: "online",
      activities: [
        {
          type: ActivityType.Listening,
          name: activityName,
          ...(stateLine ? { state: stateLine } : {}),
        },
      ],
    };
  }

  const totalQueued = active.reduce((sum, p) => sum + p.upcomingCount, 0);
  const allPaused = active.every((p) => p.paused && !p.playing);
  const name =
    totalQueued > 0
      ? `music in ${active.length} servers • +${totalQueued} queued`
      : `music in ${active.length} servers`;

  return {
    status: allPaused ? "idle" : "online",
    activities: [
      {
        type: ActivityType.Listening,
        name: truncateText(name, MAX_PRESENCE_LENGTH),
      },
    ],
  };
}

export class PresenceManager {
  private readonly deps: PresenceManagerDeps;
  private readonly debounceMs: number;
  private lastPresenceKey: string | null = null;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(deps: PresenceManagerDeps) {
    this.deps = deps;
    this.debounceMs = Math.max(0, deps.debounceMs ?? DEFAULT_DEBOUNCE_MS);
  }

  scheduleSync(): void {
    if (this.disposed) return;

    if (this.debounceMs <= 0) {
      this.syncNow();
      return;
    }

    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
    }
    this.pendingTimer = setTimeout(() => {
      this.pendingTimer = null;
      this.syncNow();
    }, this.debounceMs);
  }

  syncNow(): void {
    if (this.disposed) return;

    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }

    const payload = buildPresencePayload(this.deps.getPlayers(), this.deps.formatOptions);
    const key = JSON.stringify(payload);
    if (key === this.lastPresenceKey) return;

    try {
      this.deps.setBotPresence(payload);
      this.lastPresenceKey = key;
    } catch (error) {
      this.deps.logger.warn("Failed to update Discord bot presence", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
  }
}
