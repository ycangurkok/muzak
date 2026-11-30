import test from "node:test";
import assert from "node:assert/strict";
import {
  LrclibClient,
  parseTrackMetadataForLyrics,
  splitLyricsIntoPages,
  stripLrcTimestamps,
} from "../src/music/lyrics.js";

test("parseTrackMetadataForLyrics strips YouTube noise and cleans artist/title", () => {
  assert.deepEqual(
    parseTrackMetadataForLyrics({
      title: "Deftones - Passenger (Official Audio) [HD]",
      author: "Deftones - Topic",
      durationMs: 368_400,
    }),
    {
      artistName: "Deftones",
      trackName: "Passenger",
      durationSec: 368,
      artistFromDashSplit: true,
    },
  );

  assert.deepEqual(
    parseTrackMetadataForLyrics({
      title: "Teardrop",
      author: "Massive Attack - Topic",
      durationMs: 329_000,
    }),
    {
      artistName: "Massive Attack",
      trackName: "Teardrop",
      durationSec: 329,
      artistFromDashSplit: false,
    },
  );

  assert.deepEqual(
    parseTrackMetadataForLyrics({
      title: "Song ft. Guest (Lyrics)",
      author: "ArtistVEVO",
      durationMs: 210_000,
    }),
    {
      artistName: "Artist",
      trackName: "Song",
      durationSec: 210,
      artistFromDashSplit: false,
    },
  );

  assert.deepEqual(
    parseTrackMetadataForLyrics({
      title: "Artist — Title (Remastered 2021) | Official Music Video",
      author: "Unknown Artist",
    }),
    {
      artistName: "Artist",
      trackName: "Title",
      durationSec: null,
      artistFromDashSplit: true,
    },
  );
});

test("stripLrcTimestamps removes synced timestamps and normalizes blank lines", () => {
  const lrc = [
    "[00:12.34] First line here",
    "[00:15.678][01:02.00] Second line here",
    "",
    "",
    "",
    "[00:22.10] Next verse line",
  ].join("\n");

  assert.equal(
    stripLrcTimestamps(lrc),
    "First line here\nSecond line here\n\nNext verse line",
  );
});

test("splitLyricsIntoPages splits long multi-stanza lyrics on boundaries within limit", () => {
  const stanza = "Line one of the verse\nLine two of the verse\nLine three of the verse";
  const lyrics = Array.from({ length: 12 }, (_, idx) => `[Verse ${idx + 1}]\n${stanza}`).join(
    "\n\n",
  );

  const pages = splitLyricsIntoPages(lyrics, 350);
  assert.ok(pages.length >= 3);
  for (const page of pages) {
    assert.ok(page.length <= 350, `Expected page length <= 350, got ${page.length}`);
    assert.ok(page.length > 0);
  }
  // Splitting on stanza boundaries should not cut mid-line
  assert.equal(pages.join("\n\n"), lyrics);
});

test("LrclibClient resolves exact /get matches, falls back to /search with synced lyrics, handles instrumentals, and caches cleanly", async () => {
  let fakeNow = 10_000;
  const requests: Array<{ url: string; userAgent: string | null }> = [];

  const client = new LrclibClient({
    now: () => fakeNow,
    cacheTtlMs: 60_000,
    userAgent: "MuzakTest/1.0",
    fetchImpl: async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      requests.push({ url, userAgent: headers.get("user-agent") });

      const parsed = new URL(url);
      if (parsed.pathname === "/api/get") {
        const track = parsed.searchParams.get("track_name");
        const artist = parsed.searchParams.get("artist_name");
        if (artist === "Deftones" && track === "Passenger") {
          return new Response(
            JSON.stringify({
              trackName: "Passenger",
              artistName: "Deftones",
              albumName: "White Pony",
              duration: 368,
              instrumental: false,
              plainLyrics: "Here I lay still and breathless\nJust like always",
              syncedLyrics: null,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ statusCode: 404 }), { status: 404 });
      }

      if (parsed.pathname === "/api/search") {
        const track = parsed.searchParams.get("track_name");
        const q = parsed.searchParams.get("q");
        if (track === "Teardrop") {
          return new Response(
            JSON.stringify([
              {
                trackName: "Teardrop (Remix)",
                artistName: "Other Artist",
                duration: 200,
                instrumental: false,
                plainLyrics: "Wrong match",
              },
              {
                trackName: "Teardrop",
                artistName: "Massive Attack",
                albumName: "Mezzanine",
                duration: 330,
                instrumental: false,
                plainLyrics: null,
                syncedLyrics: "[00:10.00] Love, love is a verb\n[00:14.50] Love is a doing word",
              },
            ]),
            { status: 200 },
          );
        }
        if (q === "orion metallica") {
          return new Response(
            JSON.stringify([
              {
                trackName: "Orion",
                artistName: "Metallica",
                albumName: "Master of Puppets",
                duration: 507,
                instrumental: true,
                plainLyrics: "",
                syncedLyrics: null,
              },
            ]),
            { status: 200 },
          );
        }
      }

      return new Response("[]", { status: 200 });
    },
  });

  // Stage 1: exact /api/get hit + User-Agent + TTL cache
  const passenger = await client.lookupTrack({
    title: "Deftones - Passenger (Official Audio)",
    author: "Deftones",
    durationMs: 368_000,
  });
  assert.deepEqual(passenger, {
    trackName: "Passenger",
    artistName: "Deftones",
    albumName: "White Pony",
    lyrics: "Here I lay still and breathless\nJust like always",
    instrumental: false,
    source: "lrclib",
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.userAgent, "MuzakTest/1.0");
  assert.ok(requests[0]?.url.includes("/api/get?"));

  // Cached hit avoids network
  fakeNow += 5_000;
  await client.lookupTrack({
    title: "Deftones - Passenger",
    author: "Deftones",
    durationMs: 368_000,
  });
  assert.equal(requests.length, 1);

  // Dash-style manual query uses exact lookup too
  const dashQuery = await client.lookupQuery("Deftones - Passenger");
  assert.equal(dashQuery?.trackName, "Passenger");
  assert.equal(dashQuery?.artistName, "Deftones");

  // Stage 2: /api/get 404 falls back to /api/search and strips syncedLyrics timestamps
  const teardrop = await client.lookupTrack({
    title: "Teardrop",
    author: "Massive Attack - Topic",
    durationMs: 329_000,
  });
  assert.deepEqual(teardrop, {
    trackName: "Teardrop",
    artistName: "Massive Attack",
    albumName: "Mezzanine",
    lyrics: "Love, love is a verb\nLove is a doing word",
    instrumental: false,
    source: "lrclib",
  });

  // Freeform query handles instrumental tracks cleanly
  const orion = await client.lookupQuery("orion metallica");
  assert.deepEqual(orion, {
    trackName: "Orion",
    artistName: "Metallica",
    albumName: "Master of Puppets",
    lyrics: "",
    instrumental: true,
    source: "lrclib",
  });

  // Errors return null cleanly without throwing
  let failCalls = 0;
  const failingClient = new LrclibClient({
    fetchImpl: async () => {
      failCalls++;
      throw new Error("timeout");
    },
  });
  assert.equal(await failingClient.lookupQuery("anything"), null);
  assert.equal(await failingClient.lookupQuery("anything"), null);
  assert.equal(failCalls, 2);
});
