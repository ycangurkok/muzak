import type { MusicTrack, TrackRequesterInfo } from "../types/music.js";

export const AUTOPLAY_REQUESTER: TrackRequesterInfo = {
  id: "autoplay",
  tag: "Autoplay",
};

export const MAX_AUTOPLAY_DURATION_MS = 15 * 60_000;

const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

const TITLE_NOISE_RE =
  /(\(|\[)\s*(official\s*(music\s*)?(video|audio|lyric\s*video|visualizer)|lyrics?|audio|hd|4k|hq|remastered(\s*\d{4})?|explicit)\s*(\)|\])/gi;

export function extractYouTubeVideoId(
  track: Pick<MusicTrack, "identifier" | "uri" | "sourceName">,
): string | null {
  if (
    track.sourceName.toLowerCase().includes("youtube") &&
    YOUTUBE_VIDEO_ID_RE.test(track.identifier.trim())
  ) {
    return track.identifier.trim();
  }

  if (track.uri) {
    try {
      const parsed = new URL(track.uri);
      const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
      if (host === "youtu.be") {
        const id = parsed.pathname.slice(1).split("/")[0] ?? "";
        if (YOUTUBE_VIDEO_ID_RE.test(id)) return id;
      }
      if (host === "youtube.com" || host === "music.youtube.com" || host.endsWith(".youtube.com")) {
        const vParam = parsed.searchParams.get("v") ?? "";
        if (YOUTUBE_VIDEO_ID_RE.test(vParam)) return vParam;

        const pathMatch = parsed.pathname.match(/\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{11})/);
        if (pathMatch?.[1]) return pathMatch[1];
      }
    } catch {
      // Ignore malformed URI
    }
  }

  return null;
}

export function buildAutoplayQuery(seedTrack: MusicTrack): { query: string; source?: string } {
  const videoId = extractYouTubeVideoId(seedTrack);
  if (videoId) {
    return { query: `https://www.youtube.com/watch?v=${videoId}&list=RD${videoId}` };
  }

  const cleanAuthor = seedTrack.author.replace(/\s*-\s*topic$/i, "").trim();
  const baseQuery = cleanAuthor && cleanAuthor.toLowerCase() !== "unknown artist"
    ? `${cleanAuthor} - ${seedTrack.title}`
    : seedTrack.title;
  return { query: baseQuery, source: "ytmsearch" };
}

export function normalizeTrackTitleForDedup(title: string): string {
  return title
    .toLowerCase()
    .replace(TITLE_NOISE_RE, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function pickAutoplayTracks(
  candidates: readonly MusicTrack[],
  excludedIds: ReadonlySet<string>,
  excludedTitles: ReadonlySet<string>,
  maxCount = 1,
): MusicTrack[] {
  const limit = Math.max(0, Math.floor(maxCount));
  if (limit === 0) return [];

  const picked: MusicTrack[] = [];
  const seenIds = new Set(excludedIds);
  const seenTitles = new Set(excludedTitles);

  for (const track of candidates) {
    if (track.isStream) continue;
    if (track.durationMs > MAX_AUTOPLAY_DURATION_MS) continue;
    if (seenIds.has(track.identifier)) continue;

    const normTitle = normalizeTrackTitleForDedup(track.title);
    if (normTitle && seenTitles.has(normTitle)) continue;

    seenIds.add(track.identifier);
    if (normTitle) seenTitles.add(normTitle);
    picked.push(track);

    if (picked.length >= limit) break;
  }

  return picked;
}
