import test from "node:test";
import assert from "node:assert/strict";
import { MuzakDatabase } from "../src/db/database.js";
import { HistoryRepository } from "../src/db/historyRepository.js";
import { MusicService } from "../src/music/musicService.js";
import { TrackCache } from "../src/music/trackCache.js";
import {
  MusicError,
  type CreatePlayerParams,
  type GuildPlayerAdapter,
  type MusicTrack,
  type PlayerManagerAdapter,
  type TrackRequesterInfo,
  type TrackSearchResult,
} from "../src/types/music.js";
import type { Logger } from "../src/utils/logger.js";

const silentLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

function makeTrack(
  id: string,
  requester: TrackRequesterInfo = { id: "u1", tag: "Alice" },
  opts?: { durationMs?: number; isStream?: boolean; isSeekable?: boolean },
): MusicTrack {
  const isStream = opts?.isStream ?? false;
  return {
    encoded: `enc-${id}`,
    identifier: id,
    title: `Song ${id}`,
    author: "Test Artist",
    uri: `https://www.youtube.com/watch?v=${id}`,
    durationMs: opts?.durationMs ?? 210_000,
    artworkUrl: null,
    isStream,
    isSeekable: opts?.isSeekable ?? !isStream,
    sourceName: "youtube",
    requester,
  };
}

class FakeGuildPlayer implements GuildPlayerAdapter {
  readonly guildId: string;
  voiceChannelId: string | null;
  textChannelId: string | null;
  connected = false;
  playing = false;
  paused = false;
  positionMs = 0;
  currentTrack: MusicTrack | null = null;
  private upcoming: MusicTrack[] = [];
  private previous: MusicTrack[] = [];
  destroyed = false;

  connectCalls = 0;
  searchCalls = 0;
  playNextCalls = 0;

  constructor(
    params: CreatePlayerParams,
    private readonly hooks: {
      onConnect?: () => Promise<void>;
      onSearch: (query: string, requester: TrackRequesterInfo, source?: string) => Promise<TrackSearchResult>;
      onTrackStart?: (guildId: string, track: MusicTrack) => void;
      onDestroy: (guildId: string) => void;
    },
  ) {
    this.guildId = params.guildId;
    this.voiceChannelId = params.voiceChannelId;
    this.textChannelId = params.textChannelId;
  }

  get upcomingTracks(): readonly MusicTrack[] {
    return this.upcoming;
  }

  get previousTracks(): readonly MusicTrack[] {
    return this.previous;
  }

  async connect(): Promise<void> {
    this.connectCalls += 1;
    if (this.hooks.onConnect) {
      await this.hooks.onConnect();
    }
    this.connected = true;
  }

  async setVoiceChannel(voiceChannelId: string): Promise<void> {
    this.voiceChannelId = voiceChannelId;
    this.connected = true;
  }

  setTextChannel(textChannelId: string): void {
    this.textChannelId = textChannelId;
  }

  async search(
    query: string,
    requester: TrackRequesterInfo,
    source?: string,
  ): Promise<TrackSearchResult> {
    this.searchCalls += 1;
    return this.hooks.onSearch(query, requester, source);
  }

  async enqueue(tracks: MusicTrack | MusicTrack[], index?: number): Promise<void> {
    const list = Array.isArray(tracks) ? tracks : [tracks];
    if (index === undefined) {
      this.upcoming.push(...list);
    } else {
      this.upcoming.splice(index, 0, ...list);
    }
  }

  async playNext(): Promise<void> {
    this.playNextCalls += 1;
    const next = this.upcoming.shift() ?? null;
    if (!next) {
      this.currentTrack = null;
      this.playing = false;
      this.paused = false;
      return;
    }
    this.currentTrack = next;
    this.playing = true;
    this.paused = false;
    this.hooks.onTrackStart?.(this.guildId, next);
  }

  async playTrackNow(track: MusicTrack): Promise<void> {
    // Mirrors Lavalink replace behavior: TrackEnd(reason=replaced) does NOT push old current to previous
    this.currentTrack = track;
    this.playing = true;
    this.paused = false;
    this.hooks.onTrackStart?.(this.guildId, track);
  }

  async skip(): Promise<void> {
    if (this.currentTrack) {
      this.previous.unshift(this.currentTrack);
    }
    const next = this.upcoming.shift() ?? null;
    if (next) {
      this.currentTrack = next;
      this.playing = true;
      this.paused = false;
      this.hooks.onTrackStart?.(this.guildId, next);
    } else {
      this.currentTrack = null;
      this.playing = false;
      this.paused = false;
    }
  }

  async shiftPrevious(): Promise<MusicTrack | null> {
    return this.previous.shift() ?? null;
  }

  async pause(): Promise<void> {
    this.paused = true;
  }

  async resume(): Promise<void> {
    this.paused = false;
  }

  async seek(positionMs: number): Promise<void> {
    this.positionMs = positionMs;
  }

  async stopAndClear(): Promise<void> {
    if (this.currentTrack) {
      this.previous.unshift(this.currentTrack);
    }
    this.currentTrack = null;
    this.upcoming = [];
    this.playing = false;
    this.paused = false;
    this.positionMs = 0;
  }

  clearInMemoryPrevious(): void {
    this.previous = [];
  }

  async destroy(): Promise<void> {
    this.destroyed = true;
    this.connected = false;
    this.playing = false;
    this.paused = false;
    this.currentTrack = null;
    this.upcoming = [];
    this.previous = [];
    this.hooks.onDestroy(this.guildId);
  }
}

class FakePlayerManager implements PlayerManagerAdapter {
  usable = true;
  readonly players = new Map<string, FakeGuildPlayer>();

  constructor(
    private readonly hooks: {
      onConnect?: () => Promise<void>;
      onSearch: (query: string, requester: TrackRequesterInfo, source?: string) => Promise<TrackSearchResult>;
      onTrackStart?: (guildId: string, track: MusicTrack) => void;
    },
  ) {}

  hasUsableNode(): boolean {
    return this.usable;
  }

  getPlayer(guildId: string): FakeGuildPlayer | undefined {
    return this.players.get(guildId);
  }

  createPlayer(params: CreatePlayerParams): FakeGuildPlayer {
    const player = new FakeGuildPlayer(params, {
      ...this.hooks,
      onDestroy: (id) => {
        this.players.delete(id);
      },
    });
    this.players.set(params.guildId, player);
    return player;
  }
}

function createHarness(overrides?: {
  onConnect?: () => Promise<void>;
  onSearch?: (query: string, requester: TrackRequesterInfo, source?: string) => Promise<TrackSearchResult>;
}) {
  const db = new MuzakDatabase(":memory:");
  const history = new HistoryRepository(db.db);
  const trackCache = new TrackCache(300_000, 100);

  let service!: MusicService;

  const defaultSearch = async (query: string, requester: TrackRequesterInfo): Promise<TrackSearchResult> => {
    const match = query.match(/v=([^&]+)/);
    const id = match?.[1] ?? query;
    return {
      loadType: "track",
      tracks: [makeTrack(id, requester)],
      playlistName: null,
      exceptionMessage: null,
    };
  };

  const players = new FakePlayerManager({
    onConnect: overrides?.onConnect,
    onSearch: overrides?.onSearch ?? defaultSearch,
    onTrackStart: (guildId, track) => service.recordTrackStarted(guildId, track),
  });

  service = new MusicService({
    players,
    history,
    trackCache,
    logger: silentLogger,
  });

  return { db, history, trackCache, players, service };
}

test("MVP0 flow: join VC, play YouTube link, queue 2nd & 3rd song, skip, and prev", async () => {
  const { db, players, service } = createHarness();
  try {
    const requester = { id: "u1", tag: "Alice#0001" };

    // 1. Join voice channel and play first YouTube link
    const first = await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://www.youtube.com/watch?v=songA",
      requester,
    });

    assert.equal(first.mode, "playing");
    assert.equal(first.startedPlayback, true);
    assert.equal(first.track.identifier, "songA");

    const player = players.getPlayer("g1")!;
    assert.equal(player.connected, true);
    assert.equal(player.voiceChannelId, "vc-1");
    assert.equal(player.currentTrack?.identifier, "songA");

    // 2. Adding a second song queues it without interrupting songA
    const second = await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://youtu.be/songB",
      requester,
    });

    assert.equal(second.mode, "queued");
    assert.equal(second.startedPlayback, false);
    assert.equal(second.queuePosition, 1);
    assert.equal(player.currentTrack?.identifier, "songA");
    assert.deepEqual(
      player.upcomingTracks.map((t) => t.identifier),
      ["songB"],
    );

    // 3. Adding a third song queues it at position #2
    const third = await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://www.youtube.com/watch?v=songC",
      requester,
    });

    assert.equal(third.mode, "queued");
    assert.equal(third.queuePosition, 2);

    // 4. Skipping starts songB immediately
    const skip1 = await service.skip({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(skip1.skippedTrack.identifier, "songA");
    assert.equal(skip1.nextTrack?.identifier, "songB");
    assert.equal(player.currentTrack?.identifier, "songB");

    // 5. Skipping again starts songC
    const skip2 = await service.skip({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(skip2.skippedTrack.identifier, "songB");
    assert.equal(skip2.nextTrack?.identifier, "songC");
    assert.equal(player.currentTrack?.identifier, "songC");
    assert.equal(player.upcomingTracks.length, 0);

    // 6. Prev goes back to songB and puts songC back at front of queue
    const prev1 = await service.prev({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(prev1.track.identifier, "songB");
    assert.equal(prev1.requeuedCurrent?.identifier, "songC");
    assert.equal(prev1.fromDatabaseHistory, false);
    assert.equal(player.currentTrack?.identifier, "songB");
    assert.deepEqual(
      player.upcomingTracks.map((t) => t.identifier),
      ["songC"],
    );

    // 7. Prev a second time goes back to songA and keeps [songB, songC] in order!
    const prev2 = await service.prev({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(prev2.track.identifier, "songA");
    assert.equal(prev2.requeuedCurrent?.identifier, "songB");
    assert.equal(player.currentTrack?.identifier, "songA");
    assert.deepEqual(
      player.upcomingTracks.map((t) => t.identifier),
      ["songB", "songC"],
    );

    // 8. Skipping after prev walks right back forward to songB, then songC, then ends cleanly
    const forward1 = await service.skip({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(forward1.nextTrack?.identifier, "songB");
    const forward2 = await service.skip({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(forward2.nextTrack?.identifier, "songC");
    const forward3 = await service.skip({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(forward3.skippedTrack.identifier, "songC");
    assert.equal(forward3.nextTrack, null);
    assert.equal(player.playing, false);
    assert.equal(player.currentTrack, null);
  } finally {
    db.close();
  }
});

test("play() runs voice connect() and track search() in parallel", async () => {
  const events: string[] = [];
  let releaseConnect!: () => void;
  let releaseSearch!: () => void;

  const connectGate = new Promise<void>((resolve) => {
    releaseConnect = resolve;
  });
  const searchGate = new Promise<void>((resolve) => {
    releaseSearch = resolve;
  });

  const { db, service } = createHarness({
    onConnect: async () => {
      events.push("connect:start");
      await connectGate;
      events.push("connect:end");
    },
    onSearch: async (_query, requester) => {
      events.push("search:start");
      await searchGate;
      events.push("search:end");
      return {
        loadType: "track",
        tracks: [makeTrack("parallel1", requester)],
        playlistName: null,
        exceptionMessage: null,
      };
    },
  });

  try {
    const playPromise = service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://www.youtube.com/watch?v=parallel1",
      requester: { id: "u1", tag: "Alice" },
    });

    // Yield microtasks so both async tasks start
    await Promise.resolve();
    await Promise.resolve();

    assert.deepEqual(events, ["connect:start", "search:start"]);

    releaseSearch();
    releaseConnect();

    const result = await playPromise;
    assert.equal(result.startedPlayback, true);
    assert.equal(result.track.identifier, "parallel1");
  } finally {
    db.close();
  }
});

test("concurrent play() calls on an idle guild serialize safely without double-playing", async () => {
  const { db, players, service } = createHarness({
    onSearch: async (query, requester) => {
      await new Promise((r) => setTimeout(r, 10));
      const id = query.match(/v=([^&]+)/)?.[1] ?? query;
      return {
        loadType: "track",
        tracks: [makeTrack(id, requester)],
        playlistName: null,
        exceptionMessage: null,
      };
    },
  });

  try {
    const [r1, r2] = await Promise.all([
      service.play({
        guildId: "g1",
        voiceChannelId: "vc-1",
        textChannelId: "tc-1",
        query: "https://www.youtube.com/watch?v=race1",
        requester: { id: "u1", tag: "Alice" },
      }),
      service.play({
        guildId: "g1",
        voiceChannelId: "vc-1",
        textChannelId: "tc-1",
        query: "https://www.youtube.com/watch?v=race2",
        requester: { id: "u2", tag: "Bob" },
      }),
    ]);

    const startedCount = [r1, r2].filter((r) => r.startedPlayback).length;
    const queuedCount = [r1, r2].filter((r) => !r.startedPlayback).length;
    assert.equal(startedCount, 1);
    assert.equal(queuedCount, 1);

    const player = players.getPlayer("g1")!;
    assert.equal(player.playNextCalls, 1);
    assert.equal(player.upcomingTracks.length, 1);
    assert.ok(player.currentTrack);
  } finally {
    db.close();
  }
});

test("prev() falls back to SQLite history when in-memory previous stack is empty", async () => {
  const { db, players, service } = createHarness();
  try {
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://www.youtube.com/watch?v=hist1",
      requester: { id: "u1", tag: "Alice" },
    });
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://www.youtube.com/watch?v=hist2",
      requester: { id: "u2", tag: "Bob" },
    });
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://www.youtube.com/watch?v=hist3",
      requester: { id: "u3", tag: "Carol" },
    });

    await service.skip({ guildId: "g1", voiceChannelId: "vc-1" }); // now hist2
    await service.skip({ guildId: "g1", voiceChannelId: "vc-1" }); // now hist3

    const player = players.getPlayer("g1")!;
    // Simulate in-memory history being cleared/lost
    player.clearInMemoryPrevious();

    // First prev restores hist2 from SQLite
    const prev1 = await service.prev({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(prev1.fromDatabaseHistory, true);
    assert.equal(prev1.track.identifier, "hist2");
    assert.equal(prev1.requeuedCurrent?.identifier, "hist3");

    // Second prev walks further back to hist1 from SQLite without bouncing back
    const prev2 = await service.prev({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(prev2.fromDatabaseHistory, true);
    assert.equal(prev2.track.identifier, "hist1");
    assert.equal(prev2.requeuedCurrent?.identifier, "hist2");

    // Third prev has no older history -> throws NO_PREVIOUS_TRACK
    await assert.rejects(
      () => service.prev({ guildId: "g1", voiceChannelId: "vc-1" }),
      (err: unknown) => err instanceof MusicError && err.code === "NO_PREVIOUS_TRACK",
    );
  } finally {
    db.close();
  }
});

test("play() loads YouTube playlists and caches repeated single links", async () => {
  const { db, players, service } = createHarness({
    onSearch: async (query, requester) => {
      if (query.includes("list=PL123")) {
        return {
          loadType: "playlist",
          playlistName: "Roadtrip Mix",
          tracks: [
            makeTrack("p1", requester),
            makeTrack("p2", requester),
            makeTrack("p3", requester),
          ],
          exceptionMessage: null,
        };
      }
      return {
        loadType: "track",
        playlistName: null,
        tracks: [makeTrack("cachedVid", requester)],
        exceptionMessage: null,
      };
    },
  });

  try {
    const playlistRes = await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://www.youtube.com/playlist?list=PL123",
      requester: { id: "u1", tag: "Alice" },
    });

    assert.equal(playlistRes.mode, "playlist");
    assert.equal(playlistRes.startedPlayback, true);
    assert.equal(playlistRes.addedCount, 3);
    assert.equal(playlistRes.playlistName, "Roadtrip Mix");

    const player = players.getPlayer("g1")!;
    assert.equal(player.currentTrack?.identifier, "p1");
    assert.deepEqual(
      player.upcomingTracks.map((t) => t.identifier),
      ["p2", "p3"],
    );

    const searchesBefore = player.searchCalls;

    // First play of cachedVid hits search
    const firstHit = await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://www.youtube.com/watch?v=cachedVid&si=foo",
      requester: { id: "u1", tag: "Alice" },
    });
    assert.equal(firstHit.cacheHit, false);
    assert.equal(player.searchCalls, searchesBefore + 1);

    // Second play via youtu.be shortlink hits TrackCache with zero extra search calls
    const secondHit = await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://youtu.be/cachedVid",
      requester: { id: "u2", tag: "Bob" },
    });
    assert.equal(secondHit.cacheHit, true);
    assert.equal(secondHit.track.requester.tag, "Bob");
    assert.equal(player.searchCalls, searchesBefore + 1);
  } finally {
    db.close();
  }
});

test("voice channel checks, empty search cleanup, and leave()", async () => {
  const { db, players, service } = createHarness({
    onSearch: async (query, requester) => {
      if (query.includes("notfound")) {
        return { loadType: "empty", tracks: [], playlistName: null, exceptionMessage: null };
      }
      return {
        loadType: "track",
        tracks: [makeTrack("ok", requester)],
        playlistName: null,
        exceptionMessage: null,
      };
    },
  });

  try {
    // Reject when user is not in voice
    await assert.rejects(
      () =>
        service.play({
          guildId: "g1",
          voiceChannelId: null,
          textChannelId: "tc-1",
          query: "https://youtu.be/ok",
          requester: { id: "u1", tag: "Alice" },
        }),
      (err: unknown) => err instanceof MusicError && err.code === "NOT_IN_VOICE",
    );

    // Clean up newly created player when search returns no results
    await assert.rejects(
      () =>
        service.play({
          guildId: "g1",
          voiceChannelId: "vc-1",
          textChannelId: "tc-1",
          query: "notfound",
          requester: { id: "u1", tag: "Alice" },
        }),
      (err: unknown) => err instanceof MusicError && err.code === "NO_RESULTS",
    );
    assert.equal(players.getPlayer("g1"), undefined);

    // Start playback in vc-1
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://youtu.be/ok",
      requester: { id: "u1", tag: "Alice" },
    });

    // Reject commands from a different voice channel while busy
    await assert.rejects(
      () => service.skip({ guildId: "g1", voiceChannelId: "vc-2" }),
      (err: unknown) => err instanceof MusicError && err.code === "DIFFERENT_VOICE_CHANNEL",
    );

    // Leave disconnects and destroys player
    const left = await service.leave({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(left.voiceChannelId, "vc-1");
    assert.equal(players.getPlayer("g1"), undefined);
  } finally {
    db.close();
  }
});

test("MVP1 controls: pause, resume, togglePause, restart, seek (MM:SS & HH:MM:SS), and clear", async () => {
  const { db, players, service } = createHarness({
    onSearch: async (query, requester) => {
      if (query.includes("longMix")) {
        return {
          loadType: "track",
          tracks: [makeTrack("longMix", requester, { durationMs: 5_400_000 })], // 1:30:00
          playlistName: null,
          exceptionMessage: null,
        };
      }
      if (query.includes("liveRadio")) {
        return {
          loadType: "track",
          tracks: [makeTrack("liveRadio", requester, { durationMs: 0, isStream: true, isSeekable: false })],
          playlistName: null,
          exceptionMessage: null,
        };
      }
      const id = query.match(/v=([^&]+)/)?.[1] ?? query;
      return {
        loadType: "track",
        tracks: [makeTrack(id, requester, { durationMs: 240_000 })], // 4:00
        playlistName: null,
        exceptionMessage: null,
      };
    },
  });

  try {
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://youtu.be/song1",
      requester: { id: "u1", tag: "Alice" },
    });
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://youtu.be/longMix",
      requester: { id: "u2", tag: "Bob" },
    });
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://youtu.be/liveRadio",
      requester: { id: "u2", tag: "Bob" },
    });

    const player = players.getPlayer("g1")!;

    // Pause & duplicate-pause guard
    const paused = await service.pause({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(paused.paused, true);
    assert.equal(player.paused, true);

    await assert.rejects(
      () => service.pause({ guildId: "g1", voiceChannelId: "vc-1" }),
      (err: unknown) => err instanceof MusicError && err.code === "ALREADY_PAUSED",
    );

    // Seek while playing/paused using MM:SS
    const seek1 = await service.seek({
      guildId: "g1",
      voiceChannelId: "vc-1",
      timestamp: "1:45",
    });
    assert.equal(seek1.positionMs, 105_000);
    assert.equal(player.positionMs, 105_000);

    // Reject HH:MM:SS on a 4-minute song
    await assert.rejects(
      () => service.seek({ guildId: "g1", voiceChannelId: "vc-1", timestamp: "0:01:45" }),
      (err: unknown) => err instanceof MusicError && err.code === "INVALID_TIMESTAMP",
    );

    // Restart from paused resets position to 0 and resumes playback
    const restarted = await service.restart({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(restarted.resumed, true);
    assert.equal(player.positionMs, 0);
    assert.equal(player.paused, false);

    // Resume when not paused throws NOT_PAUSED
    await assert.rejects(
      () => service.resume({ guildId: "g1", voiceChannelId: "vc-1" }),
      (err: unknown) => err instanceof MusicError && err.code === "NOT_PAUSED",
    );

    // togglePause toggles paused <-> resumed
    const t1 = await service.togglePause({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(t1.paused, true);
    const t2 = await service.togglePause({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(t2.paused, false);

    // Skip to 1h30m mix -> HH:MM:SS seeking works!
    await service.skip({ guildId: "g1", voiceChannelId: "vc-1" });
    const seekLong = await service.seek({
      guildId: "g1",
      voiceChannelId: "vc-1",
      timestamp: "1:15:05",
    });
    assert.equal(seekLong.positionMs, 4_505_000);
    assert.equal(player.positionMs, 4_505_000);

    // Skip to liveRadio -> seek and restart reject with TRACK_NOT_SEEKABLE
    await service.skip({ guildId: "g1", voiceChannelId: "vc-1" });
    await assert.rejects(
      () => service.seek({ guildId: "g1", voiceChannelId: "vc-1", timestamp: "0:10" }),
      (err: unknown) => err instanceof MusicError && err.code === "TRACK_NOT_SEEKABLE",
    );
    await assert.rejects(
      () => service.restart({ guildId: "g1", voiceChannelId: "vc-1" }),
      (err: unknown) => err instanceof MusicError && err.code === "TRACK_NOT_SEEKABLE",
    );

    // Add 2 more tracks, then /clear stops playback AND empties queue while staying connected
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://youtu.be/extra1",
      requester: { id: "u1", tag: "Alice" },
    });
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://youtu.be/extra2",
      requester: { id: "u1", tag: "Alice" },
    });

    const cleared = await service.clear({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(cleared.stoppedTrack?.identifier, "liveRadio");
    assert.equal(cleared.clearedCount, 2);
    assert.equal(player.connected, true);
    assert.equal(player.playing, false);
    assert.equal(player.currentTrack, null);
    assert.equal(player.upcomingTracks.length, 0);

    // Calling /clear again when idle & empty rejects cleanly
    await assert.rejects(
      () => service.clear({ guildId: "g1", voiceChannelId: "vc-1" }),
      (err: unknown) => err instanceof MusicError && err.code === "NOTHING_PLAYING",
    );
  } finally {
    db.close();
  }
});

test("MVP1 /history queries recent & per-user tracks and replays directly without searching", async () => {
  const { db, players, service } = createHarness();
  try {
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://youtu.be/aliceTrack",
      requester: { id: "alice", tag: "Alice#0001" },
    });
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://youtu.be/bobTrack",
      requester: { id: "bob", tag: "Bob#0002" },
    });
    await service.skip({ guildId: "g1", voiceChannelId: "vc-1" });

    const allHistory = service.getHistory({ guildId: "g1", limit: 10 });
    assert.deepEqual(
      allHistory.map((e) => e.track.identifier),
      ["bobTrack", "aliceTrack"],
    );

    const aliceOnly = service.getHistory({ guildId: "g1", requesterId: "alice", limit: 10 });
    assert.equal(aliceOnly.length, 1);
    const aliceEntry = aliceOnly[0]!;
    assert.equal(aliceEntry.track.identifier, "aliceTrack");

    const player = players.getPlayer("g1")!;
    const searchesBefore = player.searchCalls;

    // Replay Alice's historical track directly by ID -> zero extra search calls!
    const replayed = await service.playFromHistory({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      historyId: aliceEntry.id,
      requester: { id: "carol", tag: "Carol#0003" },
    });

    assert.equal(replayed.mode, "queued");
    assert.equal(replayed.track.identifier, "aliceTrack");
    assert.equal(replayed.track.requester.tag, "Carol#0003");
    assert.equal(player.searchCalls, searchesBefore);
  } finally {
    db.close();
  }
});
