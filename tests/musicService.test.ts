import test from "node:test";
import assert from "node:assert/strict";
import { MuzakDatabase } from "../src/db/database.js";
import { HistoryRepository } from "../src/db/historyRepository.js";
import { MusicService } from "../src/music/musicService.js";
import { SpotifyMetadataResolver } from "../src/music/spotify.js";
import { TrackCache } from "../src/music/trackCache.js";
import {
  MusicError,
  type CreatePlayerParams,
  type GuildPlayerAdapter,
  type LoopMode,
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
  opts?: {
    title?: string;
    author?: string;
    durationMs?: number;
    isStream?: boolean;
    isSeekable?: boolean;
  },
): MusicTrack {
  const isStream = opts?.isStream ?? false;
  return {
    encoded: `enc-${id}`,
    identifier: id,
    title: opts?.title ?? `Song ${id}`,
    author: opts?.author ?? "Test Artist",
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
  loopMode: LoopMode = "off";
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

  async removeAt(index: number): Promise<MusicTrack | null> {
    const [removed] = this.upcoming.splice(index, 1);
    return removed ?? null;
  }

  async move(fromIndex: number, toIndex: number): Promise<MusicTrack | null> {
    const [moved] = this.upcoming.splice(fromIndex, 1);
    if (!moved) return null;
    this.upcoming.splice(toIndex, 0, moved);
    return moved;
  }

  async jumpTo(index: number): Promise<void> {
    if (this.currentTrack) {
      this.previous.unshift(this.currentTrack);
    }
    if (index > 0) {
      this.upcoming.splice(0, index);
    }
    const next = this.upcoming.shift() ?? null;
    this.currentTrack = next;
    this.playing = next !== null;
    this.paused = false;
    if (next) {
      this.hooks.onTrackStart?.(this.guildId, next);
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

  async setLoopMode(mode: LoopMode): Promise<void> {
    this.loopMode = mode;
  }

  async shuffle(): Promise<number> {
    if (this.upcoming.length <= 1) return this.upcoming.length;
    if (this.upcoming.length === 2) {
      [this.upcoming[0], this.upcoming[1]] = [this.upcoming[1]!, this.upcoming[0]!];
    } else {
      for (let i = this.upcoming.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [this.upcoming[i], this.upcoming[j]] = [this.upcoming[j]!, this.upcoming[i]!];
      }
    }
    return this.upcoming.length;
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
    this.loopMode = "off";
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

  async search(
    query: string,
    requester: TrackRequesterInfo,
    source?: string,
  ): Promise<TrackSearchResult> {
    return this.hooks.onSearch(query, requester, source);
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
  spotify?: SpotifyMetadataResolver;
  spotifyLavaSrcEnabled?: boolean;
  searchSessionTtlMs?: number;
  onPlaybackStateChange?: (guildId: string) => void;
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
    spotify: overrides?.spotify,
    spotifyLavaSrcEnabled: overrides?.spotifyLavaSrcEnabled,
    searchSessionTtlMs: overrides?.searchSessionTtlMs,
    onPlaybackStateChange: overrides?.onPlaybackStateChange,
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

test("loop supports single, playlist, off, cycling, and resets on clear", async () => {
  const { db, players, service } = createHarness();
  try {
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://youtu.be/loopA",
      requester: { id: "u1", tag: "Alice" },
    });
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://youtu.be/loopB",
      requester: { id: "u1", tag: "Alice" },
    });

    const player = players.getPlayer("g1")!;
    assert.equal(service.getQueue("g1").loopMode, "off");

    // Cycle mode when omitted: off -> single -> playlist -> off
    const c1 = await service.setLoop({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(c1.previousMode, "off");
    assert.equal(c1.mode, "single");
    assert.equal(player.loopMode, "single");
    assert.equal(service.getQueue("g1").loopMode, "single");

    const c2 = await service.setLoop({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(c2.previousMode, "single");
    assert.equal(c2.mode, "playlist");
    assert.equal(player.loopMode, "playlist");

    const c3 = await service.setLoop({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(c3.previousMode, "playlist");
    assert.equal(c3.mode, "off");

    // Explicit mode selection
    const explicitPlaylist = await service.setLoop({
      guildId: "g1",
      voiceChannelId: "vc-1",
      mode: "playlist",
    });
    assert.equal(explicitPlaylist.mode, "playlist");

    // Skipping the last track while playlist loop is active reports skippedTrack as nextTrack
    await service.skip({ guildId: "g1", voiceChannelId: "vc-1" }); // now on loopB, upcoming empty
    const skipLoopingLast = await service.skip({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(skipLoopingLast.skippedTrack.identifier, "loopB");
    assert.equal(skipLoopingLast.nextTrack?.identifier, "loopB");

    // Re-queue and verify clear() resets loopMode back to off
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://youtu.be/loopC",
      requester: { id: "u1", tag: "Alice" },
    });
    await service.setLoop({ guildId: "g1", voiceChannelId: "vc-1", mode: "single" });
    await service.clear({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(service.getQueue("g1").loopMode, "off");

    // Idle + empty queue rejects loop()
    await assert.rejects(
      () => service.setLoop({ guildId: "g1", voiceChannelId: "vc-1", mode: "single" }),
      (err: unknown) => err instanceof MusicError && err.code === "NOTHING_PLAYING",
    );
  } finally {
    db.close();
  }
});

test("shuffle randomizes upcoming queue while keeping current track and enforcing size/voice guards", async () => {
  const { db, players, service } = createHarness();
  try {
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://youtu.be/now",
      requester: { id: "u1", tag: "Alice" },
    });

    // 0 upcoming tracks -> QUEUE_TOO_SHORT
    await assert.rejects(
      () => service.shuffle({ guildId: "g1", voiceChannelId: "vc-1" }),
      (err: unknown) => err instanceof MusicError && err.code === "QUEUE_TOO_SHORT",
    );

    // 1 upcoming track -> QUEUE_TOO_SHORT
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://youtu.be/q1",
      requester: { id: "u1", tag: "Alice" },
    });
    await assert.rejects(
      () => service.shuffle({ guildId: "g1", voiceChannelId: "vc-1" }),
      (err: unknown) => err instanceof MusicError && err.code === "QUEUE_TOO_SHORT",
    );

    // Add more tracks so queue has [q1, q2, q3, q4]
    for (const id of ["q2", "q3", "q4"]) {
      await service.play({
        guildId: "g1",
        voiceChannelId: "vc-1",
        textChannelId: "tc-1",
        query: `https://youtu.be/${id}`,
        requester: { id: "u1", tag: "Alice" },
      });
    }

    // Wrong voice channel fails
    await assert.rejects(
      () => service.shuffle({ guildId: "g1", voiceChannelId: "vc-other" }),
      (err: unknown) => err instanceof MusicError && err.code === "DIFFERENT_VOICE_CHANNEL",
    );

    const shuffled = await service.shuffle({ guildId: "g1", voiceChannelId: "vc-1" });
    const player = players.getPlayer("g1")!;

    assert.equal(shuffled.shuffledCount, 4);
    assert.equal(player.currentTrack?.identifier, "now");
    assert.equal(shuffled.nextTrack.identifier, player.upcomingTracks[0]?.identifier);
    assert.deepEqual(
      [...player.upcomingTracks.map((t) => t.identifier)].sort(),
      ["q1", "q2", "q3", "q4"],
    );
  } finally {
    db.close();
  }
});

test("Spotify single track & playlist links resolve in parallel, fallback ytsearch, lazy-queue playlists, and cache", async () => {
  let spotifyFetchCount = 0;
  const searchLog: Array<{ query: string; source?: string }> = [];

  const embedHtml = (entity: Record<string, unknown>) =>
    `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: { pageProps: { state: { data: { entity } } } },
    })}</script>`;

  const spotify = new SpotifyMetadataResolver(async (input) => {
    spotifyFetchCount += 1;
    const url = String(input);
    if (url.endsWith("/embed/track/spTrack1")) {
      return {
        ok: true,
        status: 200,
        url,
        text: async () =>
          embedHtml({
            type: "track",
            title: "Midnight City",
            artists: [{ name: "M83" }],
            duration: 243_000,
            visualIdentity: { image: [{ url: "https://img.example/m83.jpg" }] },
          }),
      } as Response;
    }
    if (url.endsWith("/embed/playlist/spList1")) {
      return {
        ok: true,
        status: 200,
        url,
        text: async () =>
          embedHtml({
            type: "playlist",
            name: "Synthwave Classics",
            visualIdentity: { image: [{ url: "https://img.example/synth.jpg" }] },
            trackList: [
              { uri: "spotify:track:s1", title: "Nightcall", subtitle: "Kavinsky", duration: 258_000 },
              { uri: "spotify:track:s2", title: "Resonance", subtitle: "HOME", duration: 212_000 },
              { uri: "spotify:track:s3", title: "Turbo Killer", subtitle: "Carpenter Brut", duration: 208_000 },
            ],
          }),
      } as Response;
    }
    return { ok: false, status: 404, url, text: async () => "" } as Response;
  });

  const { db, players, service } = createHarness({
    spotify,
    onSearch: async (query, requester, source) => {
      searchLog.push({ query, source });
      // Force ytmsearch empty for Midnight City to exercise ytsearch fallback
      if (query.includes("Midnight City") && source === "ytmsearch") {
        return { loadType: "empty", tracks: [], playlistName: null, exceptionMessage: null };
      }
      if (query.includes("Midnight City")) {
        return {
          loadType: "search",
          tracks: [
            makeTrack("yt-wrong", requester, {
              title: "Midnight City",
              author: "Different Artist",
              durationMs: 243_000,
            }),
            makeTrack("yt-m83", requester, {
              title: "Midnight City",
              author: "M83",
              durationMs: 243_200,
            }),
          ],
          playlistName: null,
          exceptionMessage: null,
        };
      }
      if (query.includes("Nightcall")) {
        return {
          loadType: "search",
          tracks: [
            makeTrack("yt-nightcall", requester, {
              title: "Nightcall",
              author: "Kavinsky",
              durationMs: 258_000,
            }),
          ],
          playlistName: null,
          exceptionMessage: null,
        };
      }
      return {
        loadType: "track",
        tracks: [makeTrack(query, requester)],
        playlistName: null,
        exceptionMessage: null,
      };
    },
  });

  try {
    // 1. Play single Spotify track link
    const first = await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://open.spotify.com/track/spTrack1?si=share123",
      requester: { id: "u1", tag: "Alice" },
    });

    assert.equal(first.mode, "playing");
    assert.equal(first.startedPlayback, true);
    assert.equal(first.track.identifier, "yt-m83");
    assert.equal(first.track.artworkUrl, "https://img.example/m83.jpg");
    assert.equal(searchLog.length, 2); // ytmsearch -> ytsearch fallback

    // 2. Queue a Spotify playlist while track #1 is playing:
    //    only the first track of the playlist is searched immediately; rest are lazy!
    const plRes = await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://open.spotify.com/playlist/spList1",
      requester: { id: "u2", tag: "Bob" },
    });

    assert.equal(plRes.mode, "playlist");
    assert.equal(plRes.startedPlayback, false);
    assert.equal(plRes.playlistName, "Synthwave Classics");
    assert.equal(plRes.addedCount, 3);
    assert.equal(plRes.track.identifier, "yt-nightcall");

    const player = players.getPlayer("g1")!;
    assert.equal(player.upcomingTracks.length, 3);
    assert.equal(player.upcomingTracks[0]?.encoded, "enc-yt-nightcall");
    assert.equal(player.upcomingTracks[1]?.encoded, "");
    assert.equal(player.upcomingTracks[1]?.title, "Resonance");
    assert.equal(player.upcomingTracks[1]?.sourceName, "spotify");
    assert.equal(player.upcomingTracks[2]?.encoded, "");
    assert.equal(player.upcomingTracks[2]?.title, "Turbo Killer");
    // Only Nightcall triggered an upfront search; Resonance and Turbo Killer did NOT
    assert.equal(searchLog.length, 3);

    // 3. Replaying the same Spotify track link hits TrackCache (no extra Spotify/Lavalink calls)
    const fetchesBefore = spotifyFetchCount;
    const searchesBefore = searchLog.length;
    const cachedPlay = await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "spotify:track:spTrack1",
      requester: { id: "u3", tag: "Carol" },
    });
    assert.equal(cachedPlay.cacheHit, true);
    assert.equal(cachedPlay.track.identifier, "yt-m83");
    assert.equal(cachedPlay.track.requester.tag, "Carol");
    assert.equal(spotifyFetchCount, fetchesBefore);
    assert.equal(searchLog.length, searchesBefore);
  } finally {
    db.close();
  }
});

test("Spotify uses LavaSrc directly when enabled and falls back to embed resolver if LavaSrc fails", async () => {
  let lavaSrcShouldFail = false;

  const spotify = new SpotifyMetadataResolver(async (input) => {
    const url = String(input);
    return {
      ok: true,
      status: 200,
      url,
      text: async () =>
        `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
          props: {
            pageProps: {
              state: {
                data: {
                  entity: {
                    type: "track",
                    title: "Fallback Song",
                    artists: [{ name: "Artist" }],
                    duration: 200_000,
                  },
                },
              },
            },
          },
        })}</script>`,
    } as Response;
  });

  const { db, service } = createHarness({
    spotify,
    spotifyLavaSrcEnabled: true,
    onSearch: async (query, requester, source) => {
      if (query.startsWith("https://open.spotify.com/")) {
        if (lavaSrcShouldFail) {
          return {
            loadType: "error",
            tracks: [],
            playlistName: null,
            exceptionMessage: "Spotify API unavailable",
          };
        }
        return {
          loadType: "track",
          tracks: [makeTrack("lavasrc-native", requester)],
          playlistName: null,
          exceptionMessage: null,
        };
      }
      assert.equal(source, "ytmsearch");
      return {
        loadType: "search",
        tracks: [
          makeTrack("embed-fallback", requester, {
            title: "Fallback Song",
            author: "Artist",
            durationMs: 200_000,
          }),
        ],
        playlistName: null,
        exceptionMessage: null,
      };
    },
  });

  try {
    const r1 = await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://open.spotify.com/track/native1",
      requester: { id: "u1", tag: "Alice" },
    });
    assert.equal(r1.track.identifier, "lavasrc-native");

    lavaSrcShouldFail = true;
    const r2 = await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://open.spotify.com/track/fallback1",
      requester: { id: "u1", tag: "Alice" },
    });
    assert.equal(r2.track.identifier, "embed-fallback");
  } finally {
    db.close();
  }
});

test("MusicService invokes onPlaybackStateChange across playback and queue mutations", async () => {
  const notifications: string[] = [];
  const { db, service } = createHarness({
    onPlaybackStateChange: (guildId) => notifications.push(guildId),
  });

  try {
    const requester = { id: "u1", tag: "Alice" };
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://www.youtube.com/watch?v=trk1",
      requester,
    });
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://www.youtube.com/watch?v=trk2",
      requester,
    });
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://www.youtube.com/watch?v=trk3",
      requester,
    });

    await service.pause({ guildId: "g1", voiceChannelId: "vc-1" });
    await service.resume({ guildId: "g1", voiceChannelId: "vc-1" });
    await service.setLoop({ guildId: "g1", voiceChannelId: "vc-1", mode: "playlist" });
    await service.shuffle({ guildId: "g1", voiceChannelId: "vc-1" });
    await service.clear({ guildId: "g1", voiceChannelId: "vc-1" });
    await service.leave({ guildId: "g1", voiceChannelId: "vc-1" });

    assert.equal(notifications.length, 9);
    assert.ok(notifications.every((id) => id === "g1"));
  } finally {
    db.close();
  }
});

test("searchTracks returns top 5 results and playFromSearch plays when idle, queues when busy, and enforces guards", async () => {
  let mode: "ok" | "empty" | "error" = "ok";
  const notifications: string[] = [];

  const { db, service } = createHarness({
    onPlaybackStateChange: (guildId) => notifications.push(guildId),
    onSearch: async (query, requester, source) => {
      assert.equal(source, "ytsearch");
      if (mode === "empty") {
        return { loadType: "empty", tracks: [], playlistName: null, exceptionMessage: null };
      }
      if (mode === "error") {
        return {
          loadType: "error",
          tracks: [],
          playlistName: null,
          exceptionMessage: "YouTube search failed",
        };
      }
      const tracks = Array.from({ length: 8 }, (_, idx) =>
        makeTrack(`yt-${idx + 1}`, requester, { title: `${query} #${idx + 1}` }),
      );
      return {
        loadType: "search",
        tracks,
        playlistName: null,
        exceptionMessage: null,
      };
    },
  });

  try {
    await assert.rejects(
      () => service.searchTracks({ guildId: "g1", query: "   ", requester: { id: "u1", tag: "Alice" } }),
      (err: unknown) => err instanceof MusicError && err.code === "INVALID_QUERY",
    );

    mode = "empty";
    await assert.rejects(
      () => service.searchTracks({ guildId: "g1", query: "nothing here", requester: { id: "u1", tag: "Alice" } }),
      (err: unknown) => err instanceof MusicError && err.code === "NO_RESULTS",
    );

    mode = "error";
    await assert.rejects(
      () => service.searchTracks({ guildId: "g1", query: "broken", requester: { id: "u1", tag: "Alice" } }),
      (err: unknown) => err instanceof MusicError && err.code === "SEARCH_FAILED",
    );

    mode = "ok";
    const searchRes = await service.searchTracks({
      guildId: "g1",
      query: "ambient techno",
      requester: { id: "u1", tag: "Alice" },
    });
    assert.equal(searchRes.tracks.length, 5);
    assert.equal(searchRes.tracks[0]?.identifier, "yt-1");
    assert.equal(searchRes.tracks[4]?.identifier, "yt-5");

    // Picking requires voice channel
    await assert.rejects(
      () =>
        service.playFromSearch({
          guildId: "g1",
          voiceChannelId: null,
          textChannelId: "tc-1",
          searchId: searchRes.searchId,
          index: 1,
          requester: { id: "u2", tag: "Bob" },
        }),
      (err: unknown) => err instanceof MusicError && err.code === "NOT_IN_VOICE",
    );

    // First pick starts playing immediately when idle
    const firstPick = await service.playFromSearch({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      searchId: searchRes.searchId,
      index: 1,
      requester: { id: "u2", tag: "Bob" },
    });
    assert.equal(firstPick.mode, "playing");
    assert.equal(firstPick.startedPlayback, true);
    assert.equal(firstPick.track.identifier, "yt-2");
    assert.equal(firstPick.track.requester.tag, "Bob");

    // Second pick queues because playback is active
    const secondPick = await service.playFromSearch({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      searchId: searchRes.searchId,
      index: 4,
      requester: { id: "u3", tag: "Carol" },
    });
    assert.equal(secondPick.mode, "queued");
    assert.equal(secondPick.startedPlayback, false);
    assert.equal(secondPick.queuePosition, 1);
    assert.equal(secondPick.track.identifier, "yt-5");
    assert.equal(notifications.length, 2);

    // Out-of-range index or unknown searchId throws SEARCH_EXPIRED
    await assert.rejects(
      () =>
        service.playFromSearch({
          guildId: "g1",
          voiceChannelId: "vc-1",
          textChannelId: "tc-1",
          searchId: searchRes.searchId,
          index: 99,
          requester: { id: "u1", tag: "Alice" },
        }),
      (err: unknown) => err instanceof MusicError && err.code === "SEARCH_EXPIRED",
    );
  } finally {
    db.close();
  }
});

test("playFromSearch rejects expired search sessions", async () => {
  const { db, service } = createHarness({
    searchSessionTtlMs: 0,
    onSearch: async (_query, requester) => ({
      loadType: "search",
      tracks: [makeTrack("exp-1", requester)],
      playlistName: null,
      exceptionMessage: null,
    }),
  });

  try {
    const res = await service.searchTracks({
      guildId: "g1",
      query: "expiring query",
      requester: { id: "u1", tag: "Alice" },
    });

    await assert.rejects(
      () =>
        service.playFromSearch({
          guildId: "g1",
          voiceChannelId: "vc-1",
          textChannelId: "tc-1",
          searchId: res.searchId,
          index: 0,
          requester: { id: "u1", tag: "Alice" },
        }),
      (err: unknown) => err instanceof MusicError && err.code === "SEARCH_EXPIRED",
    );
  } finally {
    db.close();
  }
});

test("queue editing: playNext, remove, move, and jump", async () => {
  const { db, service } = createHarness();
  try {
    const req = { id: "u1", tag: "Alice" };
    // playNext on idle starts playback immediately
    const r0 = await service.playNext({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://youtu.be/s0",
      requester: req,
    });
    assert.equal(r0.startedPlayback, true);

    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://youtu.be/s1",
      requester: req,
    });
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://youtu.be/s2",
      requester: req,
    });
    // playNext while busy inserts at queue position #1
    const rNext = await service.playNext({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://youtu.be/priority",
      requester: req,
    });
    assert.equal(rNext.startedPlayback, false);
    assert.equal(rNext.queuePosition, 1);
    assert.deepEqual(
      service.getQueue("g1").upcoming.map((t) => t.identifier),
      ["priority", "s1", "s2"],
    );

    // Move #3 (s2) -> #1
    const moved = await service.move({ guildId: "g1", voiceChannelId: "vc-1", from: 3, to: 1 });
    assert.equal(moved.track.identifier, "s2");
    assert.deepEqual(
      service.getQueue("g1").upcoming.map((t) => t.identifier),
      ["s2", "priority", "s1"],
    );

    // Same-position or out-of-range moves/removes fail cleanly
    await assert.rejects(
      () => service.move({ guildId: "g1", voiceChannelId: "vc-1", from: 2, to: 2 }),
      (err: unknown) => err instanceof MusicError && err.code === "INVALID_POSITION",
    );
    await assert.rejects(
      () => service.remove({ guildId: "g1", voiceChannelId: "vc-1", position: 9 }),
      (err: unknown) => err instanceof MusicError && err.code === "INVALID_POSITION",
    );

    // Remove #2 (priority)
    const removed = await service.remove({ guildId: "g1", voiceChannelId: "vc-1", position: 2 });
    assert.equal(removed.removedTrack.identifier, "priority");
    assert.equal(removed.remainingCount, 2);
    assert.deepEqual(
      service.getQueue("g1").upcoming.map((t) => t.identifier),
      ["s2", "s1"],
    );

    // Add s3 and jump directly to #3 (s3), skipping s0 (current), s2, s1
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://youtu.be/s3",
      requester: req,
    });
    const jumped = await service.jump({ guildId: "g1", voiceChannelId: "vc-1", position: 3 });
    assert.equal(jumped.targetTrack.identifier, "s3");
    assert.equal(jumped.skippedCount, 3);
    assert.equal(service.getQueue("g1").current?.identifier, "s3");
    assert.equal(service.getQueue("g1").upcoming.length, 0);
  } finally {
    db.close();
  }
});

test("autoplay: toggles state, loads YouTube Mix RD<videoId>, deduplicates against SQLite history, falls back cleanly, and resets on clear", async () => {
  const seenQueries: Array<{ query: string; source?: string }> = [];
  const { db, service } = createHarness({
    onSearch: async (query, requester, source) => {
      seenQueries.push({ query, source });
      if (query.includes("list=RDfailMix11111")) {
        return { loadType: "empty", tracks: [], playlistName: null, exceptionMessage: null };
      }
      if (query.includes("list=RDseed1111111")) {
        return {
          loadType: "playlist",
          playlistName: "Mix - Seed Track",
          exceptionMessage: null,
          tracks: [
            makeTrack("seed1111111", requester),
            makeTrack("playedBefore", requester),
            makeTrack("related2222", requester),
          ],
        };
      }
      if (query.includes("list=RDrelated2222")) {
        return {
          loadType: "playlist",
          playlistName: "Mix - Related 2",
          exceptionMessage: null,
          tracks: [
            makeTrack("related2222", requester),
            makeTrack("related3333", requester),
          ],
        };
      }
      const id = query.match(/v=([^&]+)/)?.[1] ?? "fallback999";
      return {
        loadType: source ? "search" : "track",
        tracks: [makeTrack(id, requester)],
        playlistName: null,
        exceptionMessage: null,
      };
    },
  });

  try {
    const req = { id: "u1", tag: "Alice" };
    // Play "playedBefore" first so it's recorded in SQLite play_history
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://www.youtube.com/watch?v=playedBefore",
      requester: req,
    });
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc-1",
      textChannelId: "tc-1",
      query: "https://www.youtube.com/watch?v=seed1111111",
      requester: req,
    });
    await service.skip({ guildId: "g1", voiceChannelId: "vc-1" });

    // Enable autoplay
    const toggled = await service.setAutoplay({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(toggled.enabled, true);
    assert.equal(toggled.previousEnabled, false);
    assert.equal(service.isAutoplayEnabled("g1"), true);

    // Trigger handleAutoplay at queue end -> queries RDseed1111111 and skips seed1111111 & playedBefore
    const queued = await service.handleAutoplay("g1", service.getQueue("g1").current);
    assert.equal(queued?.identifier, "related2222");
    assert.equal(queued?.requester.tag, "Autoplay");
    assert.ok(seenQueries.some((q) => q.query === "https://www.youtube.com/watch?v=seed1111111&list=RDseed1111111"));

    // First skip moves into the queued autoplay track related2222
    const skipToFirstAutoplay = await service.skip({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(skipToFirstAutoplay.nextTrack?.identifier, "related2222");

    // Skipping related2222 when upcoming is empty immediately resolves next autoplay track related3333
    const skipChain = await service.skip({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(skipChain.nextTrack?.identifier, "related3333");

    // Failing RD mix falls back to ytmsearch
    const fallbackTrack = makeTrack("failMix11111", req);
    await service.handleAutoplay("g1", fallbackTrack);
    assert.ok(seenQueries.some((q) => q.source === "ytmsearch"));

    // /clear turns off autoplay cleanly
    await service.clear({ guildId: "g1", voiceChannelId: "vc-1" });
    assert.equal(service.isAutoplayEnabled("g1"), false);
  } finally {
    db.close();
  }
});
