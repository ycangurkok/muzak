import test from "node:test";
import assert from "node:assert/strict";
import { TrackCache } from "../src/music/trackCache.js";
import type { MusicTrack, TrackSearchResult } from "../src/types/music.js";

function makeTrack(id: string, isStream = false): MusicTrack {
  return {
    encoded: `encoded-${id}`,
    identifier: id,
    title: `Track ${id}`,
    author: "Artist",
    uri: `https://www.youtube.com/watch?v=${id}`,
    durationMs: 180_000,
    artworkUrl: null,
    isStream,
    isSeekable: !isStream,
    sourceName: "youtube",
    requester: { id: "user-1", tag: "Alice#0001" },
  };
}

function makeResult(id: string, isStream = false): TrackSearchResult {
  return {
    loadType: "track",
    tracks: [makeTrack(id, isStream)],
    playlistName: null,
    exceptionMessage: null,
  };
}

test("TrackCache returns cloned tracks with updated requester on hit", () => {
  const cache = new TrackCache(60_000, 10);
  cache.set("yt:1", makeResult("1"));

  const hit = cache.get("yt:1", { id: "user-2", tag: "Bob#0002" });
  assert.ok(hit);
  assert.equal(hit.tracks[0]?.identifier, "1");
  assert.deepEqual(hit.tracks[0]?.requester, { id: "user-2", tag: "Bob#0002" });

  // Original cached entry must not be mutated
  const hit2 = cache.get("yt:1", { id: "user-3", tag: "Carol#0003" });
  assert.deepEqual(hit2?.tracks[0]?.requester, { id: "user-3", tag: "Carol#0003" });
});

test("TrackCache expires entries past TTL", () => {
  let now = 1_000;
  const cache = new TrackCache(5_000, 10, () => now);
  cache.set("yt:1", makeResult("1"));

  now = 5_999;
  assert.ok(cache.get("yt:1", { id: "u", tag: "U" }));

  now = 6_000;
  assert.equal(cache.get("yt:1", { id: "u", tag: "U" }), null);
  assert.equal(cache.size, 0);
});

test("TrackCache evicts least recently used entry when full", () => {
  const cache = new TrackCache(60_000, 2);
  cache.set("k1", makeResult("1"));
  cache.set("k2", makeResult("2"));

  // Access k1 so k2 becomes least recently used
  assert.ok(cache.get("k1", { id: "u", tag: "U" }));

  cache.set("k3", makeResult("3"));
  assert.equal(cache.size, 2);
  assert.ok(cache.get("k1", { id: "u", tag: "U" }));
  assert.equal(cache.get("k2", { id: "u", tag: "U" }), null);
  assert.ok(cache.get("k3", { id: "u", tag: "U" }));
});

test("TrackCache ignores live streams, empty, and error results", () => {
  const cache = new TrackCache(60_000, 10);
  cache.set("live", makeResult("live", true));
  cache.set("empty", { loadType: "empty", tracks: [], playlistName: null, exceptionMessage: null });
  cache.set("err", {
    loadType: "error",
    tracks: [],
    playlistName: null,
    exceptionMessage: "boom",
  });

  assert.equal(cache.size, 0);
});
