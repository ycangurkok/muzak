import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ManagerUtils, type Player } from "lavalink-client";
import type { Interaction, Message } from "discord.js";
import { MuzakDatabase } from "../src/db/database.js";
import { HistoryRepository } from "../src/db/historyRepository.js";
import { BUTTON_IDS, SELECT_IDS } from "../src/discord/embeds.js";
import { handleInteraction } from "../src/discord/interactions.js";
import { PlayerCardManager } from "../src/discord/playerCardManager.js";
import { handlePrefixMessage } from "../src/discord/prefixCommands.js";
import {
  lavalinkTrackToMusicTrack,
  toLavalinkTrack,
} from "../src/music/lavalinkAdapter.js";
import { MusicService } from "../src/music/musicService.js";
import type { YouTubeSuggestFetcher } from "../src/music/autocomplete.js";
import type { LyricsProvider } from "../src/music/lyrics.js";
import { TrackCache } from "../src/music/trackCache.js";
import type {
  AutocompleteChoice,
  CreatePlayerParams,
  GuildPlayerAdapter,
  LoopMode,
  MusicTrack,
  PlayerManagerAdapter,
  TrackRequesterInfo,
  TrackSearchResult,
} from "../src/types/music.js";
import type { Logger } from "../src/utils/logger.js";

const silentLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

function makeTrack(id: string, requester: TrackRequesterInfo): MusicTrack {
  return {
    encoded: `enc-${id}`,
    identifier: id,
    title: `Track ${id}`,
    author: "Artist",
    uri: `https://www.youtube.com/watch?v=${id}`,
    durationMs: 180_000,
    artworkUrl: null,
    isStream: false,
    isSeekable: true,
    sourceName: "youtube",
    requester,
  };
}

function createInMemoryMusicService(
  options: { youtubeSuggest?: YouTubeSuggestFetcher; lyrics?: LyricsProvider } = {},
) {
  const db = new MuzakDatabase(":memory:");
  const history = new HistoryRepository(db.db);
  const trackCache = new TrackCache(300_000, 50);
  const youtubeSuggest = options.youtubeSuggest ?? { suggest: async () => [] };
  const lyrics: LyricsProvider = options.lyrics ?? {
    lookupTrack: async () => null,
    lookupQuery: async () => null,
  };

  let service!: MusicService;

  const playersMap = new Map<string, GuildPlayerAdapter>();
  const manager: PlayerManagerAdapter = {
    hasUsableNode: () => true,
    getPlayer: (guildId) => playersMap.get(guildId),
    async search(query, requester, source): Promise<TrackSearchResult> {
      if (source === "ytsearch") {
        const tracks = Array.from({ length: 6 }, (_, idx) =>
          makeTrack(`${query}-${idx + 1}`, requester),
        );
        return {
          loadType: "search",
          tracks,
          playlistName: null,
          exceptionMessage: null,
        };
      }
      const id = query.match(/v=([^&]+)/)?.[1] ?? query;
      return {
        loadType: "track",
        tracks: [makeTrack(id, requester)],
        playlistName: null,
        exceptionMessage: null,
      };
    },
    createPlayer: (params: CreatePlayerParams) => {
      let connected = false;
      let playing = false;
      let paused = false;
      let positionMs = 0;
      let loopMode: LoopMode = "off";
      let current: MusicTrack | null = null;
      const upcoming: MusicTrack[] = [];
      const previous: MusicTrack[] = [];
      let voiceChannelId: string | null = params.voiceChannelId;
      let textChannelId: string | null = params.textChannelId;

      const adapter: GuildPlayerAdapter = {
        get guildId() { return params.guildId; },
        get voiceChannelId() { return voiceChannelId; },
        get textChannelId() { return textChannelId; },
        get connected() { return connected; },
        get playing() { return playing; },
        get paused() { return paused; },
        get positionMs() { return positionMs; },
        get loopMode() { return loopMode; },
        get currentTrack() { return current; },
        get upcomingTracks() { return upcoming; },
        get previousTracks() { return previous; },
        async connect() { connected = true; },
        async setVoiceChannel(vc) { voiceChannelId = vc; connected = true; },
        setTextChannel(tc) { textChannelId = tc; },
        async search(query, requester): Promise<TrackSearchResult> {
          const id = query.match(/v=([^&]+)/)?.[1] ?? query;
          return {
            loadType: "track",
            tracks: [makeTrack(id, requester)],
            playlistName: null,
            exceptionMessage: null,
          };
        },
        async enqueue(tracks, index) {
          const list = Array.isArray(tracks) ? tracks : [tracks];
          if (index === undefined) upcoming.push(...list);
          else upcoming.splice(index, 0, ...list);
        },
        async removeAt(index) {
          const [removed] = upcoming.splice(index, 1);
          return removed ?? null;
        },
        async move(fromIndex, toIndex) {
          const [moved] = upcoming.splice(fromIndex, 1);
          if (!moved) return null;
          upcoming.splice(toIndex, 0, moved);
          return moved;
        },
        async jumpTo(index) {
          if (current) previous.unshift(current);
          if (index > 0) upcoming.splice(0, index);
          const next = upcoming.shift() ?? null;
          current = next;
          playing = next !== null;
          paused = false;
          positionMs = 0;
          if (next) service.recordTrackStarted(params.guildId, next);
        },
        async playNext() {
          const next = upcoming.shift() ?? null;
          current = next;
          playing = next !== null;
          paused = false;
          positionMs = 0;
          if (next) service.recordTrackStarted(params.guildId, next);
        },
        async playTrackNow(track) {
          current = track;
          playing = true;
          paused = false;
          positionMs = 0;
          service.recordTrackStarted(params.guildId, track);
        },
        async skip() {
          if (current) previous.unshift(current);
          const next = upcoming.shift() ?? null;
          current = next;
          playing = next !== null;
          paused = false;
          positionMs = 0;
          if (next) service.recordTrackStarted(params.guildId, next);
        },
        async shiftPrevious() {
          return previous.shift() ?? null;
        },
        async pause() {
          paused = true;
        },
        async resume() {
          paused = false;
        },
        async seek(pos) {
          positionMs = pos;
        },
        async setLoopMode(mode) {
          loopMode = mode;
        },
        async shuffle() {
          if (upcoming.length <= 1) return upcoming.length;
          if (upcoming.length === 2) {
            [upcoming[0], upcoming[1]] = [upcoming[1]!, upcoming[0]!];
          } else {
            for (let i = upcoming.length - 1; i > 0; i--) {
              const j = Math.floor(Math.random() * (i + 1));
              [upcoming[i], upcoming[j]] = [upcoming[j]!, upcoming[i]!];
            }
          }
          return upcoming.length;
        },
        async stopAndClear() {
          if (current) previous.unshift(current);
          current = null;
          upcoming.length = 0;
          playing = false;
          paused = false;
          positionMs = 0;
          loopMode = "off";
        },
        async destroy() {
          playersMap.delete(params.guildId);
        },
      };

      playersMap.set(params.guildId, adapter);
      return adapter;
    },
  };

  service = new MusicService({
    players: manager,
    history,
    trackCache,
    youtubeSuggest,
    lyrics,
    logger: silentLogger,
  });

  return { db, history, service };
}

test("handleInteraction executes /play, /skip, button prev, and surfaces MusicError embeds", async () => {
  const { db, service } = createInMemoryMusicService();
  try {
    const replies: Array<{ type: string; payload: unknown }> = [];

    const makeSlashInteraction = (
      commandName: string,
      voiceChannelId: string | null,
      query?: string,
    ): Interaction => {
      let deferred = false;
      return {
        guildId: "g1",
        channelId: "tc1",
        commandName,
        user: { id: "u1", tag: "Alice#0001" },
        member: { voice: { channelId: voiceChannelId } },
        options: {
          getString: (_name: string) => query ?? null,
          getUser: () => null,
          getInteger: () => null,
          getBoolean: () => null,
        },
        get deferred() { return deferred; },
        replied: false,
        isChatInputCommand: () => true,
        isButton: () => false,
        isStringSelectMenu: () => false,
        isRepliable: () => true,
        deferReply: async () => { deferred = true; },
        reply: async (payload: unknown) => { replies.push({ type: "reply", payload }); },
        editReply: async (payload: unknown) => { replies.push({ type: "editReply", payload }); },
        followUp: async (payload: unknown) => { replies.push({ type: "followUp", payload }); },
      } as unknown as Interaction;
    };

    const deferCalls: Array<{ customId?: string; method: "deferReply" | "deferUpdate" }> = [];

    const makeButtonInteraction = (customId: string, voiceChannelId: string | null): Interaction => {
      let deferred = false;
      return {
        guildId: "g1",
        channelId: "tc1",
        customId,
        user: { id: "u1", tag: "Alice#0001" },
        member: { voice: { channelId: voiceChannelId } },
        get deferred() { return deferred; },
        replied: false,
        isChatInputCommand: () => false,
        isButton: () => true,
        isStringSelectMenu: () => false,
        isRepliable: () => true,
        deferReply: async () => {
          deferred = true;
          deferCalls.push({ customId, method: "deferReply" });
        },
        deferUpdate: async () => {
          deferred = true;
          deferCalls.push({ customId, method: "deferUpdate" });
        },
        reply: async (payload: unknown) => { replies.push({ type: "reply", payload }); },
        editReply: async (payload: unknown) => { replies.push({ type: "editReply", payload }); },
        followUp: async (payload: unknown) => { replies.push({ type: "followUp", payload }); },
      } as unknown as Interaction;
    };

    // Play song 1 and queue song 2 via slash commands
    await handleInteraction(
      makeSlashInteraction("play", "vc-1", "https://youtu.be/one"),
      service,
      silentLogger,
    );
    await handleInteraction(
      makeSlashInteraction("play", "vc-1", "https://youtu.be/two"),
      service,
      silentLogger,
    );

    // Skip via button click updates in place via deferUpdate
    await handleInteraction(makeButtonInteraction(BUTTON_IDS.skip, "vc-1"), service, silentLogger);
    assert.equal(service.getQueue("g1").current?.identifier, "two");
    assert.equal(deferCalls[deferCalls.length - 1]?.method, "deferUpdate");
    const skippedEmbed = (
      replies[replies.length - 1]?.payload as {
        embeds: Array<{ toJSON(): { title?: string; description?: string; footer?: { text: string } } }>;
        components: unknown[];
      }
    );
    assert.equal(skippedEmbed.embeds[0]?.toJSON().title, "Now Playing");
    assert.ok(skippedEmbed.embeds[0]?.toJSON().footer?.text.includes("Skipped by Alice#0001"));
    assert.equal(skippedEmbed.components.length, 1);

    // Prev via button click updates in place via deferUpdate
    await handleInteraction(makeButtonInteraction(BUTTON_IDS.prev, "vc-1"), service, silentLogger);
    assert.equal(service.getQueue("g1").current?.identifier, "one");
    assert.equal(service.getQueue("g1").upcoming[0]?.identifier, "two");
    assert.equal(deferCalls[deferCalls.length - 1]?.method, "deferUpdate");
    const prevEmbed = (
      replies[replies.length - 1]?.payload as {
        embeds: Array<{ toJSON(): { title?: string; fields?: Array<{ name: string; value: string }>; footer?: { text: string } } }>;
      }
    ).embeds[0]?.toJSON();
    assert.equal(prevEmbed?.title, "Now Playing");
    assert.ok(prevEmbed?.fields?.some((f) => f.name === "Up Next" && f.value === "1 track"));
    assert.ok(prevEmbed?.footer?.text.includes("Previous by Alice#0001"));

    // User not in voice gets graceful error embed instead of throwing
    await handleInteraction(
      makeSlashInteraction("skip", null),
      service,
      silentLogger,
    );
    const lastReply = replies[replies.length - 1]?.payload as { embeds: Array<{ toJSON(): { description?: string } }> };
    assert.ok(lastReply.embeds[0]?.toJSON().description?.includes("Join a voice channel"));

    // Pause/resume & restart buttons update the existing message in place via deferUpdate
    await handleInteraction(
      makeButtonInteraction(BUTTON_IDS.togglePause, "vc-1"),
      service,
      silentLogger,
    );
    assert.equal(service.getQueue("g1").paused, true);
    assert.equal(deferCalls[deferCalls.length - 1]?.method, "deferUpdate");
    const pausedEmbed = (
      replies[replies.length - 1]?.payload as {
        embeds: Array<{ toJSON(): { title?: string; footer?: { text: string } } }>;
      }
    ).embeds[0]?.toJSON();
    assert.equal(pausedEmbed?.title, "Paused");
    assert.ok(pausedEmbed?.footer?.text.includes("Paused by Alice#0001"));

    // Clicking an in-place button outside VC sends an ephemeral followUp instead of overwriting the player card
    await handleInteraction(
      makeButtonInteraction(BUTTON_IDS.togglePause, null),
      service,
      silentLogger,
    );
    const notInVcFollowUp = replies[replies.length - 1];
    assert.equal(notInVcFollowUp?.type, "followUp");
    assert.equal((notInVcFollowUp?.payload as { ephemeral?: boolean }).ephemeral, true);

    await handleInteraction(
      makeButtonInteraction(BUTTON_IDS.restart, "vc-1"),
      service,
      silentLogger,
    );
    assert.equal(service.getQueue("g1").paused, false);
    assert.equal(deferCalls[deferCalls.length - 1]?.method, "deferUpdate");
    const restartEmbed = (
      replies[replies.length - 1]?.payload as {
        embeds: Array<{ toJSON(): { title?: string; footer?: { text: string } } }>;
      }
    ).embeds[0]?.toJSON();
    assert.equal(restartEmbed?.title, "Now Playing");
    assert.ok(restartEmbed?.footer?.text.includes("Restarted & resumed by Alice#0001"));

    await handleInteraction(
      makeSlashInteraction("seek", "vc-1", "1:15"),
      service,
      silentLogger,
    );

    // /loop single -> /loop playlist -> cycle button edits existing message in place
    await handleInteraction(
      makeSlashInteraction("loop", "vc-1", "single"),
      service,
      silentLogger,
    );
    assert.equal(service.getQueue("g1").loopMode, "single");

    await handleInteraction(
      makeButtonInteraction(BUTTON_IDS.cycleLoop, "vc-1"),
      service,
      silentLogger,
    );
    assert.equal(service.getQueue("g1").loopMode, "playlist");
    assert.equal(deferCalls[deferCalls.length - 1]?.method, "deferUpdate");
    const loopEmbed = (
      replies[replies.length - 1]?.payload as {
        embeds: Array<{
          toJSON(): {
            title?: string;
            fields?: Array<{ name: string; value: string }>;
            footer?: { text: string };
          };
        }>;
      }
    ).embeds[0]?.toJSON();
    assert.equal(loopEmbed?.title, "Now Playing");
    assert.ok(loopEmbed?.fields?.some((f) => f.name === "Loop" && f.value.includes("Playlist")));
    assert.ok(loopEmbed?.footer?.text.includes("Loop: Playlist (by Alice#0001)"));

    await handleInteraction(
      makeSlashInteraction("play", "vc-1", "https://youtu.be/three"),
      service,
      silentLogger,
    );
    await handleInteraction(
      makeSlashInteraction("shuffle", "vc-1"),
      service,
      silentLogger,
    );
    assert.deepEqual(
      [...service.getQueue("g1").upcoming.map((t) => t.identifier)].sort(),
      ["three", "two"],
    );

    await handleInteraction(
      makeSlashInteraction("clear", "vc-1"),
      service,
      silentLogger,
    );
    assert.equal(service.getQueue("g1").loopMode, "off");
    assert.equal(service.getQueue("g1").current, null);
    assert.equal(service.getQueue("g1").upcoming.length, 0);

    // /history lists played songs and select menu replays one immediately
    await handleInteraction(
      makeSlashInteraction("history", "vc-1"),
      service,
      silentLogger,
    );
    const historyEntries = service.getHistory({ guildId: "g1" });
    assert.ok(historyEntries.length >= 2);
    const pickId = String(historyEntries[0]!.id);

    let selectDeferred = false;
    const selectInteraction = {
      guildId: "g1",
      channelId: "tc1",
      customId: SELECT_IDS.historyPlay,
      values: [pickId],
      user: { id: "u2", tag: "Bob#0002" },
      member: { voice: { channelId: "vc-1" } },
      get deferred() { return selectDeferred; },
      replied: false,
      isChatInputCommand: () => false,
      isButton: () => false,
      isStringSelectMenu: () => true,
      isRepliable: () => true,
      deferReply: async () => { selectDeferred = true; },
      reply: async (payload: unknown) => { replies.push({ type: "reply", payload }); },
      editReply: async (payload: unknown) => { replies.push({ type: "editReply", payload }); },
      followUp: async (payload: unknown) => { replies.push({ type: "followUp", payload }); },
    } as unknown as Interaction;

    await handleInteraction(selectInteraction, service, silentLogger);
    assert.equal(service.getQueue("g1").current?.identifier, historyEntries[0]!.track.identifier);
  } finally {
    db.close();
  }
});

test("handlePrefixMessage handles !play, !skip, and !prev", async () => {
  const { db, service } = createInMemoryMusicService();
  try {
    const sent: unknown[] = [];
    const makeMessage = (content: string): Message =>
      ({
        content,
        guildId: "g2",
        channelId: "tc2",
        author: { id: "u1", tag: "Alice#0001", bot: false },
        member: { voice: { channelId: "vc-2" } },
        reply: async (payload: unknown) => {
          sent.push(payload);
        },
      }) as unknown as Message;

    await handlePrefixMessage(makeMessage("!p https://youtu.be/first"), "!", service, silentLogger);
    await handlePrefixMessage(makeMessage("!play https://youtu.be/second"), "!", service, silentLogger);
    await handlePrefixMessage(makeMessage("!s"), "!", service, silentLogger);
    assert.equal(service.getQueue("g2").current?.identifier, "second");

    await handlePrefixMessage(makeMessage("!prev"), "!", service, silentLogger);
    assert.equal(service.getQueue("g2").current?.identifier, "first");

    await handlePrefixMessage(makeMessage("!play https://youtu.be/third"), "!", service, silentLogger);
    await handlePrefixMessage(makeMessage("!loop playlist"), "!", service, silentLogger);
    assert.equal(service.getQueue("g2").loopMode, "playlist");

    await handlePrefixMessage(makeMessage("!shuffle"), "!", service, silentLogger);
    assert.deepEqual(
      [...service.getQueue("g2").upcoming.map((t) => t.identifier)].sort(),
      ["second", "third"],
    );
    assert.equal(sent.length, 7);
  } finally {
    db.close();
  }
});

test("MuzakDatabase creates file-backed SQLite DB and reopens idempotently", () => {
  const dir = mkdtempSync(join(tmpdir(), "muzak-db-test-"));
  const dbPath = join(dir, "nested", "muzak.db");

  try {
    const db1 = new MuzakDatabase(dbPath);
    const repo1 = new HistoryRepository(db1.db);
    repo1.recordPlay("g1", makeTrack("persisted", { id: "u1", tag: "Alice" }));
    db1.close();

    // Reopen existing DB -> migrations stay idempotent and data persists
    const db2 = new MuzakDatabase(dbPath);
    const repo2 = new HistoryRepository(db2.db);
    const recent = repo2.getRecent("g1", 5);
    assert.equal(recent.length, 1);
    assert.equal(recent[0]?.track.identifier, "persisted");
    db2.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("lavalink-client ManagerUtils.buildTrack round-trips cleanly with lavalinkTrackToMusicTrack", () => {
  const utils = new ManagerUtils();
  const built = utils.buildTrack(
    {
      encoded: "QAAAjQIAJVJpY2sgQXN0bGV5IC0gTmV2ZXIgR29ubmEgR2l2ZSBZb3UgVXA=",
      info: {
        identifier: "dQw4w9WgXcQ",
        isSeekable: true,
        author: "Rick Astley",
        length: 213_000,
        isStream: false,
        title: "Never Gonna Give You Up",
        uri: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        artworkUrl: null,
        isrc: null,
        sourceName: "youtube",
      },
      pluginInfo: {},
    },
    { id: "u1", tag: "Alice#0001" },
  );

  const musicTrack = lavalinkTrackToMusicTrack(built);
  assert.equal(musicTrack.identifier, "dQw4w9WgXcQ");
  assert.equal(musicTrack.durationMs, 213_000);
  assert.equal(musicTrack.requester.tag, "Alice#0001");
  assert.equal(utils.isTrack(built), true);
});

test("toLavalinkTrack builds lazy UnresolvedTrack for encoded-less Spotify playlist tracks while preserving display URI", () => {
  const utils = new ManagerUtils();
  const lazySpotifyTrack: MusicTrack = {
    encoded: "",
    identifier: "0DiWol3AO6WpXZgp0goxAV",
    title: "One More Time",
    author: "Daft Punk",
    uri: "https://open.spotify.com/track/0DiWol3AO6WpXZgp0goxAV",
    durationMs: 320_357,
    artworkUrl: "https://img.example/discovery.jpg",
    isStream: false,
    isSeekable: true,
    sourceName: "spotify",
    requester: { id: "u1", tag: "Alice#0001" },
  };

  const built = toLavalinkTrack({ utils }, lazySpotifyTrack);
  assert.equal(utils.isUnresolvedTrack(built), true);
  assert.equal(built.info.uri, undefined);
  assert.equal(built.info.sourceName, "ytmsearch");
  assert.equal(built.pluginInfo.url, "https://open.spotify.com/track/0DiWol3AO6WpXZgp0goxAV");

  const roundTripped = lavalinkTrackToMusicTrack(built);
  assert.equal(roundTripped.encoded, "");
  assert.equal(roundTripped.title, "One More Time");
  assert.equal(roundTripped.uri, "https://open.spotify.com/track/0DiWol3AO6WpXZgp0goxAV");
});

test("lazy UnresolvedTrack.resolve() enforces strict title + artist parity (Teardrop by Massive Attack)", async () => {
  const utils = new ManagerUtils();
  const lazyTeardrop: MusicTrack = {
    encoded: "",
    identifier: "67Hna13dNDkZvBpTXRIaOJ",
    title: "Teardrop",
    author: "Massive Attack, Elizabeth Fraser",
    uri: "https://open.spotify.com/track/67Hna13dNDkZvBpTXRIaOJ",
    durationMs: 330_773,
    artworkUrl: null,
    isStream: false,
    isSeekable: true,
    sourceName: "spotify",
    requester: { id: "u1", tag: "Alice#0001" },
  };

  const built = toLavalinkTrack({ utils }, lazyTeardrop);
  assert.equal(utils.isUnresolvedTrack(built), true);
  if (!utils.isUnresolvedTrack(built)) {
    assert.fail("Expected UnresolvedTrack");
  }

  const fakePlayer = {
    LavalinkManager: { utils },
    search: async (query: { query: string; source?: string }, requester: unknown) => {
      const wrongRelease = utils.buildTrack(
        {
          encoded: "enc-wrong",
          info: {
            identifier: "lRn5clxpAqw",
            isSeekable: true,
            author: "Release - Topic",
            length: 316_000,
            isStream: false,
            title: "Teardrop",
            uri: "https://www.youtube.com/watch?v=lRn5clxpAqw",
            artworkUrl: null,
            isrc: null,
            sourceName: "youtube",
          },
          pluginInfo: {},
        },
        requester,
      );
      const rightMassiveAttack = utils.buildTrack(
        {
          encoded: "enc-right",
          info: {
            identifier: "Tb0MC0jFv6M",
            isSeekable: true,
            author: "Massive Attack",
            length: 331_000,
            isStream: false,
            title: "Teardrop (feat. Elizabeth Fraser)",
            uri: "https://www.youtube.com/watch?v=Tb0MC0jFv6M",
            artworkUrl: null,
            isrc: null,
            sourceName: "youtube",
          },
          pluginInfo: {},
        },
        requester,
      );
      assert.equal(query.query, "Massive Attack - Teardrop");
      return {
        loadType: "search",
        exception: null,
        pluginInfo: {},
        playlist: null,
        tracks: [wrongRelease, rightMassiveAttack],
      };
    },
  } as unknown as Player;

  await built.resolve(fakePlayer);

  assert.equal(utils.isTrack(built), true);
  assert.equal(utils.isUnresolvedTrack(built), false);
  assert.equal(built.info.identifier, "Tb0MC0jFv6M");
  assert.equal(built.info.author, "Massive Attack");
  assert.equal(built.encoded, "enc-right");
});

test("handleInteraction executes /search and select menu picks to play when idle and queue when busy", async () => {
  const { db, service } = createInMemoryMusicService();
  try {
    const replies: Array<{ type: string; payload: unknown }> = [];

    const makeSlashSearch = (query: string): Interaction => {
      let deferred = false;
      return {
        guildId: "g1",
        channelId: "tc1",
        commandName: "search",
        user: { id: "u1", tag: "Alice#0001" },
        member: { voice: { channelId: "vc-1" } },
        options: {
          getString: () => query,
          getUser: () => null,
          getInteger: () => null,
        },
        get deferred() { return deferred; },
        replied: false,
        isChatInputCommand: () => true,
        isButton: () => false,
        isStringSelectMenu: () => false,
        isRepliable: () => true,
        deferReply: async () => { deferred = true; },
        reply: async (payload: unknown) => { replies.push({ type: "reply", payload }); },
        editReply: async (payload: unknown) => { replies.push({ type: "editReply", payload }); },
        followUp: async (payload: unknown) => { replies.push({ type: "followUp", payload }); },
      } as unknown as Interaction;
    };

    const makeSelectMenu = (value: string, voiceChannelId: string | null): Interaction => {
      let deferred = false;
      return {
        guildId: "g1",
        channelId: "tc1",
        customId: SELECT_IDS.searchPick,
        values: [value],
        user: { id: "u1", tag: "Alice#0001" },
        member: { voice: { channelId: voiceChannelId } },
        get deferred() { return deferred; },
        replied: false,
        isChatInputCommand: () => false,
        isButton: () => false,
        isStringSelectMenu: () => true,
        isRepliable: () => true,
        deferReply: async () => { deferred = true; },
        reply: async (payload: unknown) => { replies.push({ type: "reply", payload }); },
        editReply: async (payload: unknown) => { replies.push({ type: "editReply", payload }); },
        followUp: async (payload: unknown) => { replies.push({ type: "followUp", payload }); },
      } as unknown as Interaction;
    };

    await handleInteraction(makeSlashSearch("boards of canada"), service, silentLogger);
    const searchReply = replies[replies.length - 1]?.payload as {
      embeds: Array<{ toJSON(): { title?: string; description?: string } }>;
      components: Array<{
        toJSON(): {
          components: Array<{ custom_id?: string; options?: Array<{ value: string }> }>;
        };
      }>;
    };
    assert.equal(searchReply.embeds[0]?.toJSON().title, "Search Results");
    const menuRow = searchRowFromReply(searchReply);
    assert.equal(menuRow.custom_id, SELECT_IDS.searchPick);
    assert.equal(menuRow.options?.length, 5);

    const pickFirstValue = menuRow.options![0]!.value;
    const pickThirdValue = menuRow.options![2]!.value;

    // Pick #1 when idle -> starts playing immediately
    await handleInteraction(makeSelectMenu(pickFirstValue, "vc-1"), service, silentLogger);
    assert.equal(service.getQueue("g1").current?.identifier, "boards of canada-1");
    assert.equal(service.getQueue("g1").upcoming.length, 0);

    // Pick #3 while playing -> added to queue
    await handleInteraction(makeSelectMenu(pickThirdValue, "vc-1"), service, silentLogger);
    assert.equal(service.getQueue("g1").upcoming.length, 1);
    assert.equal(service.getQueue("g1").upcoming[0]?.identifier, "boards of canada-3");

    // Prefix !search returns a search menu too
    const prefixReplies: unknown[] = [];
    const prefixMessage = {
      content: "!search massive attack",
      guildId: "g1",
      channelId: "tc1",
      author: { id: "u1", tag: "Alice#0001", bot: false },
      member: { voice: { channelId: "vc-1" } },
      reply: async (payload: unknown) => {
        prefixReplies.push(payload);
      },
    } as unknown as Message;
    await handlePrefixMessage(prefixMessage, "!", service, silentLogger);
    const prefixPayload = prefixReplies[0] as {
      embeds: Array<{ toJSON(): { title?: string } }>;
      components: Array<{ toJSON(): { components: Array<{ custom_id?: string; options?: unknown[] }> } }>;
    };
    assert.equal(prefixPayload.embeds[0]?.toJSON().title, "Search Results");
    assert.equal(prefixPayload.components[0]?.toJSON().components[0]?.custom_id, SELECT_IDS.searchPick);
    assert.equal(prefixPayload.components[0]?.toJSON().components[0]?.options?.length, 5);
  } finally {
    db.close();
  }
});

function searchRowFromReply(reply: {
  components: Array<{
    toJSON(): {
      components: Array<{ custom_id?: string; options?: Array<{ value: string }> }>;
    };
  }>;
}) {
  return reply.components[0]!.toJSON().components[0]!;
}

test("Single Live Player Card: /play registers card, queuing & slash commands sync it without duplicate buttons, and /clear finalizes it", async () => {
  const { db, service } = createInMemoryMusicService();
  try {
    const cardEdits: Array<{ id: string; payload: { embeds?: Array<{ toJSON(): Record<string, unknown> }>; components: unknown[] } }> = [];
    let msgSeq = 0;

    const makeMessageHandle = (id: string) => ({
      id,
      channelId: "tc1",
      edit: async (payload: { embeds?: Array<{ toJSON(): Record<string, unknown> }>; components: unknown[] }) => {
        cardEdits.push({ id, payload });
        return makeMessageHandle(id);
      },
    });

    const cards = new PlayerCardManager({
      getChannel: async () => null,
      getQueue: (guildId) => service.getQueue(guildId),
      logger: silentLogger,
    });

    const replies: Array<{
      commandName?: string;
      ephemeral?: boolean;
      components: unknown[];
      embeds: Array<{ toJSON(): Record<string, unknown> }>;
    }> = [];

    const makeSlash = (commandName: string, query?: string): Interaction => {
      let deferred = false;
      let deferredEphemeral = false;
      return {
        guildId: "g1",
        channelId: "tc1",
        commandName,
        user: { id: "u1", tag: "Alice#0001" },
        member: { voice: { channelId: "vc-1" } },
        options: {
          getString: (_name: string) => query ?? null,
          getUser: () => null,
          getInteger: () => null,
          getBoolean: () => null,
        },
        get deferred() { return deferred; },
        replied: false,
        isChatInputCommand: () => true,
        isButton: () => false,
        isStringSelectMenu: () => false,
        isRepliable: () => true,
        deferReply: async (opts?: { ephemeral?: boolean }) => {
          deferred = true;
          deferredEphemeral = Boolean(opts?.ephemeral);
        },
        reply: async (payload: {
          ephemeral?: boolean;
          embeds?: Array<{ toJSON(): Record<string, unknown> }>;
          components?: unknown[];
        }) => {
          replies.push({
            commandName,
            ephemeral: Boolean(payload.ephemeral),
            embeds: payload.embeds ?? [],
            components: payload.components ?? [],
          });
        },
        editReply: async (payload: { embeds: Array<{ toJSON(): Record<string, unknown> }>; components?: unknown[] }) => {
          const id = `msg-${++msgSeq}`;
          replies.push({
            commandName,
            ephemeral: deferredEphemeral,
            embeds: payload.embeds,
            components: payload.components ?? [],
          });
          return makeMessageHandle(id);
        },
        followUp: async () => {},
      } as unknown as Interaction;
    };

    // 1. First /play registers msg-1 with control buttons
    await handleInteraction(makeSlash("play", "https://youtu.be/song1"), service, silentLogger, cards);
    assert.equal(cards.hasActiveCard("g1"), true);
    assert.equal(replies[0]?.ephemeral, false);
    assert.equal(replies[0]?.components.length, 1);

    // 2. Second /play queues song2 -> reply has no buttons, msg-1 is edited to show Up Next: 1 track
    await handleInteraction(makeSlash("play", "https://youtu.be/song2"), service, silentLogger, cards);
    assert.equal(replies[1]?.ephemeral, false);
    assert.equal(replies[1]?.components.length, 0);
    assert.equal(cardEdits.length, 1);
    assert.equal(cardEdits[0]?.id, "msg-1");
    const fields1 = (cardEdits[0]?.payload.embeds?.[0]?.toJSON().fields as Array<{ name: string; value: string }>) ?? [];
    assert.ok(fields1.some((f) => f.name === "Up Next" && f.value === "1 track"));

    // 3. /pause replies EPHEMERALLY and syncs msg-1 in place without adding duplicate buttons
    await handleInteraction(makeSlash("pause"), service, silentLogger, cards);
    assert.equal(replies[2]?.ephemeral, true);
    assert.equal(replies[2]?.components.length, 0);
    assert.equal(cardEdits.length, 2);
    assert.equal(cardEdits[1]?.payload.embeds?.[0]?.toJSON().title, "Paused");

    // 4. /loop playlist replies EPHEMERALLY and syncs msg-1 in place
    await handleInteraction(makeSlash("loop", "playlist"), service, silentLogger, cards);
    assert.equal(replies[3]?.ephemeral, true);
    assert.equal(replies[3]?.components.length, 0);
    assert.equal(cardEdits.length, 3);
    const fields3 = (cardEdits[2]?.payload.embeds?.[0]?.toJSON().fields as Array<{ name: string; value: string }>) ?? [];
    assert.ok(fields3.some((f) => f.name === "Loop" && f.value.includes("Playlist")));

    // 4a. /autoplay toggles Radio mode ephemerally and syncs msg-1 with Radio badge
    await handleInteraction(makeSlash("autoplay"), service, silentLogger, cards);
    assert.equal(replies.at(-1)?.commandName, "autoplay");
    assert.equal(replies.at(-1)?.ephemeral, true);
    assert.equal(service.getQueue("g1").autoplay, true);
    const autoplayFields = (cardEdits.at(-1)?.payload.embeds?.[0]?.toJSON().fields as Array<{ name: string; value: string }>) ?? [];
    assert.ok(autoplayFields.some((f) => f.name === "Radio" && f.value.includes("Autoplay")));

    // 4b. /nowplaying posts a public card with progress bar + controls and retires the previous card
    await handleInteraction(makeSlash("nowplaying"), service, silentLogger, cards);
    const npReply = replies.at(-1)!;
    assert.equal(npReply.commandName, "nowplaying");
    assert.equal(npReply.ephemeral, false);
    assert.equal(npReply.components.length, 1);
    assert.ok(String(npReply.embeds[0]?.toJSON().description).includes("0:00"));

    // 5. Skipping song1 -> song2 updates card in place; skipping song2 (last) renders Playback Finished
    const makeBtn = (customId: string): Interaction =>
      ({
        guildId: "g1",
        channelId: "tc1",
        customId,
        user: { id: "u1", tag: "Alice#0001" },
        member: { voice: { channelId: "vc-1" } },
        deferred: false,
        replied: false,
        isChatInputCommand: () => false,
        isButton: () => true,
        isStringSelectMenu: () => false,
        isRepliable: () => true,
        deferReply: async () => {},
        deferUpdate: async () => {},
        reply: async () => {},
        editReply: async (payload: { embeds: Array<{ toJSON(): Record<string, unknown> }>; components?: unknown[] }) => {
          replies.push({ embeds: payload.embeds, components: payload.components ?? [] });
          return makeMessageHandle("msg-1");
        },
        followUp: async () => {},
      }) as unknown as Interaction;

    await handleInteraction(makeBtn(BUTTON_IDS.skip), service, silentLogger, cards);
    assert.equal(cards.hasActiveCard("g1"), true);
    assert.equal(replies.at(-1)?.embeds[0]?.toJSON().title, "Now Playing");

    // Disable playlist loop (playlist -> off) and autoplay, then skipping song2 finishes playback
    await handleInteraction(makeBtn(BUTTON_IDS.cycleLoop), service, silentLogger, cards);
    assert.equal(service.getQueue("g1").loopMode, "off");
    await handleInteraction(makeSlash("autoplay"), service, silentLogger, cards);
    assert.equal(service.getQueue("g1").autoplay, false);

    await handleInteraction(makeBtn(BUTTON_IDS.skip), service, silentLogger, cards);
    assert.equal(cards.hasActiveCard("g1"), false);
    assert.equal(replies.at(-1)?.embeds[0]?.toJSON().title, "Playback Finished");
    assert.deepEqual(replies.at(-1)?.components, []);

    await handleInteraction(makeSlash("play", "https://youtu.be/song3"), service, silentLogger, cards);
    assert.equal(cards.hasActiveCard("g1"), true);

    // 6. /clear finalizes msg-1 and clears components
    await handleInteraction(makeSlash("clear"), service, silentLogger, cards);
    assert.equal(cards.hasActiveCard("g1"), false);
    assert.equal(cardEdits.at(-1)?.payload.embeds?.[0]?.toJSON().title, "Queue Cleared");
    assert.deepEqual(cardEdits.at(-1)?.payload.components, []);
  } finally {
    db.close();
  }
});

test("/queue pagination buttons, /playnext float-to-bottom, and ephemeral /move, /remove work end-to-end", async () => {
  const { db, service } = createInMemoryMusicService();
  try {
    const channelSends: Array<{ id: string; channelId: string }> = [];
    const deletedIds: string[] = [];
    let sendSeq = 0;

    const cards = new PlayerCardManager({
      getChannel: async (channelId) => ({
        lastMessageId: "some-newer-msg",
        send: async () => {
          const id = `floated-${++sendSeq}`;
          channelSends.push({ id, channelId });
          return {
            id,
            channelId,
            edit: async () => ({}),
            delete: async () => {
              deletedIds.push(id);
            },
          };
        },
      }),
      getQueue: (guildId) => service.getQueue(guildId),
      logger: silentLogger,
    });

    const interactions: Array<{
      commandName?: string;
      ephemeral?: boolean;
      embeds: Array<{ toJSON(): Record<string, unknown> }>;
      components: Array<{ toJSON(): { components: Array<{ custom_id?: string; disabled?: boolean }> } }>;
    }> = [];
    let deferUpdateCalled = 0;

    const makeSlash = (
      commandName: string,
      opts: { query?: string; ints?: Record<string, number> } = {},
    ): Interaction => {
      let deferred = false;
      let deferredEphemeral = false;
      return {
        guildId: "g1",
        channelId: "tc1",
        commandName,
        user: { id: "u1", tag: "Alice#0001" },
        member: { voice: { channelId: "vc-1" } },
        options: {
          getString: (_name: string) => opts.query ?? null,
          getUser: () => null,
          getInteger: (name: string) => opts.ints?.[name] ?? null,
        },
        get deferred() { return deferred; },
        replied: false,
        isChatInputCommand: () => true,
        isButton: () => false,
        isStringSelectMenu: () => false,
        isRepliable: () => true,
        deferReply: async (replyOpts?: { ephemeral?: boolean }) => {
          deferred = true;
          deferredEphemeral = Boolean(replyOpts?.ephemeral);
        },
        reply: async (payload: {
          ephemeral?: boolean;
          embeds: Array<{ toJSON(): Record<string, unknown> }>;
          components?: Array<{ toJSON(): { components: Array<{ custom_id?: string; disabled?: boolean }> } }>;
        }) => {
          interactions.push({
            commandName,
            ephemeral: Boolean(payload.ephemeral),
            embeds: payload.embeds,
            components: payload.components ?? [],
          });
        },
        editReply: async (payload: {
          embeds: Array<{ toJSON(): Record<string, unknown> }>;
          components?: Array<{ toJSON(): { components: Array<{ custom_id?: string; disabled?: boolean }> } }>;
        }) => {
          const id = `msg-${interactions.length + 1}`;
          interactions.push({
            commandName,
            ephemeral: deferredEphemeral,
            embeds: payload.embeds,
            components: payload.components ?? [],
          });
          return {
            id,
            channelId: "tc1",
            edit: async () => ({}),
            delete: async () => {
              deletedIds.push(id);
            },
          };
        },
        followUp: async () => {},
      } as unknown as Interaction;
    };

    // Start 1st track + queue 11 more tracks -> 11 upcoming = 2 queue pages
    await handleInteraction(makeSlash("play", { query: "https://youtu.be/cur" }), service, silentLogger, cards);
    for (let i = 1; i <= 11; i++) {
      await handleInteraction(makeSlash("play", { query: `https://youtu.be/q${i}` }), service, silentLogger, cards);
    }

    // /queue opens page 1 with Prev disabled and Next active (page 2)
    await handleInteraction(makeSlash("queue"), service, silentLogger, cards);
    const q1 = interactions.at(-1)!;
    assert.ok(String(q1.embeds[0]?.toJSON().description).includes("`10.`"));
    assert.equal(q1.components[0]?.toJSON().components[0]?.disabled, true);
    assert.equal(q1.components[0]?.toJSON().components[2]?.custom_id, `${BUTTON_IDS.queuePagePrefix}2`);
    assert.equal(q1.components[0]?.toJSON().components[2]?.disabled, false);

    // Clicking Next button edits queue message in place via deferUpdate to page 2
    await handleInteraction(
      {
        guildId: "g1",
        channelId: "tc1",
        customId: `${BUTTON_IDS.queuePagePrefix}2`,
        user: { id: "u1", tag: "Alice#0001" },
        member: { voice: null },
        deferred: false,
        replied: false,
        isChatInputCommand: () => false,
        isButton: () => true,
        isStringSelectMenu: () => false,
        isRepliable: () => true,
        deferUpdate: async () => { deferUpdateCalled++; },
        editReply: async (payload: {
          embeds: Array<{ toJSON(): Record<string, unknown> }>;
          components?: Array<{ toJSON(): { components: Array<{ custom_id?: string; disabled?: boolean }> } }>;
        }) => {
          interactions.push({
            embeds: payload.embeds,
            components: payload.components ?? [],
          });
        },
      } as unknown as Interaction,
      service,
      silentLogger,
      cards,
    );
    assert.equal(deferUpdateCalled, 1);
    const q2 = interactions.at(-1)!;
    assert.ok(String(q2.embeds[0]?.toJSON().description).includes("`11.`"));
    assert.equal(q2.components[0]?.toJSON().components[0]?.disabled, false);
    assert.equal(q2.components[0]?.toJSON().components[2]?.disabled, true);

    // /playnext floats card; ephemeral /move and /remove keep chat clean; public /jump floats card
    const sendsBeforePlaynext = channelSends.length;
    await handleInteraction(makeSlash("playnext", { query: "https://youtu.be/vip" }), service, silentLogger, cards);
    assert.equal(service.getQueue("g1").upcoming[0]?.identifier, "vip");
    assert.equal(channelSends.length, sendsBeforePlaynext + 1);
    assert.ok(deletedIds.length >= 1);

    await handleInteraction(makeSlash("move", { ints: { from: 3, to: 1 } }), service, silentLogger, cards);
    assert.equal(service.getQueue("g1").upcoming[0]?.identifier, "q2");
    assert.equal(interactions.at(-1)?.ephemeral, true);

    await handleInteraction(makeSlash("remove", { ints: { position: 2 } }), service, silentLogger, cards);
    assert.equal(service.getQueue("g1").upcoming[1]?.identifier, "q1");
    assert.equal(interactions.at(-1)?.ephemeral, true);

    await handleInteraction(makeSlash("jump", { ints: { position: 2 } }), service, silentLogger, cards);
    assert.equal(service.getQueue("g1").current?.identifier, "q1");
    assert.equal(interactions.at(-1)?.ephemeral, false);
  } finally {
    db.close();
  }
});

test("handleInteraction routes /play and /playnext autocomplete across SQLite history, YouTube suggest, URLs, and expired interactions", async () => {
  const suggestCalls: string[] = [];
  const { db, history, service } = createInMemoryMusicService({
    youtubeSuggest: {
      suggest: async (q) => {
        suggestCalls.push(q);
        return [
          "daft",
          "daft punk instant crush",
          "daft punk get lucky",
          "daft punk around the world",
        ];
      },
    },
  });

  try {
    const requester = { id: "u1", tag: "Alice#0001" };
    history.recordPlay("g1", {
      ...makeTrack("ic1", requester),
      title: "Instant Crush",
      author: "Daft Punk",
      uri: "https://www.youtube.com/watch?v=ic1&pp=tracking",
    }, 1000);
    history.recordPlay("g1", {
      ...makeTrack("ic1", requester),
      title: "Instant Crush",
      author: "Daft Punk",
      uri: "https://www.youtube.com/watch?v=ic1",
    }, 2000);
    history.recordPlay("g1", {
      ...makeTrack("td1", requester),
      title: "Teardrop",
      author: "Massive Attack",
      uri: "https://www.youtube.com/watch?v=td1",
    }, 3000);

    const makeAutocomplete = (
      commandName: string,
      value: string,
      respondImpl?: (choices: AutocompleteChoice[]) => Promise<void>,
    ) => {
      const captured: AutocompleteChoice[][] = [];
      let responded = false;
      const interaction = {
        guildId: "g1",
        channelId: "tc1",
        commandName,
        user: requester,
        get responded() {
          return responded;
        },
        options: {
          getFocused: () => ({ name: "query", value }),
        },
        isAutocomplete: () => true,
        isChatInputCommand: () => false,
        isButton: () => false,
        isStringSelectMenu: () => false,
        isRepliable: () => false,
        respond: async (choices: AutocompleteChoice[]) => {
          if (respondImpl) {
            await respondImpl(choices);
          }
          responded = true;
          captured.push(choices);
        },
      } as unknown as Interaction;
      return { interaction, captured };
    };

    // 1. Empty /play focus returns deduplicated recent SQLite history without hitting YouTube suggest
    const emptyCase = makeAutocomplete("play", "");
    await handleInteraction(emptyCase.interaction, service, silentLogger);
    assert.equal(suggestCalls.length, 0);
    assert.deepEqual(emptyCase.captured[0], [
      { name: "🕘 Teardrop — Massive Attack", value: "https://www.youtube.com/watch?v=td1" },
      { name: "🕘 Instant Crush — Daft Punk", value: "https://www.youtube.com/watch?v=ic1" },
    ]);

    // 2. Typing on /playnext pins exact query at index 0, then history match, then deduplicated YouTube suggestions
    const typedCase = makeAutocomplete("playnext", "daft");
    await handleInteraction(typedCase.interaction, service, silentLogger);
    assert.deepEqual(suggestCalls, ["daft"]);
    const typedChoices = typedCase.captured[0]!;
    assert.deepEqual(typedChoices[0], { name: "🔍 daft", value: "daft" });
    assert.equal(typedChoices[1]?.name, "🕘 Instant Crush — Daft Punk");
    assert.equal(typedChoices[1]?.value, "https://www.youtube.com/watch?v=ic1");
    assert.equal(typedChoices[2]?.name, "🔍 daft punk instant crush");
    assert.equal(typedChoices[2]?.value, "daft punk instant crush");
    assert.equal(typedChoices.filter((c) => c.value === "daft").length, 1);

    // 3. Pasted URL skips YouTube suggestions completely
    const urlCase = makeAutocomplete("play", "https://youtu.be/ic1");
    await handleInteraction(urlCase.interaction, service, silentLogger);
    assert.deepEqual(suggestCalls, ["daft"]);
    assert.equal(urlCase.captured[0]?.length, 0);

    // 4. Expired Discord autocomplete error (10062) is swallowed silently
    const expiredCase = makeAutocomplete("play", "daft", async () => {
      const err = new Error("Unknown interaction") as Error & { code: number };
      err.code = 10062;
      throw err;
    });
    await handleInteraction(expiredCase.interaction, service, silentLogger);
  } finally {
    db.close();
  }
});

test("handleInteraction and handlePrefixMessage support /lyrics, pagination buttons, explicit queries, and error handling", async () => {
  const longBody = Array.from(
    { length: 24 },
    (_, i) => `[Verse ${i + 1}]\nLine one for verse ${i + 1}\nLine two for verse ${i + 1}\nLine three for verse ${i + 1}`,
  ).join("\n\n");

  const { db, service } = createInMemoryMusicService({
    lyrics: {
      lookupTrack: async ({ title }) => {
        if (title.includes("Missing")) return null;
        return {
          trackName: "Passenger",
          artistName: "Deftones",
          albumName: "White Pony",
          lyrics: longBody,
          instrumental: false,
          source: "lrclib",
        };
      },
      lookupQuery: async (q) => {
        if (q.toLowerCase() === "nothing") return null;
        return {
          trackName: "Orion",
          artistName: "Metallica",
          albumName: "Master of Puppets",
          lyrics: "",
          instrumental: true,
          source: "lrclib",
        };
      },
    },
  });

  try {
    const slashReplies: Array<{
      deferredEphemeral?: boolean;
      embeds: Array<{ toJSON(): Record<string, unknown> }>;
      components: Array<{ toJSON(): { components: Array<{ custom_id?: string; disabled?: boolean }> } }>;
    }> = [];

    const makeLyricsSlash = (query?: string): Interaction => {
      let deferred = false;
      let deferredEphemeral = false;
      return {
        guildId: "g1",
        channelId: "tc1",
        commandName: "lyrics",
        user: { id: "u1", tag: "Alice#0001" },
        member: { voice: { channelId: "vc1" } },
        options: {
          getString: (name: string) => (name === "query" ? query ?? null : null),
          getUser: () => null,
          getInteger: () => null,
          getBoolean: () => null,
        },
        get deferred() { return deferred; },
        replied: false,
        isAutocomplete: () => false,
        isChatInputCommand: () => true,
        isButton: () => false,
        isStringSelectMenu: () => false,
        isRepliable: () => true,
        deferReply: async (opts?: { ephemeral?: boolean }) => {
          deferred = true;
          deferredEphemeral = Boolean(opts?.ephemeral);
        },
        reply: async (payload: {
          embeds: Array<{ toJSON(): Record<string, unknown> }>;
          components?: Array<{ toJSON(): { components: Array<{ custom_id?: string; disabled?: boolean }> } }>;
        }) => {
          slashReplies.push({
            deferredEphemeral,
            embeds: payload.embeds,
            components: payload.components ?? [],
          });
        },
        editReply: async (payload: {
          embeds: Array<{ toJSON(): Record<string, unknown> }>;
          components?: Array<{ toJSON(): { components: Array<{ custom_id?: string; disabled?: boolean }> } }>;
        }) => {
          slashReplies.push({
            deferredEphemeral,
            embeds: payload.embeds,
            components: payload.components ?? [],
          });
        },
        followUp: async () => {},
      } as unknown as Interaction;
    };

    // 1. Calling /lyrics when nothing is playing errors cleanly
    await handleInteraction(makeLyricsSlash(), service, silentLogger);
    assert.equal(slashReplies.at(-1)?.deferredEphemeral, true);
    assert.ok(String(slashReplies.at(-1)?.embeds[0]?.toJSON().description).includes("Nothing is currently playing"));

    // 2. Explicit query works even without an active player
    await handleInteraction(makeLyricsSlash("orion"), service, silentLogger);
    assert.equal(slashReplies.at(-1)?.deferredEphemeral, true);
    assert.equal(slashReplies.at(-1)?.embeds[0]?.toJSON().title, "🎤 Orion");
    assert.equal(slashReplies.at(-1)?.components.length, 0);

    // 3. Start playback -> /lyrics uses current track and supports Next page button
    await service.play({
      guildId: "g1",
      voiceChannelId: "vc1",
      textChannelId: "tc1",
      query: "https://www.youtube.com/watch?v=passenger1",
      requester: { id: "u1", tag: "Alice#0001" },
    });

    await handleInteraction(makeLyricsSlash(), service, silentLogger);
    const page1 = slashReplies.at(-1)!;
    assert.equal(page1.deferredEphemeral, true);
    assert.equal(page1.embeds[0]?.toJSON().title, "🎤 Passenger");
    assert.ok(String(page1.embeds[0]?.toJSON().description).includes("[Verse 1]"));
    const nextCustomId = page1.components[0]?.toJSON().components[2]?.custom_id!;
    assert.ok(nextCustomId?.startsWith(BUTTON_IDS.lyricsPagePrefix));

    let deferUpdateCalled = 0;
    await handleInteraction(
      {
        guildId: "g1",
        channelId: "tc1",
        customId: nextCustomId,
        user: { id: "u1", tag: "Alice#0001" },
        member: { voice: null },
        deferred: false,
        replied: false,
        isAutocomplete: () => false,
        isChatInputCommand: () => false,
        isButton: () => true,
        isStringSelectMenu: () => false,
        isRepliable: () => true,
        deferUpdate: async () => { deferUpdateCalled++; },
        editReply: async (payload: {
          embeds: Array<{ toJSON(): Record<string, unknown> }>;
          components?: Array<{ toJSON(): { components: Array<{ custom_id?: string; disabled?: boolean }> } }>;
        }) => {
          slashReplies.push({
            embeds: payload.embeds,
            components: payload.components ?? [],
          });
        },
      } as unknown as Interaction,
      service,
      silentLogger,
    );
    assert.equal(deferUpdateCalled, 1);
    const page2 = slashReplies.at(-1)!;
    const page2Footer = (page2.embeds[0]?.toJSON().footer as { text?: string } | undefined)?.text ?? "";
    assert.ok(page2Footer.includes("Page 2/"));

    // 4. Prefix !lyrics works cleanly
    const prefixReplies: Array<{ embeds: Array<{ toJSON(): Record<string, unknown> }> }> = [];
    await handlePrefixMessage(
      {
        guildId: "g1",
        channelId: "tc1",
        content: "!ly orion",
        author: { id: "u1", tag: "Alice#0001", bot: false },
        member: { voice: { channelId: "vc1" } },
        reply: async (payload: { embeds: Array<{ toJSON(): Record<string, unknown> }> }) => {
          prefixReplies.push(payload);
          return null;
        },
        channel: { send: async () => null },
      } as unknown as Message,
      "!",
      service,
      silentLogger,
    );
    assert.equal(prefixReplies.at(-1)?.embeds[0]?.toJSON().title, "🎤 Orion");

    // 5. Missing lyrics returns LYRICS_NOT_FOUND error embed
    await handleInteraction(makeLyricsSlash("nothing"), service, silentLogger);
    assert.ok(String(slashReplies.at(-1)?.embeds[0]?.toJSON().description).includes("No lyrics found"));
  } finally {
    db.close();
  }
});
