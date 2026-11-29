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
