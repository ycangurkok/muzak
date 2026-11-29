import test from "node:test";
import assert from "node:assert/strict";
import { isHttpUrl, parseMusicQuery } from "../src/music/youtube.js";

test("isHttpUrl recognizes http/https URLs and rejects plain text", () => {
  assert.equal(isHttpUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), true);
  assert.equal(isHttpUrl("http://youtu.be/dQw4w9WgXcQ"), true);
  assert.equal(isHttpUrl("daft punk around the world"), false);
  assert.equal(isHttpUrl("ftp://example.com/song.mp3"), false);
});

test("parseMusicQuery normalizes youtube.com and youtu.be links to the same cache key", () => {
  const watch = parseMusicQuery(
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=tracking123&feature=share",
  );
  const short = parseMusicQuery("https://youtu.be/dQw4w9WgXcQ?si=abc999");
  const music = parseMusicQuery("https://music.youtube.com/watch?v=dQw4w9WgXcQ");

  assert.equal(watch.isUrl, true);
  assert.equal(watch.isYouTubeUrl, true);
  assert.equal(watch.isPlaylistUrl, false);
  assert.equal(watch.videoId, "dQw4w9WgXcQ");
  assert.equal(watch.normalizedQuery, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(short.normalizedQuery, watch.normalizedQuery);
  assert.equal(music.normalizedQuery, watch.normalizedQuery);
  assert.equal(short.cacheKey, watch.cacheKey);
  assert.equal(music.cacheKey, watch.cacheKey);
});

test("parseMusicQuery handles shorts and playlist URLs", () => {
  const shorts = parseMusicQuery("https://www.youtube.com/shorts/abc123XYZ?si=1");
  assert.equal(shorts.isYouTubeUrl, true);
  assert.equal(shorts.videoId, "abc123XYZ");
  assert.equal(shorts.normalizedQuery, "https://www.youtube.com/watch?v=abc123XYZ");

  const playlist = parseMusicQuery("https://www.youtube.com/playlist?list=PL12345&si=xyz");
  assert.equal(playlist.isYouTubeUrl, true);
  assert.equal(playlist.isPlaylistUrl, true);
  assert.equal(playlist.playlistId, "PL12345");
  assert.equal(playlist.normalizedQuery, "https://www.youtube.com/playlist?list=PL12345");

  const watchWithList = parseMusicQuery(
    "https://www.youtube.com/watch?v=vid1&list=PL999&si=track",
  );
  assert.equal(watchWithList.isPlaylistUrl, true);
  assert.equal(watchWithList.videoId, "vid1");
  assert.equal(watchWithList.playlistId, "PL999");
  assert.equal(
    watchWithList.normalizedQuery,
    "https://www.youtube.com/watch?v=vid1&list=PL999",
  );
});

test("parseMusicQuery normalizes plain text search queries", () => {
  const q1 = parseMusicQuery("  Lofi   Hip Hop  ");
  const q2 = parseMusicQuery("lofi hip hop");
  assert.equal(q1.isUrl, false);
  assert.equal(q1.isYouTubeUrl, false);
  assert.equal(q1.normalizedQuery, "Lofi Hip Hop");
  assert.equal(q1.cacheKey, q2.cacheKey);
});
