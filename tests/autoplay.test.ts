import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAutoplayQuery,
  extractYouTubeVideoId,
  MAX_AUTOPLAY_DURATION_MS,
  normalizeTrackTitleForDedup,
  pickAutoplayTracks,
} from "../src/music/autoplay.js";
import type { MusicTrack } from "../src/types/music.js";

function makeTrack(
  id: string,
  title: string,
  opts: Partial<MusicTrack> = {},
): MusicTrack {
  return {
    encoded: `enc-${id}`,
    identifier: id,
    title,
    author: opts.author ?? "Artist",
    uri: opts.uri ?? `https://www.youtube.com/watch?v=${id}`,
    durationMs: opts.durationMs ?? 200_000,
    artworkUrl: null,
    isStream: opts.isStream ?? false,
    isSeekable: true,
    sourceName: opts.sourceName ?? "youtube",
    requester: { id: "u1", tag: "Alice#0001" },
  };
}

test("extractYouTubeVideoId extracts 11-char IDs from identifiers and URLs", () => {
  assert.equal(
    extractYouTubeVideoId(makeTrack("ZfiSaBxGB9E", "Icarus", { uri: "" })),
    "ZfiSaBxGB9E",
  );
  assert.equal(
    extractYouTubeVideoId(
      makeTrack("custom", "Echo", {
        sourceName: "http",
        uri: "https://youtu.be/6Vcpf1geVfg?t=12",
      }),
    ),
    "6Vcpf1geVfg",
  );
  assert.equal(
    extractYouTubeVideoId(
      makeTrack("0DiWol3AO6WpXZgp0goxAV", "One More Time", {
        sourceName: "spotify",
        uri: "https://open.spotify.com/track/0DiWol3AO6WpXZgp0goxAV",
      }),
    ),
    null,
  );
});

test("buildAutoplayQuery prefers YouTube Mix RD<videoId> and falls back to ytmsearch for non-YouTube", () => {
  const ytQuery = buildAutoplayQuery(makeTrack("ZfiSaBxGB9E", "Icarus"));
  assert.deepEqual(ytQuery, {
    query: "https://www.youtube.com/watch?v=ZfiSaBxGB9E&list=RDZfiSaBxGB9E",
  });

  const nonYtQuery = buildAutoplayQuery(
    makeTrack("sc-1", "Teardrop", {
      author: "Massive Attack - Topic",
      sourceName: "soundcloud",
      uri: "https://soundcloud.com/massiveattack/teardrop",
    }),
  );
  assert.deepEqual(nonYtQuery, {
    query: "Massive Attack - Teardrop",
    source: "ytmsearch",
  });
});

test("normalizeTrackTitleForDedup strips noise tags and pickAutoplayTracks filters duplicates, streams, and long mixes", () => {
  assert.equal(
    normalizeTrackTitleForDedup("STARSET - ECHO (Official Music Video) [HD]"),
    normalizeTrackTitleForDedup("STARSET - ECHO (Audio)"),
  );

  const candidates = [
    makeTrack("seed1111111", "STARSET - ICARUS"), // excluded by ID
    makeTrack("dupTitle111", "Starset - Icarus (Official Video)"), // excluded by title
    makeTrack("live1111111", "Live Radio Stream", { isStream: true }), // excluded stream
    makeTrack("long1111111", "10 Hour Compilation", { durationMs: MAX_AUTOPLAY_DURATION_MS + 1000 }), // excluded too long
    makeTrack("pick1111111", "STARSET - ECHO (Official Music Video)"), // valid #1
    makeTrack("pick2222222", "STARSET - MONSTER"), // valid #2
  ];

  const picked = pickAutoplayTracks(
    candidates,
    new Set(["seed1111111"]),
    new Set([normalizeTrackTitleForDedup("STARSET - ICARUS (Official Audio)")]),
    1,
  );

  assert.equal(picked.length, 1);
  assert.equal(picked[0]?.identifier, "pick1111111");
});
