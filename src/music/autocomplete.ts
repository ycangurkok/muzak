import type { AutocompleteChoice, MusicTrack } from "../types/music.js";
import type { Logger } from "../utils/logger.js";
import { parseSpotifyUrl, type FetchLike } from "./spotify.js";
import { isHttpUrl, parseMusicQuery } from "./youtube.js";

export const MAX_DISCORD_CHOICE_LENGTH = 100;
export const MAX_DISCORD_CHOICES = 25;
export const DEFAULT_AUTOCOMPLETE_LIMIT = 10;
export const MAX_HISTORY_CHOICES_WHEN_TYPING = 5;
export const MIN_YOUTUBE_SUGGEST_QUERY_LENGTH = 2;

const YOUTUBE_SUGGEST_ENDPOINT =
  "https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q=";
const URL_SCHEME_PREFIX_RE = /^(?:https?:\/\/|spotify:)/i;
const DEFAULT_SUGGEST_TIMEOUT_MS = 1_200;
const DEFAULT_CACHE_TTL_MS = 60_000;
const DEFAULT_MAX_CACHE_ENTRIES = 200;

export interface YouTubeSuggestFetcher {
  suggest(query: string): Promise<string[]>;
}

export interface YouTubeSuggestClientOptions {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  cacheTtlMs?: number;
  maxCacheEntries?: number;
  now?: () => number;
  logger?: Logger;
}

interface SuggestCacheEntry {
  suggestions: string[];
  expiresAt: number;
}

function normalizeSpaces(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function isUrlLikeQuery(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) return false;
  if (URL_SCHEME_PREFIX_RE.test(trimmed)) return true;
  return isHttpUrl(trimmed) || parseSpotifyUrl(trimmed) !== null;
}

export function truncateDisplay(text: string, maxLen = MAX_DISCORD_CHOICE_LENGTH): string {
  const cleaned = normalizeSpaces(text);
  if (maxLen <= 0) return "";
  if (cleaned.length <= maxLen) return cleaned;
  if (maxLen === 1) return "…";
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}

export function truncateValue(text: string, maxLen = MAX_DISCORD_CHOICE_LENGTH): string {
  const cleaned = normalizeSpaces(text);
  if (maxLen <= 0) return "";
  if (cleaned.length <= maxLen) return cleaned;
  return cleaned.slice(0, maxLen).trimEnd();
}

export function formatHistoryChoice(track: MusicTrack): AutocompleteChoice | null {
  const title = normalizeSpaces(track.title);
  if (!title) return null;

  const author = normalizeSpaces(track.author);
  const authorLower = author.toLowerCase();
  const includeAuthor =
    author.length > 0 &&
    authorLower !== "unknown" &&
    authorLower !== "unknown artist" &&
    !title.toLowerCase().includes(authorLower);

  const label = includeAuthor ? `🕘 ${title} — ${author}` : `🕘 ${title}`;
  const name = truncateDisplay(label, MAX_DISCORD_CHOICE_LENGTH);

  const rawUri = track.uri.trim();
  let value = "";
  if (rawUri && isHttpUrl(rawUri)) {
    const normalizedUri = parseMusicQuery(rawUri).normalizedQuery;
    if (normalizedUri.length > 0 && normalizedUri.length <= MAX_DISCORD_CHOICE_LENGTH) {
      value = normalizedUri;
    }
  }
  if (!value && rawUri.length > 0 && rawUri.length <= MAX_DISCORD_CHOICE_LENGTH) {
    value = rawUri;
  }
  if (!value) {
    value = truncateValue(title, MAX_DISCORD_CHOICE_LENGTH);
  }

  if (!name || !value) return null;
  return { name, value };
}

export function formatYouTubeSuggestionChoice(suggestion: string): AutocompleteChoice | null {
  const cleaned = normalizeSpaces(suggestion);
  if (!cleaned) return null;

  const name = truncateDisplay(`🔍 ${cleaned}`, MAX_DISCORD_CHOICE_LENGTH);
  const value = truncateValue(cleaned, MAX_DISCORD_CHOICE_LENGTH);
  if (!name || !value) return null;

  return { name, value };
}

export interface BuildAutocompleteChoicesParams {
  query: string;
  historyTracks: MusicTrack[];
  youtubeSuggestions: string[];
  limit?: number;
}

export function buildPlayAutocompleteChoices(
  params: BuildAutocompleteChoicesParams,
): AutocompleteChoice[] {
  const maxChoices = Math.max(
    1,
    Math.min(MAX_DISCORD_CHOICES, Math.floor(params.limit ?? DEFAULT_AUTOCOMPLETE_LIMIT)),
  );
  const normalizedQuery = normalizeSpaces(params.query);
  const isEmptyQuery = normalizedQuery.length === 0;
  const isUrlQuery = !isEmptyQuery && isUrlLikeQuery(normalizedQuery);
  const historyCap = isEmptyQuery
    ? maxChoices
    : Math.min(MAX_HISTORY_CHOICES_WHEN_TYPING, maxChoices);

  const choices: AutocompleteChoice[] = [];
  const seenValues = new Set<string>();
  const seenTitles = new Set<string>();

  // Pin the user's exact typed search string at index 0 so Enter submits it by default
  if (!isEmptyQuery && !isUrlQuery) {
    const exactQueryChoice = formatYouTubeSuggestionChoice(normalizedQuery);
    if (exactQueryChoice) {
      seenValues.add(exactQueryChoice.value.toLowerCase());
      choices.push(exactQueryChoice);
    }
  }

  let addedHistory = 0;
  for (const track of params.historyTracks) {
    if (addedHistory >= historyCap || choices.length >= maxChoices) break;
    const choice = formatHistoryChoice(track);
    if (!choice) continue;

    const valueKey = choice.value.toLowerCase();
    const titleKey = normalizeSpaces(track.title).toLowerCase();
    if (seenValues.has(valueKey)) continue;

    seenValues.add(valueKey);
    if (titleKey) {
      seenTitles.add(titleKey);
    }
    choices.push(choice);
    addedHistory++;
  }

  if (!isEmptyQuery) {
    for (const suggestion of params.youtubeSuggestions) {
      if (choices.length >= maxChoices) break;
      const choice = formatYouTubeSuggestionChoice(suggestion);
      if (!choice) continue;

      const valueKey = choice.value.toLowerCase();
      if (seenValues.has(valueKey) || seenTitles.has(valueKey)) continue;

      seenValues.add(valueKey);
      seenTitles.add(valueKey);
      choices.push(choice);
    }
  }

  return choices;
}

function parseSuggestResponse(payload: unknown): string[] {
  if (!Array.isArray(payload) || payload.length < 2) {
    return [];
  }
  const rawList = payload[1];
  if (!Array.isArray(rawList)) {
    return [];
  }

  const results: string[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    if (typeof item !== "string") continue;
    const cleaned = normalizeSpaces(item);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(cleaned);
  }
  return results;
}

/**
 * Fetches live YouTube search query suggestions using Google's public suggest endpoint,
 * bounded by an aggressive timeout and backed by an in-memory LRU TTL cache + in-flight dedup.
 */
export class YouTubeSuggestClient implements YouTubeSuggestFetcher {
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly maxCacheEntries: number;
  private readonly now: () => number;
  private readonly logger?: Logger;
  private readonly cache = new Map<string, SuggestCacheEntry>();
  private readonly inFlight = new Map<string, Promise<string[]>>();

  constructor(options: YouTubeSuggestClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = Math.max(100, options.timeoutMs ?? DEFAULT_SUGGEST_TIMEOUT_MS);
    this.cacheTtlMs = Math.max(0, options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS);
    this.maxCacheEntries = Math.max(1, options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES);
    this.now = options.now ?? (() => Date.now());
    this.logger = options.logger;
  }

  async suggest(query: string): Promise<string[]> {
    const normalized = normalizeSpaces(query);
    if (normalized.length < MIN_YOUTUBE_SUGGEST_QUERY_LENGTH || isUrlLikeQuery(normalized)) {
      return [];
    }

    const key = normalized.toLowerCase();
    const cached = this.getFromCache(key);
    if (cached !== null) {
      return cached;
    }

    const pending = this.inFlight.get(key);
    if (pending) {
      return pending;
    }

    const promise = this.fetchRemote(normalized, key).finally(() => {
      this.inFlight.delete(key);
    });
    this.inFlight.set(key, promise);
    return promise;
  }

  private getFromCache(key: string): string[] | null {
    if (this.cacheTtlMs <= 0) return null;
    const entry = this.cache.get(key);
    if (!entry) return null;

    if (entry.expiresAt <= this.now()) {
      this.cache.delete(key);
      return null;
    }

    // Refresh LRU order
    this.cache.delete(key);
    this.cache.set(key, entry);
    return [...entry.suggestions];
  }

  private setCache(key: string, suggestions: string[]): void {
    if (this.cacheTtlMs <= 0) return;

    const currentTime = this.now();
    this.cache.delete(key);
    this.cache.set(key, {
      suggestions: [...suggestions],
      expiresAt: currentTime + this.cacheTtlMs,
    });

    while (this.cache.size > this.maxCacheEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      this.cache.delete(oldestKey);
    }
  }

  private async fetchRemote(normalizedQuery: string, cacheKey: string): Promise<string[]> {
    const url = `${YOUTUBE_SUGGEST_ENDPOINT}${encodeURIComponent(normalizedQuery)}`;
    try {
      const response = await this.fetchImpl(url, {
        headers: {
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!response.ok) {
        this.logger?.debug("YouTube suggest request returned non-OK status", {
          status: response.status,
          query: normalizedQuery,
        });
        return [];
      }

      const payload: unknown = await response.json();
      const suggestions = parseSuggestResponse(payload);
      this.setCache(cacheKey, suggestions);
      return [...suggestions];
    } catch (error) {
      this.logger?.debug("YouTube suggest request failed", {
        query: normalizedQuery,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }
}
