import test from "node:test";
import assert from "node:assert/strict";
import {
  PlayerCardManager,
  type CardMessageHandle,
  type CardMessagePayload,
} from "../src/discord/playerCardManager.js";
import type { LoopMode, MusicTrack, QueueSnapshot } from "../src/types/music.js";
import type { Logger } from "../src/utils/logger.js";

const silentLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

function makeTrack(id: string, title = `Song ${id}`): MusicTrack {
  return {
    encoded: `enc-${id}`,
    identifier: id,
    title,
    author: `Artist ${id}`,
    uri: `https://www.youtube.com/watch?v=${id}`,
    durationMs: 180_000,
    artworkUrl: null,
    isStream: false,
    isSeekable: true,
    sourceName: "youtube",
    requester: { id: "u1", tag: "Alice#0001" },
  };
}

interface RecordedEdit {
  id: string;
  payload: CardMessagePayload;
}

function createMockHarness(initialQueue?: Partial<QueueSnapshot>) {
  const queue: QueueSnapshot = {
    current: null,
    upcoming: [],
    previous: [],
    paused: false,
    loopMode: "off" as LoopMode,
    playing: false,
    ...initialQueue,
  };

  const sentMessages: Array<{ id: string; channelId: string; payload: CardMessagePayload }> = [];
  const edits: RecordedEdit[] = [];
  const deletedIds: string[] = [];
  const lastMessageIdByChannel = new Map<string, string | null>();
  let failEditForId: string | null = null;
  let failDeleteForId: string | null = null;
  let seq = 0;

  const makeHandle = (id: string, channelId = "tc-1", withDelete = true): CardMessageHandle => ({
    id,
    channelId,
    edit: async (payload: CardMessagePayload) => {
      if (failEditForId === id) {
        throw new Error("Unknown Message");
      }
      edits.push({ id, payload });
      return makeHandle(id, channelId, withDelete);
    },
    ...(withDelete
      ? {
          delete: async () => {
            if (failDeleteForId === id) {
              throw new Error("Missing Permissions");
            }
            deletedIds.push(id);
          },
        }
      : {}),
  });

  const manager = new PlayerCardManager({
    getChannel: async (channelId) => ({
      lastMessageId: lastMessageIdByChannel.get(channelId) ?? null,
      send: async (payload) => {
        const id = `sent-${++seq}`;
        sentMessages.push({ id, channelId, payload });
        lastMessageIdByChannel.set(channelId, id);
        return makeHandle(id, channelId);
      },
    }),
    getQueue: () => ({
      ...queue,
      upcoming: [...queue.upcoming],
      previous: [...queue.previous],
    }),
    logger: silentLogger,
  });

  return {
    queue,
    sentMessages,
    edits,
    deletedIds,
    lastMessageIdByChannel,
    makeHandle,
    manager,
    setFailEditForId(id: string | null) {
      failEditForId = id;
    },
    setFailDeleteForId(id: string | null) {
      failDeleteForId = id;
    },
  };
}

test("PlayerCardManager deduplicates concurrent onTrackStart during /play and updates in place on auto-advance", async () => {
  const { queue, sentMessages, edits, makeHandle, manager } = createMockHarness();
  const track1 = makeTrack("t1", "First Song");
  const track2 = makeTrack("t2", "Second Song");
  const track3 = makeTrack("t3", "Third Song");

  // Simulate /play starting track1 while Lavalink emits trackStart concurrently
  let releaseCommand!: () => void;
  const commandGate = new Promise<void>((resolve) => {
    releaseCommand = resolve;
  });
  let startedInsideCommand!: () => void;
  const commandEntered = new Promise<void>((resolve) => {
    startedInsideCommand = resolve;
  });

  const cmdPromise = manager.runCommand("g1", async (scope) => {
    startedInsideCommand();
    await commandGate;
    queue.current = track1;
    queue.playing = true;
    queue.upcoming = [track2, track3];
    await scope.register(makeHandle("msg-1"), track1);
  });

  await commandEntered;
  const start1Promise = manager.onTrackStart("g1", track1, "tc-1");
  releaseCommand();
  await Promise.all([cmdPromise, start1Promise]);

  // Same track -> zero duplicate edits or channel sends
  assert.equal(edits.length, 0);
  assert.equal(sentMessages.length, 0);
  assert.equal(manager.hasActiveCard("g1"), true);

  // Single-track loop repeats track1 -> also skipped cleanly
  await manager.onTrackStart("g1", track1, "tc-1");
  assert.equal(edits.length, 0);

  // Natural auto-advance to track2 -> edits msg-1 in place with track2 & Up Next: 1 track
  queue.current = track2;
  queue.upcoming = [track3];
  await manager.onTrackStart("g1", track2, "tc-1");

  assert.equal(edits.length, 1);
  assert.equal(edits[0]!.id, "msg-1");
  const embed2 = edits[0]!.payload.embeds?.[0]?.toJSON();
  assert.equal(embed2?.title, "Now Playing");
  assert.ok(embed2?.description?.includes("Second Song"));
  assert.ok(embed2?.fields?.some((f) => f.name === "Up Next" && f.value === "1 track"));
  assert.equal(edits[0]!.payload.components.length, 1);

  // Auto-advance to final track3 -> edits msg-1 again (no Up Next field)
  queue.current = track3;
  queue.upcoming = [];
  await manager.onTrackStart("g1", track3, "tc-1");

  assert.equal(edits.length, 2);
  assert.equal(edits[1]!.id, "msg-1");
  const embed3 = edits[1]!.payload.embeds?.[0]?.toJSON();
  assert.ok(embed3?.description?.includes("Third Song"));
  assert.equal(embed3?.fields?.some((f) => f.name === "Up Next"), false);
});

test("PlayerCardManager strips buttons on fallback when delete fails and deletes old card when retiring", async () => {
  const { edits, deletedIds, makeHandle, manager, setFailDeleteForId } = createMockHarness();
  const track1 = makeTrack("t1");
  const track2 = makeTrack("t2");
  const track3 = makeTrack("t3");

  await manager.runCommand("g1", async (scope) => {
    await scope.register(makeHandle("msg-old"), track1);
  });
  await manager.runCommand("g1", async (scope) => {
    await scope.register(makeHandle("msg-mid"), track2);
  });
  assert.deepEqual(deletedIds, ["msg-old"]);
  assert.equal(edits.length, 0);

  // When delete throws, fall back to stripping buttons from the previous card
  setFailDeleteForId("msg-mid");
  await manager.runCommand("g1", async (scope) => {
    await scope.register(makeHandle("msg-new"), track3);
  });
  assert.equal(edits.length, 1);
  assert.equal(edits[0]!.id, "msg-mid");
  assert.deepEqual(edits[0]!.payload.components, []);
});

test("PlayerCardManager floats card to bottom when buried or switching channels, and edits in place when already last", async () => {
  const {
    queue,
    sentMessages,
    edits,
    deletedIds,
    lastMessageIdByChannel,
    makeHandle,
    manager,
  } = createMockHarness();
  const track1 = makeTrack("t1", "Song One");
  const track2 = makeTrack("t2", "Song Two");
  const track3 = makeTrack("t3", "Song Three");

  queue.current = track1;
  queue.playing = true;
  await manager.runCommand("g1", async (scope) => {
    await scope.register(makeHandle("msg-1", "tc-1"), track1);
  });

  // 1. Card is already lastMessageId -> auto-advance edits in place without deleting/reposting
  lastMessageIdByChannel.set("tc-1", "msg-1");
  queue.current = track2;
  await manager.onTrackStart("g1", track2, "tc-1");
  assert.equal(edits.length, 1);
  assert.equal(sentMessages.length, 0);
  assert.equal(deletedIds.length, 0);

  // 2. Chat messages bury msg-1 -> auto-advance deletes msg-1 and posts fresh card at bottom
  lastMessageIdByChannel.set("tc-1", "other-user-chat-msg");
  queue.current = track3;
  await manager.onTrackStart("g1", track3, "tc-1");
  assert.equal(deletedIds.includes("msg-1"), true);
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0]!.id, "sent-1");
  assert.equal(sentMessages[0]!.channelId, "tc-1");

  // 3. Command invoked from another text channel tc-2 -> moves card to tc-2 and deletes sent-1
  await manager.syncActiveCard("g1", {
    actionNote: "Paused by Alice#0001",
    channelId: "tc-2",
    floatIfBuried: true,
  });
  assert.equal(deletedIds.includes("sent-1"), true);
  assert.equal(sentMessages.length, 2);
  assert.equal(sentMessages[1]!.channelId, "tc-2");

  // 4. ensureIfMissing creates a fresh public card when none is currently tracked
  queue.current = null;
  await manager.onQueueEnd("g1");
  assert.equal(manager.hasActiveCard("g1"), false);
  queue.current = track1;
  await manager.syncActiveCard("g1", {
    actionNote: "Seeked to 1:00 by Alice#0001",
    positionMsOverride: 60_000,
    channelId: "tc-2",
    ensureIfMissing: true,
  });
  assert.equal(sentMessages.length, 3);
  assert.equal(manager.hasActiveCard("g1"), true);
});

test("PlayerCardManager falls back to sending a fresh card if the tracked message was deleted", async () => {
  const { queue, sentMessages, edits, makeHandle, manager, setFailEditForId } =
    createMockHarness();
  const track1 = makeTrack("t1", "Deleted Card Track");
  const track2 = makeTrack("t2", "Recovered Track");

  queue.current = track1;
  await manager.runCommand("g1", async (scope) => {
    await scope.register(makeHandle("deleted-msg", "tc-99"), track1);
  });

  setFailEditForId("deleted-msg");
  queue.current = track2;
  await manager.onTrackStart("g1", track2, "tc-99");

  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0]!.channelId, "tc-99");
  assert.ok(sentMessages[0]!.payload.embeds?.[0]?.toJSON().description?.includes("Recovered Track"));

  // Subsequent track advance edits the newly sent message
  const track3 = makeTrack("t3", "Track Three");
  queue.current = track3;
  await manager.onTrackStart("g1", track3, "tc-99");
  assert.equal(edits.length, 1);
  assert.equal(edits[0]!.id, "sent-1");
});

test("PlayerCardManager syncActiveCard updates state once per change and onQueueEnd finalizes once", async () => {
  const { queue, edits, makeHandle, manager } = createMockHarness();
  const track1 = makeTrack("t1", "Sync Song");

  queue.current = track1;
  queue.playing = true;
  await manager.runCommand("g1", async (scope) => {
    await scope.register(makeHandle("msg-1"), track1);
  });

  // Pause state update
  queue.paused = true;
  queue.loopMode = "single";
  await manager.syncActiveCard("g1", "Paused by Alice#0001");
  assert.equal(edits.length, 1);
  const syncedJson = edits[0]!.payload.embeds?.[0]?.toJSON();
  assert.equal(syncedJson?.title, "Paused");
  assert.ok(syncedJson?.fields?.some((f) => f.name === "Loop" && f.value.includes("Single")));

  // Identical state/note skips redundant edit
  await manager.syncActiveCard("g1", "Paused by Alice#0001");
  assert.equal(edits.length, 1);

  // Queue end removes buttons and stops tracking
  queue.current = null;
  queue.playing = false;
  queue.paused = false;
  await manager.onQueueEnd("g1");
  assert.equal(edits.length, 2);
  const finishedJson = edits[1]!.payload.embeds?.[0]?.toJSON();
  assert.equal(finishedJson?.title, "Playback Finished");
  assert.ok(finishedJson?.description?.includes("Last played:"));
  assert.deepEqual(edits[1]!.payload.components, []);
  assert.equal(manager.hasActiveCard("g1"), false);

  // Repeated onQueueEnd is a no-op
  await manager.onQueueEnd("g1");
  assert.equal(edits.length, 2);
});
