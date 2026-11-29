const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtu.be",
]);

const TRACKING_PARAMS = new Set(["si", "feature", "pp", "ab_channel", "usp"]);

export interface ParsedQuery {
  raw: string;
  normalizedQuery: string;
  cacheKey: string;
  isUrl: boolean;
  isYouTubeUrl: boolean;
  isPlaylistUrl: boolean;
  videoId: string | null;
  playlistId: string | null;
}

export function isHttpUrl(input: string): boolean {
  try {
    const url = new URL(input);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function parseMusicQuery(input: string): ParsedQuery {
  const trimmed = input.trim();
  if (!isHttpUrl(trimmed)) {
    const collapsed = trimmed.replace(/\s+/g, " ");
    return {
      raw: trimmed,
      normalizedQuery: collapsed,
      cacheKey: `search:${collapsed.toLowerCase()}`,
      isUrl: false,
      isYouTubeUrl: false,
      isPlaylistUrl: false,
      videoId: null,
      playlistId: null,
    };
  }

  const url = new URL(trimmed);
  const host = url.hostname.toLowerCase();
  const isYouTubeUrl = YOUTUBE_HOSTS.has(host);

  if (!isYouTubeUrl) {
    return {
      raw: trimmed,
      normalizedQuery: trimmed,
      cacheKey: `url:${trimmed}`,
      isUrl: true,
      isYouTubeUrl: false,
      isPlaylistUrl: false,
      videoId: null,
      playlistId: null,
    };
  }

  for (const param of TRACKING_PARAMS) {
    url.searchParams.delete(param);
  }

  let videoId: string | null = null;
  const playlistId = url.searchParams.get("list")?.trim() || null;

  if (host === "youtu.be" || host === "www.youtu.be") {
    const seg = url.pathname.split("/").filter(Boolean)[0];
    if (seg) videoId = seg;
  } else if (url.pathname === "/watch") {
    videoId = url.searchParams.get("v")?.trim() || null;
  } else if (url.pathname.startsWith("/shorts/") || url.pathname.startsWith("/live/") || url.pathname.startsWith("/embed/")) {
    const seg = url.pathname.split("/").filter(Boolean)[1];
    if (seg) videoId = seg;
  }

  const isPlaylistUrl =
    url.pathname === "/playlist" || (playlistId !== null && videoId === null);

  let normalizedQuery: string;
  if (isPlaylistUrl && playlistId) {
    normalizedQuery = `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`;
  } else if (videoId && playlistId && url.searchParams.has("list")) {
    // Watch link inside a playlist: preserve list param so YouTube playlist loading works if desired
    normalizedQuery = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&list=${encodeURIComponent(playlistId)}`;
  } else if (videoId) {
    normalizedQuery = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
  } else {
    normalizedQuery = url.toString();
  }

  return {
    raw: trimmed,
    normalizedQuery,
    cacheKey: `yt:${normalizedQuery}`,
    isUrl: true,
    isYouTubeUrl: true,
    isPlaylistUrl: playlistId !== null,
    videoId,
    playlistId,
  };
}
