import {
  MusicError,
  type MusicTrack,
  type TrackRequesterInfo,
  type TrackSearchResult,
} from "../types/music.js";

export type SpotifyEntityType = "track" | "playlist" | "album";

export interface ParsedSpotifyUrl {
  type: SpotifyEntityType | "shortlink";
  id: string;
  normalizedUrl: string;
  cacheKey: string;
}

export interface SpotifyTrackMeta {
  identifier: string;
  title: string;
  author: string;
  durationMs: number;
  uri: string;
  artworkUrl: string | null;
}

export interface SpotifyResolvedCollection {
  kind: SpotifyEntityType;
  name: string | null;
  artworkUrl: string | null;
  items: SpotifyTrackMeta[];
}

export type FetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

const SPOTIFY_WEB_HOSTS = new Set(["open.spotify.com", "play.spotify.com"]);
const SPOTIFY_SHORT_HOSTS = new Set(["spotify.link", "spoti.fi"]);
const SPOTIFY_URI_RE = /^spotify:(track|playlist|album):([A-Za-z0-9]+)$/i;
const NEXT_DATA_RE =
  /<script\s+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i;

const DURATION_TOLERANCE_MS = 3_000;
const WIDE_DURATION_TOLERANCE_MS = 10_000;
const REQUEST_TIMEOUT_MS = 10_000;

const UNWANTED_VARIANTS = [
  "cover",
  "karaoke",
  "instrumental",
  "sped up",
  "slowed",
  "nightcore",
  "8d audio",
  "tribute",
  "piano version",
  "acoustic",
  "8 bit",
  "remix",
  "live",
];

const NOISE_BRACKET_RE =
  /\s*[\(\[]\s*(?:feat\.?|ft\.?|featuring|with|official\s*(?:music\s*)?(?:video|audio|visualizer)|lyrics?|lyric\s*video|audio|remaster(?:ed)?(?:\s*\d{4})?|hq|hd|explicit|clean|album\s*version|single\s*version|radio\s*edit|bonus\s*track)[^\)\]]*[\)\]]/gi;
const NOISE_FEAT_TRAIL_RE = /\s+(?:feat\.?|ft\.?)\s+.+$/i;

function normalizeSpaces(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function isSpotifyUrl(input: string): boolean {
  return parseSpotifyUrl(input) !== null;
}

export function parseSpotifyUrl(input: string): ParsedSpotifyUrl | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  const uriMatch = SPOTIFY_URI_RE.exec(trimmed);
  if (uriMatch) {
    const type = uriMatch[1]!.toLowerCase() as SpotifyEntityType;
    const id = uriMatch[2]!;
    const normalizedUrl = `https://open.spotify.com/${type}/${id}`;
    return {
      type,
      id,
      normalizedUrl,
      cacheKey: `spotify:${type}:${id}`,
    };
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return null;
  }

  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter(Boolean);

  if (SPOTIFY_SHORT_HOSTS.has(host)) {
    const slug = segments[0];
    if (!slug) return null;
    const normalizedUrl = `https://${host}/${slug}`;
    return {
      type: "shortlink",
      id: slug,
      normalizedUrl,
      cacheKey: `spotify:shortlink:${host}:${slug}`,
    };
  }

  if (!SPOTIFY_WEB_HOSTS.has(host)) {
    return null;
  }

  // Strip optional regional prefix like /intl-tr/track/<id>
  let offset = 0;
  if (segments[0] && /^intl-[a-z]{2}(?:-[a-z0-9]+)?$/i.test(segments[0])) {
    offset = 1;
  }

  // Also support /embed/track/<id> links if pasted directly
  if (segments[offset]?.toLowerCase() === "embed") {
    offset += 1;
  }

  const kindRaw = segments[offset]?.toLowerCase();
  const id = segments[offset + 1];
  if (!kindRaw || !id) return null;

  if (kindRaw !== "track" && kindRaw !== "playlist" && kindRaw !== "album") {
    return null;
  }

  const normalizedUrl = `https://open.spotify.com/${kindRaw}/${id}`;
  return {
    type: kindRaw,
    id,
    normalizedUrl,
    cacheKey: `spotify:${kindRaw}:${id}`,
  };
}

function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripCoreTitleNoise(value: string): string {
  let cleaned = value;
  // Iteratively strip trailing/nested noise tags like "(Remastered 2006) (feat. Shara Nelson)"
  for (let i = 0; i < 3; i += 1) {
    const next = cleaned.replace(NOISE_BRACKET_RE, "");
    if (next === cleaned) break;
    cleaned = next;
  }
  cleaned = cleaned.replace(NOISE_FEAT_TRAIL_RE, "");
  return normalizeText(cleaned);
}

function normalizeChannelAuthor(value: string): string {
  const stripped = value
    .replace(/\s*-\s*topic\s*$/i, "")
    .replace(/\s*vevo\s*$/i, "")
    .replace(/\s+official\s*$/i, "");
  return normalizeText(stripped);
}

function splitArtists(author: string): string[] {
  return author
    .split(/(?:,|;|&|\bfeat\.?\b|\bft\.?\b)/i)
    .map((part) => normalizeText(part))
    .filter((part) => part.length > 0 && part !== "unknown artist");
}

function compact(value: string): string {
  return value.replace(/\s+/g, "");
}

function matchesArtistName(haystack: string, artist: string): boolean {
  if (!haystack || !artist) return false;
  if (haystack === artist) return true;
  if (haystack.includes(artist)) return true;
  const compactHaystack = compact(haystack);
  const compactArtist = compact(artist);
  return compactArtist.length >= 3 && compactHaystack.includes(compactArtist);
}

export function buildSpotifySearchQuery(item: SpotifyTrackMeta): string {
  const title = normalizeSpaces(item.title);
  const primaryArtist = normalizeSpaces(item.author.split(/[,;]/)[0] ?? "");
  if (!primaryArtist || primaryArtist.toLowerCase() === "unknown artist") {
    return title;
  }
  return `${primaryArtist} - ${title}`;
}

export function pickBestMatchingTrack(
  candidates: readonly MusicTrack[],
  target: SpotifyTrackMeta,
): MusicTrack | null {
  if (candidates.length === 0) return null;

  const fullTargetTitle = normalizeText(target.title);
  const coreTargetTitle = stripCoreTitleNoise(target.title) || fullTargetTitle;
  const targetTitleTokens = coreTargetTitle.split(" ").filter(Boolean);

  const targetArtists = splitArtists(target.author);
  const primaryArtist = targetArtists[0] ?? null;
  const secondaryArtists = targetArtists.slice(1);
  const hasDuration = target.durationMs > 0;

  let bestTrack: MusicTrack | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;

  for (const candidate of candidates) {
    const fullCandTitle = normalizeText(candidate.title);
    const coreCandTitle = stripCoreTitleNoise(candidate.title) || fullCandTitle;

    // 1. Title parity check
    let titleScore = 0;
    if (coreCandTitle && coreTargetTitle) {
      if (coreCandTitle === coreTargetTitle) {
        titleScore = 50;
      } else if (
        coreCandTitle.includes(coreTargetTitle) ||
        fullCandTitle.includes(coreTargetTitle) ||
        (coreCandTitle.length >= 3 && coreTargetTitle.includes(coreCandTitle))
      ) {
        titleScore = 35;
      } else if (targetTitleTokens.length > 0) {
        const candWords = new Set(fullCandTitle.split(" ").filter(Boolean));
        const overlapCount = targetTitleTokens.filter((tok) => candWords.has(tok)).length;
        if (overlapCount / targetTitleTokens.length >= 0.6) {
          titleScore = 20;
        }
      }
    }

    if (titleScore === 0) {
      continue;
    }

    // 2. Artist parity check
    const candAuthor = normalizeChannelAuthor(candidate.author);
    let artistScore = 0;
    let hasArtistMatch = false;

    if (!primaryArtist) {
      hasArtistMatch = true;
    } else if (matchesArtistName(candAuthor, primaryArtist)) {
      artistScore = 100;
      hasArtistMatch = true;
    } else if (matchesArtistName(fullCandTitle, primaryArtist)) {
      artistScore = 60;
      hasArtistMatch = true;
    } else if (secondaryArtists.some((sec) => matchesArtistName(candAuthor, sec))) {
      artistScore = 40;
      hasArtistMatch = true;
    }

    if (!hasArtistMatch) {
      continue;
    }

    // 3. Duration bonus
    let durationScore = 0;
    if (hasDuration && candidate.durationMs > 0) {
      const durationDiff = Math.abs(candidate.durationMs - target.durationMs);
      if (durationDiff <= DURATION_TOLERANCE_MS) {
        durationScore = 15;
      } else if (durationDiff <= WIDE_DURATION_TOLERANCE_MS) {
        durationScore = 6;
      }
    }

    // 4. Unwanted variant penalty (only if keyword is not part of the target title)
    let variantPenalty = 0;
    const candCombined = `${fullCandTitle} ${candAuthor}`;
    for (const variant of UNWANTED_VARIANTS) {
      if (candCombined.includes(variant) && !fullTargetTitle.includes(variant)) {
        variantPenalty += 40;
      }
    }

    const totalScore = artistScore + titleScore + durationScore - variantPenalty;
    if (totalScore > bestScore) {
      bestScore = totalScore;
      bestTrack = candidate;
    }
  }

  return bestTrack;
}

export type TrackSearchFn = (
  query: string,
  requester: TrackRequesterInfo,
  source?: string,
) => Promise<TrackSearchResult>;

export async function resolveSpotifyTrackWithSearch(
  searchFn: TrackSearchFn,
  item: SpotifyTrackMeta,
  requester: TrackRequesterInfo,
): Promise<MusicTrack | null> {
  const primaryQuery = buildSpotifySearchQuery(item);

  const trySearch = async (query: string, source: string): Promise<MusicTrack | null> => {
    const result = await searchFn(query, requester, source);
    if (result.loadType === "error" || result.loadType === "empty" || result.tracks.length === 0) {
      return null;
    }
    const matched = pickBestMatchingTrack(result.tracks, item);
    if (!matched) return null;
    return {
      ...matched,
      artworkUrl: matched.artworkUrl ?? item.artworkUrl,
    };
  };

  // Step A: YouTube Music with "PrimaryArtist - Title"
  const ytmMatch = await trySearch(primaryQuery, "ytmsearch");
  if (ytmMatch) return ytmMatch;

  // Step B: Standard YouTube search with "PrimaryArtist - Title"
  const ytMatch = await trySearch(primaryQuery, "ytsearch");
  if (ytMatch) return ytMatch;

  // Step C: Multi-artist fallback with full artist list if different
  const cleanTitle = normalizeSpaces(item.title);
  const cleanAuthor = normalizeSpaces(item.author);
  const fullQuery =
    cleanAuthor && cleanAuthor.toLowerCase() !== "unknown artist"
      ? `${cleanTitle} ${cleanAuthor}`
      : cleanTitle;

  if (fullQuery !== primaryQuery) {
    const fullMatch = await trySearch(fullQuery, "ytsearch");
    if (fullMatch) return fullMatch;
  }

  return null;
}

interface EmbedImage {
  url?: string;
}

interface EmbedArtist {
  name?: string;
}

interface EmbedTrackItem {
  uri?: string;
  uid?: string;
  title?: string;
  subtitle?: string;
  duration?: number;
}

interface EmbedEntity {
  type?: string;
  name?: string;
  title?: string;
  duration?: number;
  artists?: EmbedArtist[];
  visualIdentity?: { image?: EmbedImage[] };
  coverArt?: { sources?: EmbedImage[] };
  trackList?: EmbedTrackItem[];
}

function extractEntityFromEmbedHtml(html: string): EmbedEntity | null {
  const match = NEXT_DATA_RE.exec(html);
  if (!match?.[1]) return null;

  const parsed = JSON.parse(match[1]) as {
    props?: {
      pageProps?: {
        state?: {
          data?: {
            entity?: EmbedEntity;
          };
        };
      };
    };
  };

  return parsed.props?.pageProps?.state?.data?.entity ?? null;
}

function extractTrackIdFromUri(uri: string | undefined, fallbackUid: string | undefined): string {
  if (uri) {
    const match = /^spotify:track:([A-Za-z0-9]+)$/i.exec(uri.trim());
    if (match?.[1]) return match[1];
  }
  return fallbackUid?.trim() ?? "";
}

function extractArtwork(entity: EmbedEntity): string | null {
  const url =
    entity.visualIdentity?.image?.[0]?.url ??
    entity.coverArt?.sources?.[0]?.url ??
    null;
  return typeof url === "string" && url.length > 0 ? url : null;
}

export class SpotifyMetadataResolver {
  constructor(private readonly fetchFn: FetchLike = fetch) {}

  async resolve(parsed: ParsedSpotifyUrl): Promise<SpotifyResolvedCollection> {
    const target =
      parsed.type === "shortlink"
        ? await this.resolveShortlink(parsed.normalizedUrl)
        : (parsed as ParsedSpotifyUrl & { type: SpotifyEntityType });

    const embedUrl = `https://open.spotify.com/embed/${target.type}/${target.id}`;
    const response = await this.fetchWithTimeout(embedUrl);

    if (!response.ok) {
      if (response.status === 404) {
        throw new MusicError(
          "NO_RESULTS",
          "That Spotify track or playlist was not found (or is private).",
        );
      }
      throw new MusicError(
        "SEARCH_FAILED",
        `Spotify returned HTTP ${response.status} while loading metadata.`,
      );
    }

    const html = await response.text();
    let entity: EmbedEntity | null;
    try {
      entity = extractEntityFromEmbedHtml(html);
    } catch {
      entity = null;
    }

    if (!entity) {
      throw new MusicError(
        "SEARCH_FAILED",
        "Could not parse metadata from Spotify for that link.",
      );
    }

    const artworkUrl = extractArtwork(entity);

    if (target.type === "track") {
      const title = normalizeSpaces(entity.title ?? entity.name ?? "");
      if (!title) {
        throw new MusicError("NO_RESULTS", "Could not find track metadata on Spotify.");
      }

      const artists = (entity.artists ?? [])
        .map((a) => normalizeSpaces(a.name ?? ""))
        .filter(Boolean);

      return {
        kind: "track",
        name: null,
        artworkUrl,
        items: [
          {
            identifier: target.id,
            title,
            author: artists.length > 0 ? artists.join(", ") : "Unknown Artist",
            durationMs: Number(entity.duration) || 0,
            uri: `https://open.spotify.com/track/${target.id}`,
            artworkUrl,
          },
        ],
      };
    }

    const collectionName = normalizeSpaces(entity.name ?? entity.title ?? "") || null;
    const rawTracks = entity.trackList ?? [];
    const items: SpotifyTrackMeta[] = [];

    for (const entry of rawTracks) {
      const title = normalizeSpaces(entry.title ?? "");
      if (!title) continue;
      const author = normalizeSpaces(entry.subtitle ?? "") || "Unknown Artist";
      const identifier = extractTrackIdFromUri(entry.uri, entry.uid);
      const uri = identifier
        ? `https://open.spotify.com/track/${identifier}`
        : target.normalizedUrl;

      items.push({
        identifier,
        title,
        author,
        durationMs: Number(entry.duration) || 0,
        uri,
        artworkUrl,
      });
    }

    if (items.length === 0) {
      throw new MusicError(
        "NO_RESULTS",
        `No playable tracks found in Spotify ${target.type}${collectionName ? ` "${collectionName}"` : ""}.`,
      );
    }

    return {
      kind: target.type,
      name: collectionName,
      artworkUrl,
      items,
    };
  }

  private async resolveShortlink(
    shortUrl: string,
  ): Promise<ParsedSpotifyUrl & { type: SpotifyEntityType }> {
    const response = await this.fetchWithTimeout(shortUrl, { redirect: "follow" });
    const resolved = parseSpotifyUrl(response.url);
    if (!resolved || resolved.type === "shortlink") {
      throw new MusicError(
        "INVALID_QUERY",
        "That Spotify short link did not resolve to a track, playlist, or album.",
      );
    }
    return resolved as ParsedSpotifyUrl & { type: SpotifyEntityType };
  }

  private async fetchWithTimeout(url: string, extraInit?: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      return await this.fetchFn(url, {
        ...extraInit,
        signal: controller.signal,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          ...extraInit?.headers,
        },
      });
    } catch (error) {
      if (error instanceof MusicError) throw error;
      throw new MusicError(
        "SEARCH_FAILED",
        `Failed to fetch Spotify link: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
