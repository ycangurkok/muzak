import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSpotifySearchQuery,
  isSpotifyUrl,
  parseSpotifyUrl,
  pickBestMatchingTrack,
  resolveSpotifyTrackWithSearch,
  SpotifyMetadataResolver,
  type FetchLike,
} from "../src/music/spotify.js";
import { MusicError, type MusicTrack } from "../src/types/music.js";

function wrapEmbedHtml(entity: Record<string, unknown>): string {
  const payload = {
    props: {
      pageProps: {
        state: {
          data: {
            entity,
          },
        },
      },
    },
  };
  return `<!doctype html><html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(payload)}</script></body></html>`;
}

function makeCandidate(
  id: string,
  title: string,
  author: string,
  durationMs: number,
): MusicTrack {
  return {
    encoded: `enc-${id}`,
    identifier: id,
    title,
    author,
    uri: `https://www.youtube.com/watch?v=${id}`,
    durationMs,
    artworkUrl: null,
    isStream: false,
    isSeekable: true,
    sourceName: "youtube",
    requester: { id: "u1", tag: "Alice" },
  };
}

test("parseSpotifyUrl handles web URLs, intl paths, URIs, shortlinks, and rejects non-Spotify", () => {
  const track = parseSpotifyUrl(
    "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT?si=abc123",
  );
  assert.deepEqual(track, {
    type: "track",
    id: "4cOdK2wGLETKBW3PvgPWqT",
    normalizedUrl: "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT",
    cacheKey: "spotify:track:4cOdK2wGLETKBW3PvgPWqT",
  });

  const intlPlaylist = parseSpotifyUrl(
    "https://open.spotify.com/intl-tr/playlist/37i9dQZF1DXcBWIGoYBM5M?si=xyz",
  );
  assert.deepEqual(intlPlaylist, {
    type: "playlist",
    id: "37i9dQZF1DXcBWIGoYBM5M",
    normalizedUrl: "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M",
    cacheKey: "spotify:playlist:37i9dQZF1DXcBWIGoYBM5M",
  });

  const album = parseSpotifyUrl("https://play.spotify.com/album/2noRn2Aes5aoNVsU6iWThc");
  assert.equal(album?.type, "album");
  assert.equal(album?.id, "2noRn2Aes5aoNVsU6iWThc");

  const uri = parseSpotifyUrl("spotify:track:4cOdK2wGLETKBW3PvgPWqT");
  assert.deepEqual(uri, track);

  const short = parseSpotifyUrl("https://spotify.link/demoSlug123");
  assert.equal(short?.type, "shortlink");
  assert.equal(short?.id, "demoSlug123");

  assert.equal(isSpotifyUrl("https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT"), true);
  assert.equal(isSpotifyUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), false);
  assert.equal(parseSpotifyUrl("daft punk around the world"), null);
});

test("SpotifyMetadataResolver resolves single tracks, playlists, albums, and shortlinks", async () => {
  const requestedUrls: string[] = [];

  const fakeFetch: FetchLike = async (input) => {
    const url = String(input);
    requestedUrls.push(url);

    if (url === "https://spotify.link/short1") {
      return {
        ok: true,
        status: 200,
        url: "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT?si=1",
        text: async () => "",
      } as Response;
    }

    if (url.endsWith("/embed/track/4cOdK2wGLETKBW3PvgPWqT")) {
      return {
        ok: true,
        status: 200,
        url,
        text: async () =>
          wrapEmbedHtml({
            type: "track",
            title: "Never Gonna\u00a0Give You Up",
            artists: [{ name: "Rick Astley" }, { name: "Feat\u00a0Guest" }],
            duration: 213_573,
            visualIdentity: { image: [{ url: "https://img.example/cover.jpg" }] },
          }),
      } as Response;
    }

    if (url.endsWith("/embed/playlist/PL_TEST")) {
      return {
        ok: true,
        status: 200,
        url,
        text: async () =>
          wrapEmbedHtml({
            type: "playlist",
            name: "Late Night\u00a0Vibes",
            coverArt: { sources: [{ url: "https://img.example/pl.jpg" }] },
            trackList: [
              {
                uri: "spotify:track:t1",
                title: "One More\u00a0Time",
                subtitle: "Daft\u00a0Punk",
                duration: 320_357,
              },
              {
                uri: "spotify:track:t2",
                title: "Midnight City",
                subtitle: "M83",
                duration: 243_000,
              },
            ],
          }),
      } as Response;
    }

    if (url.endsWith("/embed/album/ALB_TEST")) {
      return {
        ok: true,
        status: 200,
        url,
        text: async () =>
          wrapEmbedHtml({
            type: "album",
            name: "Discovery",
            visualIdentity: { image: [{ url: "https://img.example/alb.jpg" }] },
            trackList: [
              {
                uri: "spotify:track:a1",
                title: "Aerodynamic",
                subtitle: "Daft Punk",
                duration: 212_000,
              },
            ],
          }),
      } as Response;
    }

    if (url.endsWith("/embed/playlist/EMPTY")) {
      return {
        ok: true,
        status: 200,
        url,
        text: async () =>
          wrapEmbedHtml({
            type: "playlist",
            name: "Empty",
            trackList: [],
          }),
      } as Response;
    }

    return {
      ok: false,
      status: 404,
      url,
      text: async () => "",
    } as Response;
  };

  const resolver = new SpotifyMetadataResolver(fakeFetch);

  // Single track + whitespace normalization + multiple artists
  const trackRes = await resolver.resolve(
    parseSpotifyUrl("https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT")!,
  );
  assert.equal(trackRes.kind, "track");
  assert.equal(trackRes.items.length, 1);
  assert.equal(trackRes.items[0]?.title, "Never Gonna Give You Up");
  assert.equal(trackRes.items[0]?.author, "Rick Astley, Feat Guest");
  assert.equal(trackRes.items[0]?.durationMs, 213_573);
  assert.equal(trackRes.items[0]?.artworkUrl, "https://img.example/cover.jpg");

  // Shortlink redirect resolution
  const shortRes = await resolver.resolve(parseSpotifyUrl("https://spotify.link/short1")!);
  assert.equal(shortRes.kind, "track");
  assert.equal(shortRes.items[0]?.identifier, "4cOdK2wGLETKBW3PvgPWqT");

  // Playlist
  const playlistRes = await resolver.resolve(
    parseSpotifyUrl("https://open.spotify.com/playlist/PL_TEST")!,
  );
  assert.equal(playlistRes.kind, "playlist");
  assert.equal(playlistRes.name, "Late Night Vibes");
  assert.equal(playlistRes.items.length, 2);
  assert.equal(playlistRes.items[0]?.title, "One More Time");
  assert.equal(playlistRes.items[0]?.author, "Daft Punk");
  assert.equal(playlistRes.items[1]?.uri, "https://open.spotify.com/track/t2");

  // Album
  const albumRes = await resolver.resolve(
    parseSpotifyUrl("https://open.spotify.com/album/ALB_TEST")!,
  );
  assert.equal(albumRes.kind, "album");
  assert.equal(albumRes.name, "Discovery");
  assert.equal(albumRes.items[0]?.title, "Aerodynamic");

  // Empty playlist -> NO_RESULTS
  await assert.rejects(
    () => resolver.resolve(parseSpotifyUrl("https://open.spotify.com/playlist/EMPTY")!),
    (err: unknown) => err instanceof MusicError && err.code === "NO_RESULTS",
  );

  // 404 -> NO_RESULTS
  await assert.rejects(
    () => resolver.resolve(parseSpotifyUrl("https://open.spotify.com/track/MISSING")!),
    (err: unknown) => err instanceof MusicError && err.code === "NO_RESULTS",
  );

  assert.ok(requestedUrls.some((u) => u.includes("/embed/track/4cOdK2wGLETKBW3PvgPWqT")));
});

test("pickBestMatchingTrack enforces strict title + artist parity and buildSpotifySearchQuery formats PrimaryArtist - Title", () => {
  const target = {
    identifier: "sp1",
    title: "One More Time",
    author: "Daft Punk",
    durationMs: 320_000,
    uri: "https://open.spotify.com/track/sp1",
    artworkUrl: null,
  };

  assert.equal(buildSpotifySearchQuery(target), "Daft Punk - One More Time");
  assert.equal(
    buildSpotifySearchQuery({
      ...target,
      title: "Teardrop",
      author: "Massive Attack, Elizabeth Fraser",
    }),
    "Massive Attack - Teardrop",
  );
  assert.equal(
    buildSpotifySearchQuery({ ...target, author: "Unknown Artist" }),
    "One More Time",
  );

  const wrongCover = makeCandidate("bad", "One More Time (Acoustic Cover)", "Random", 190_000);
  const rightOfficial = makeCandidate("good", "One More Time", "Daft Punk", 320_400);
  const picked = pickBestMatchingTrack([wrongCover, rightOfficial], target);
  assert.equal(picked?.identifier, "good");
});

test("pickBestMatchingTrack regression: Teardrop by Massive Attack never matches Release - Topic or other artists", () => {
  const teardropMeta = {
    identifier: "67Hna13dNDkZvBpTXRIaOJ",
    title: "Teardrop",
    author: "Massive Attack, Elizabeth Fraser",
    durationMs: 330_773,
    uri: "https://open.spotify.com/track/67Hna13dNDkZvBpTXRIaOJ",
    artworkUrl: null,
  };

  const wrongReleaseTopic = makeCandidate("lRn5clxpAqw", "Teardrop", "Release - Topic", 316_000);
  const wrongSimpleMinds = makeCandidate("ItrMML_yO80", "Teardrop", "Simple Minds", 334_000);
  const wrongCover = makeCandidate(
    "GPTY6l_PX5k",
    "AURORA covers Massive Attack 'Teardrop' for Like A Version",
    "triple j",
    230_000,
  );
  const wrongArtistWithCredit = makeCandidate(
    "e6ChH7rEhUY",
    "Teardrop (Massive Attack)",
    "Junior Rodriguez",
    206_000,
  );
  const realMassiveAttack = makeCandidate(
    "Tb0MC0jFv6M",
    "Teardrop (feat. Elizabeth Fraser)",
    "Massive Attack",
    331_000,
  );

  const chosen = pickBestMatchingTrack(
    [wrongReleaseTopic, wrongSimpleMinds, wrongCover, wrongArtistWithCredit, realMassiveAttack],
    teardropMeta,
  );
  assert.equal(chosen?.identifier, "Tb0MC0jFv6M");

  // Strict parity gate: if no candidate matches both title AND artist, return null
  const rejected = pickBestMatchingTrack([wrongReleaseTopic, wrongSimpleMinds], teardropMeta);
  assert.equal(rejected, null);
});

test("pickBestMatchingTrack normalizes diacritics, - Topic, and VEVO channels", () => {
  const bjork = pickBestMatchingTrack(
    [makeCandidate("b1", "Joga", "Bjork - Topic", 305_000)],
    {
      identifier: "bj1",
      title: "Jóga",
      author: "Björk",
      durationMs: 305_000,
      uri: "https://open.spotify.com/track/bj1",
      artworkUrl: null,
    },
  );
  assert.equal(bjork?.identifier, "b1");

  const vevo = pickBestMatchingTrack(
    [makeCandidate("r1", "Never Gonna Give You Up (Official Video)", "RickAstleyVEVO", 213_000)],
    {
      identifier: "ra1",
      title: "Never Gonna Give You Up",
      author: "Rick Astley",
      durationMs: 213_573,
      uri: "https://open.spotify.com/track/ra1",
      artworkUrl: null,
    },
  );
  assert.equal(vevo?.identifier, "r1");
});

test("resolveSpotifyTrackWithSearch falls back from ytmsearch when ytmsearch only has wrong artists", async () => {
  const calls: string[] = [];
  const item = {
    identifier: "67Hna13dNDkZvBpTXRIaOJ",
    title: "Teardrop",
    author: "Massive Attack, Elizabeth Fraser",
    durationMs: 330_773,
    uri: "https://open.spotify.com/track/67Hna13dNDkZvBpTXRIaOJ",
    artworkUrl: "https://img.example/mezzanine.jpg",
  };

  const matched = await resolveSpotifyTrackWithSearch(
    async (query, _requester, source) => {
      calls.push(`${source}:${query}`);
      if (source === "ytmsearch") {
        return {
          loadType: "search",
          tracks: [makeCandidate("lRn5clxpAqw", "Teardrop", "Release - Topic", 316_000)],
          playlistName: null,
          exceptionMessage: null,
        };
      }
      return {
        loadType: "search",
        tracks: [makeCandidate("3h-JYx76QNM", "Teardrop", "Massive Attack", 331_000)],
        playlistName: null,
        exceptionMessage: null,
      };
    },
    item,
    { id: "u1", tag: "Alice" },
  );

  assert.equal(matched?.identifier, "3h-JYx76QNM");
  assert.equal(matched?.artworkUrl, "https://img.example/mezzanine.jpg");
  assert.deepEqual(calls, [
    "ytmsearch:Massive Attack - Teardrop",
    "ytsearch:Massive Attack - Teardrop",
  ]);
});
