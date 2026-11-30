import test from "node:test";
import assert from "node:assert/strict";
import { MuzakDatabase } from "../src/db/database.js";
import { HistoryRepository } from "../src/db/historyRepository.js";
import type { MusicTrack } from "../src/types/music.js";

function sampleTrack(id: string, requesterId = "u1", requesterTag = "Alice"): MusicTrack {
  return {
    encoded: `enc-${id}`,
    identifier: id,
    title: `Song ${id}`,
    author: "Channel",
    uri: `https://www.youtube.com/watch?v=${id}`,
    durationMs: 200_000,
    artworkUrl: `https://img.youtube.com/vi/${id}/hqdefault.jpg`,
    isStream: false,
    isSeekable: true,
    sourceName: "youtube",
    requester: { id: requesterId, tag: requesterTag },
  };
}

test("HistoryRepository persists and queries tracks in reverse chronological order per guild", () => {
  const db = new MuzakDatabase(":memory:");
  try {
    const repo = new HistoryRepository(db.db);

    const id1 = repo.recordPlay("guild-1", sampleTrack("a", "alice", "Alice"), 1000);
    const id2 = repo.recordPlay("guild-1", sampleTrack("b", "bob", "Bob"), 2000);
    const id3 = repo.recordPlay("guild-2", sampleTrack("other", "carol", "Carol"), 2500);
    const id4 = repo.recordPlay("guild-1", sampleTrack("c", "alice", "Alice"), 3000);

    assert.ok(id1 < id2 && id2 < id3 && id3 < id4);

    const g1Recent = repo.getRecent("guild-1", 10);
    assert.deepEqual(
      g1Recent.map((r) => r.track.identifier),
      ["c", "b", "a"],
    );

    const olderThanLatest = repo.getOlderThan("guild-1", id4, 10);
    assert.deepEqual(
      olderThanLatest.map((r) => r.track.identifier),
      ["b", "a"],
    );

    const bobTracks = repo.getByRequester("guild-1", "bob", 10);
    assert.equal(bobTracks.length, 1);
    assert.equal(bobTracks[0]?.track.identifier, "b");
    assert.equal(bobTracks[0]?.track.encoded, "enc-b");

    const g2Recent = repo.getRecent("guild-2", 10);
    assert.deepEqual(
      g2Recent.map((r) => r.track.identifier),
      ["other"],
    );

    // getById is scoped to guildId
    const fetched = repo.getById("guild-1", id2);
    assert.equal(fetched?.track.identifier, "b");
    assert.equal(repo.getById("guild-2", id2), null);
  } finally {
    db.close();
  }
});

test("HistoryRepository searchRecentDistinct deduplicates, matches tokens, Unicode, and URLs", () => {
  const db = new MuzakDatabase(":memory:");
  try {
    const repo = new HistoryRepository(db.db);

    const track = (id: string, title: string, author: string, uri?: string): MusicTrack => ({
      ...sampleTrack(id),
      title,
      author,
      uri: uri ?? `https://www.youtube.com/watch?v=${id}`,
    });

    repo.recordPlay("g1", track("old-id", "Daft Punk - Instant Crush", "Daft Punk"), 1000);
    repo.recordPlay("g1", track("v1", "Şebnem Ferah - Sigara", "Şebnem Ferah"), 2000);
    repo.recordPlay("g1", track("v2", "Around the World", "Daft Punk"), 3000);
    // Re-play old-id later so it moves to the most recent position and is deduplicated
    repo.recordPlay("g1", track("old-id", "Daft Punk - Instant Crush", "Daft Punk"), 4000);
    repo.recordPlay("g1", track("v3", "My Love Will Never Die", "Claire Wyndham"), 5000);
    repo.recordPlay("g2", track("other-guild", "Daft Punk - Aerodynamic", "Daft Punk"), 6000);

    // Empty query returns distinct tracks in reverse chronological order scoped to guild
    const empty = repo.searchRecentDistinct("g1", "", 10);
    assert.deepEqual(
      empty.map((r) => r.track.identifier),
      ["v3", "old-id", "v2", "v1"],
    );

    // Multi-token match across author + title + prefix priority
    const daft = repo.searchRecentDistinct("g1", "daft around", 10);
    assert.deepEqual(
      daft.map((r) => r.track.identifier),
      ["v2"],
    );

    // Prefix on title/author ranks before substring-only matches
    const aroundVsCrush = repo.searchRecentDistinct("g1", "daft", 10);
    assert.deepEqual(
      aroundVsCrush.map((r) => r.track.identifier),
      ["old-id", "v2"],
    );

    // Unicode case-insensitive match
    const unicodeMatch = repo.searchRecentDistinct("g1", "şebnem", 10);
    assert.deepEqual(
      unicodeMatch.map((r) => r.track.identifier),
      ["v1"],
    );

    // URL / videoId matching
    const urlMatch = repo.searchRecentDistinct("g1", "watch?v=v3", 10);
    assert.deepEqual(
      urlMatch.map((r) => r.track.identifier),
      ["v3"],
    );
  } finally {
    db.close();
  }
});
