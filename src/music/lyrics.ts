import type { LyricsResult } from "../types/music.js";
import type { Logger } from "../utils/logger.js";
import type { FetchLike } from "./spotify.js";

export interface LyricsLookupTrackInput {
  title: string;
  author?: string;
  durationMs?: number;
}

export type LyricsMatch = Omit<LyricsResult, "sourceTrack">;

export interface LyricsProvider {
  lookupTrack(input: LyricsLookupTrackInput): Promise<LyricsMatch | null>;
  lookupQuery(query: string): Promise<LyricsMatch | null>;
}

export interface LrclibApiRecord {
  id?: number;
  name?: string | null;
  trackName?: string | null;
  artistName?: string | null;
  albumName?: string | null;
  duration?: number | null;
  instrumental?: boolean | null;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
}

export interface LrclibClientOptions {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  cacheTtlMs?: number;
  maxCacheEntries?: number;
  now?: () => number;
  logger?: Logger;
  userAgent?: string;
}

const LRCLIB_BASE_URL = "https://lrclib.net/api";
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_CACHE_TTL_MS = 900_000;
const DEFAULT_MAX_CACHE_ENTRIES = 100;
const DEFAULT_USER_AGENT = "Muzak/0.3.0 (https://github.com/ycangurkok/muzak)";

const LRC_TIMESTAMP_RE = /\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g;

const TITLE_NOISE_BRACKET_RE =
  /\s*[\(\[]\s*(?:feat\.?|ft\.?|featuring|with|official\s*(?:music\s*)?(?:video|audio|visualizer|lyric\s*video)?|lyrics?|lyric\s*video|visualizer|audio|video|hd|4k|uhd|hq|remaster(?:ed)?(?:\s*\d{4})?|explicit|clean|album\s*version|single\s*version|radio\s*edit|bonus\s*track|full\s*album)[^\)\]]*[\)\]]/gi;
const TITLE_NOISE_PIPE_RE = /\s+\|\s+.*$/;
const TRAILING_FEAT_RE = /\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i;

const AUTHOR_TOPIC_RE = /\s*-\s*Topic$/i;
const AUTHOR_VEVO_RE = /^(.{2,}?)\s*VEVO$/i;
const AUTHOR_SUFFIX_RE = /\s+(?:Official|Music)$/i;
const UNKNOWN_AUTHORS = new Set(["unknown", "unknown artist", "various artists"]);

const DASH_SEPARATORS = [" — ", " – ", " - "] as const;

function normalizeSpaces(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function stripLrcTimestamps(syncedLyrics: string): string {
  const withoutTags = syncedLyrics
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(LRC_TIMESTAMP_RE, "").trim())
    .join("\n");

  return withoutTags.replace(/\n{3,}/g, "\n\n").trim();
}

export function cleanLyricsText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function cleanTrackSegment(text: string): string {
  let cleaned = text.replace(TITLE_NOISE_PIPE_RE, "");
  cleaned = cleaned.replace(TITLE_NOISE_BRACKET_RE, "");
  cleaned = cleaned.replace(TRAILING_FEAT_RE, "");
  return normalizeSpaces(cleaned);
}

function cleanArtistSegment(author: string | undefined): string {
  if (!author) return "";
  let cleaned = normalizeSpaces(author);
  cleaned = cleaned.replace(AUTHOR_TOPIC_RE, "");
  cleaned = cleaned.replace(AUTHOR_VEVO_RE, "$1");
  cleaned = cleaned.replace(AUTHOR_SUFFIX_RE, "");
  cleaned = cleaned.replace(TITLE_NOISE_BRACKET_RE, "");
  cleaned = cleaned.replace(TRAILING_FEAT_RE, "");
  cleaned = normalizeSpaces(cleaned);
  if (!cleaned || UNKNOWN_AUTHORS.has(cleaned.toLowerCase())) {
    return "";
  }
  return cleaned;
}

function splitArtistTrackDash(text: string): { artist: string; track: string } | null {
  for (const sep of DASH_SEPARATORS) {
    const idx = text.indexOf(sep);
    if (idx <= 0) continue;
    const left = normalizeSpaces(text.slice(0, idx));
    const right = normalizeSpaces(text.slice(idx + sep.length));
    if (left && right) {
      return { artist: left, track: right };
    }
  }
  return null;
}

export interface ParsedLyricsMetadata {
  artistName: string;
  trackName: string;
  durationSec: number | null;
  artistFromDashSplit: boolean;
}

export function parseTrackMetadataForLyrics(
  input: LyricsLookupTrackInput,
): ParsedLyricsMetadata {
  const preCleaned = normalizeSpaces(
    input.title.replace(TITLE_NOISE_PIPE_RE, "").replace(TITLE_NOISE_BRACKET_RE, ""),
  );
  const split = splitArtistTrackDash(preCleaned);
  const durationSec =
    typeof input.durationMs === "number" && Number.isFinite(input.durationMs) && input.durationMs > 0
      ? Math.round(input.durationMs / 1000)
      : null;

  if (split) {
    const artistName = cleanArtistSegment(split.artist) || normalizeSpaces(split.artist);
    const trackName = cleanTrackSegment(split.track) || normalizeSpaces(split.track);
    if (artistName && trackName) {
      return {
        artistName,
        trackName,
        durationSec,
        artistFromDashSplit: true,
      };
    }
  }

  return {
    artistName: cleanArtistSegment(input.author),
    trackName: cleanTrackSegment(input.title),
    durationSec,
    artistFromDashSplit: false,
  };
}

export function splitLyricsIntoPages(lyrics: string, maxCharsPerPage = 1_800): string[] {
  const cleaned = cleanLyricsText(lyrics);
  if (!cleaned) return [];

  const limit = Math.max(200, Math.floor(maxCharsPerPage));
  if (cleaned.length <= limit) {
    return [cleaned];
  }

  const pushChunkedLine = (line: string, target: string[]): void => {
    let remaining = line;
    while (remaining.length > limit) {
      target.push(remaining.slice(0, limit).trimEnd());
      remaining = remaining.slice(limit).trimStart();
    }
    if (remaining.length > 0) {
      target.push(remaining);
    }
  };

  // Break oversized stanzas into lines first so each unit fits within `limit`.
  const units: Array<{ text: string; sep: string }> = [];
  for (const stanza of cleaned.split("\n\n")) {
    if (stanza.length <= limit) {
      units.push({ text: stanza, sep: "\n\n" });
      continue;
    }
    for (const line of stanza.split("\n")) {
      if (line.length <= limit) {
        units.push({ text: line, sep: "\n" });
      } else {
        const chunks: string[] = [];
        pushChunkedLine(line, chunks);
        for (const chunk of chunks) {
          units.push({ text: chunk, sep: "\n" });
        }
      }
    }
  }

  const pages: string[] = [];
  let current = "";
  for (const unit of units) {
    if (!current) {
      current = unit.text;
      continue;
    }
    const candidate = `${current}${unit.sep}${unit.text}`;
    if (candidate.length <= limit) {
      current = candidate;
    } else {
      pages.push(current.trim());
      current = unit.text;
    }
  }
  if (current.trim()) {
    pages.push(current.trim());
  }

  return pages.length > 0 ? pages : [cleaned];
}

function normalizeForScoring(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenOverlapScore(candidate: string, target: string): number {
  const cNorm = normalizeForScoring(candidate);
  const tNorm = normalizeForScoring(target);
  if (!cNorm || !tNorm) return 0;
  if (cNorm === tNorm) return 60;
  if (cNorm.includes(tNorm) || tNorm.includes(cNorm)) return 40;

  const cTokens = new Set(cNorm.split(" ").filter(Boolean));
  const tTokens = tNorm.split(" ").filter(Boolean);
  if (tTokens.length === 0) return 0;

  let overlap = 0;
  for (const token of tTokens) {
    if (cTokens.has(token)) overlap++;
  }
  return Math.round((overlap / tTokens.length) * 35);
}

function extractUsableLyrics(record: LrclibApiRecord): { lyrics: string; hasPlain: boolean } {
  const plain = typeof record.plainLyrics === "string" ? cleanLyricsText(record.plainLyrics) : "";
  if (plain) {
    return { lyrics: plain, hasPlain: true };
  }
  const synced =
    typeof record.syncedLyrics === "string" ? stripLrcTimestamps(record.syncedLyrics) : "";
  return { lyrics: synced, hasPlain: false };
}

export function pickBestLrclibCandidate(
  candidates: LrclibApiRecord[],
  target: { trackName?: string; artistName?: string; durationSec?: number | null },
): LrclibApiRecord | null {
  if (candidates.length === 0) return null;

  const usableWithLyrics = candidates.filter((c) => extractUsableLyrics(c).lyrics.length > 0);
  const pool =
    usableWithLyrics.length > 0
      ? usableWithLyrics
      : candidates.filter((c) => c.instrumental === true);

  if (pool.length === 0) return null;

  let best: LrclibApiRecord | null = null;
  let bestScore = -Infinity;

  for (const candidate of pool) {
    let score = 0;
    const candTrack = candidate.trackName ?? candidate.name ?? "";
    const candArtist = candidate.artistName ?? "";

    if (target.trackName) {
      score += tokenOverlapScore(candTrack, target.trackName);
    }
    if (target.artistName) {
      score += tokenOverlapScore(candArtist, target.artistName);
    }

    if (
      typeof target.durationSec === "number" &&
      typeof candidate.duration === "number" &&
      Number.isFinite(candidate.duration)
    ) {
      const diff = Math.abs(candidate.duration - target.durationSec);
      if (diff <= 3) score += 25;
      else if (diff <= 15) score += 12;
      else if (diff > 45) score -= 10;
    }

    if (extractUsableLyrics(candidate).hasPlain) {
      score += 5;
    }

    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }

  return best;
}

function toLyricsMatch(record: LrclibApiRecord, fallbackTitle: string): LyricsMatch | null {
  const { lyrics } = extractUsableLyrics(record);
  const instrumental = Boolean(record.instrumental) && lyrics.length === 0;
  if (!lyrics && !instrumental) {
    return null;
  }

  const trackName = normalizeSpaces(record.trackName ?? record.name ?? fallbackTitle);
  const artistName = normalizeSpaces(record.artistName ?? "Unknown Artist") || "Unknown Artist";
  const albumRaw = typeof record.albumName === "string" ? normalizeSpaces(record.albumName) : "";

  return {
    trackName: trackName || fallbackTitle,
    artistName,
    albumName: albumRaw || null,
    lyrics,
    instrumental,
    source: "lrclib",
  };
}

interface CacheEntry {
  value: LyricsMatch;
  expiresAt: number;
}

export class LrclibClient implements LyricsProvider {
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly maxCacheEntries: number;
  private readonly now: () => number;
  private readonly logger?: Logger;
  private readonly userAgent: string;
  private readonly cache = new Map<string, CacheEntry>();

  constructor(options: LrclibClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = Math.max(200, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    this.cacheTtlMs = Math.max(0, options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS);
    this.maxCacheEntries = Math.max(1, options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES);
    this.now = options.now ?? (() => Date.now());
    this.logger = options.logger;
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  }

  async lookupTrack(input: LyricsLookupTrackInput): Promise<LyricsMatch | null> {
    const meta = parseTrackMetadataForLyrics(input);
    if (!meta.trackName) return null;

    const cacheKey = `track:${meta.artistName.toLowerCase()}|${meta.trackName.toLowerCase()}|${meta.durationSec ?? ""}`;
    const cached = this.getFromCache(cacheKey);
    if (cached) return cached;

    let match: LyricsMatch | null = null;

    // Stage 1: exact /api/get when both artist & track are known
    if (meta.artistName) {
      const params = new URLSearchParams({
        track_name: meta.trackName,
        artist_name: meta.artistName,
      });
      if (meta.durationSec !== null) {
        params.set("duration", String(meta.durationSec));
      }
      const exact = await this.fetchJson<LrclibApiRecord>(`${LRCLIB_BASE_URL}/get?${params.toString()}`);
      if (exact && !Array.isArray(exact)) {
        match = toLyricsMatch(exact, meta.trackName);
      }
    }

    // Stage 2: structured /api/search with track_name + artist_name
    if (!match && meta.artistName) {
      const params = new URLSearchParams({
        track_name: meta.trackName,
        artist_name: meta.artistName,
      });
      const results = await this.fetchJson<LrclibApiRecord[]>(
        `${LRCLIB_BASE_URL}/search?${params.toString()}`,
      );
      if (Array.isArray(results)) {
        const picked = pickBestLrclibCandidate(results, meta);
        if (picked) {
          match = toLyricsMatch(picked, meta.trackName);
        }
      }
    }

    // Stage 3: broad /api/search?q=... fallback
    if (!match) {
      const combinedQuery = meta.artistName ? `${meta.artistName} ${meta.trackName}` : meta.trackName;
      const broad = await this.searchByQuery(combinedQuery, meta);
      if (broad) {
        match = broad;
      } else if (meta.artistName && !meta.artistFromDashSplit) {
        // Uploader/channel might be a fan channel rather than the real recording artist
        match = await this.searchByQuery(meta.trackName, {
          trackName: meta.trackName,
          durationSec: meta.durationSec,
        });
      }
    }

    if (match) {
      this.setCache(cacheKey, match);
      return { ...match };
    }
    return null;
  }

  async lookupQuery(query: string): Promise<LyricsMatch | null> {
    const cleaned = normalizeSpaces(query);
    if (!cleaned) return null;

    const split = splitArtistTrackDash(cleaned);
    if (split) {
      return this.lookupTrack({ title: cleaned });
    }

    const cacheKey = `query:${cleaned.toLowerCase()}`;
    const cached = this.getFromCache(cacheKey);
    if (cached) return cached;

    const match = await this.searchByQuery(cleaned, { trackName: cleaned });
    if (match) {
      this.setCache(cacheKey, match);
      return { ...match };
    }
    return null;
  }

  private async searchByQuery(
    q: string,
    target: { trackName?: string; artistName?: string; durationSec?: number | null },
  ): Promise<LyricsMatch | null> {
    const params = new URLSearchParams({ q });
    const results = await this.fetchJson<LrclibApiRecord[]>(
      `${LRCLIB_BASE_URL}/search?${params.toString()}`,
    );
    if (!Array.isArray(results)) return null;

    const picked = pickBestLrclibCandidate(results, target);
    return picked ? toLyricsMatch(picked, target.trackName ?? q) : null;
  }

  private async fetchJson<T>(url: string): Promise<T | null> {
    try {
      const response = await this.fetchImpl(url, {
        headers: {
          Accept: "application/json",
          "User-Agent": this.userAgent,
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!response.ok) {
        this.logger?.debug("LRCLIB returned non-OK response", {
          url,
          status: response.status,
        });
        return null;
      }

      return (await response.json()) as T;
    } catch (error) {
      this.logger?.debug("LRCLIB request failed", {
        url,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private getFromCache(key: string): LyricsMatch | null {
    if (this.cacheTtlMs <= 0) return null;
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= this.now()) {
      this.cache.delete(key);
      return null;
    }
    this.cache.delete(key);
    this.cache.set(key, entry);
    return { ...entry.value };
  }

  private setCache(key: string, value: LyricsMatch): void {
    if (this.cacheTtlMs <= 0) return;
    this.cache.delete(key);
    this.cache.set(key, {
      value: { ...value },
      expiresAt: this.now() + this.cacheTtlMs,
    });
    while (this.cache.size > this.maxCacheEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      this.cache.delete(oldestKey);
    }
  }
}
