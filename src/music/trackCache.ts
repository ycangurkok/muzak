import type { MusicTrack, TrackRequesterInfo, TrackSearchResult } from "../types/music.js";

interface CacheEntry {
  value: TrackSearchResult;
  expiresAt: number;
}

export class TrackCache {
  private readonly entries = new Map<string, CacheEntry>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  get(key: string, requester: TrackRequesterInfo): TrackSearchResult | null {
    if (this.ttlMs <= 0) return null;

    const entry = this.entries.get(key);
    if (!entry) return null;

    if (this.now() >= entry.expiresAt) {
      this.entries.delete(key);
      return null;
    }

    // Refresh LRU recency
    this.entries.delete(key);
    this.entries.set(key, entry);

    return cloneResultWithRequester(entry.value, requester);
  }

  set(key: string, value: TrackSearchResult): void {
    if (this.ttlMs <= 0 || this.maxEntries <= 0) return;
    if (value.loadType === "error" || value.loadType === "empty" || value.tracks.length === 0) {
      return;
    }

    // Don't cache live streams because their manifest/session URLs rotate
    if (value.tracks.some((track) => track.isStream)) {
      return;
    }

    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }

    this.entries.set(key, {
      value,
      expiresAt: this.now() + this.ttlMs,
    });
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

function cloneTrackWithRequester(track: MusicTrack, requester: TrackRequesterInfo): MusicTrack {
  return {
    ...track,
    // Lazy unresolved tracks mutate in place when Lavalink resolves them, so never reuse raw
    raw: track.encoded ? track.raw : undefined,
    requester: { ...requester },
  };
}

function cloneResultWithRequester(
  result: TrackSearchResult,
  requester: TrackRequesterInfo,
): TrackSearchResult {
  return {
    ...result,
    tracks: result.tracks.map((track) => cloneTrackWithRequester(track, requester)),
  };
}
