import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.js";
import { ALL_COMMANDS, COMMAND_MAP } from "../src/discord/commands/index.js";
import {
  buildAutoplayEmbed,
  buildClearEmbed,
  buildHistoryEmbed,
  buildHistorySelectRow,
  buildJumpEmbed,
  buildLoopEmbed,
  buildLyricsPage,
  buildLyricsPaginationRow,
  buildMoveEmbed,
  buildPauseEmbed,
  buildPlayerControlsRow,
  buildPlayResultEmbed,
  buildPrevEmbed,
  buildQueueEmbed,
  buildQueuePage,
  buildQueuePaginationRow,
  buildRemoveEmbed,
  buildRestartEmbed,
  buildSearchResultsEmbed,
  buildSearchSelectRow,
  buildSeekEmbed,
  buildShuffleEmbed,
  buildSkipEmbed,
  BUTTON_IDS,
  formatDuration,
  formatProgressBar,
} from "../src/discord/embeds.js";
import { parsePrefixMessage } from "../src/discord/prefixCommands.js";
import type { MusicTrack } from "../src/types/music.js";

const sampleTrack: MusicTrack = {
  encoded: "enc-1",
  identifier: "vid1",
  title: "Daft Punk - Harder, Better, Faster, Stronger",
  author: "Daft Punk",
  uri: "https://www.youtube.com/watch?v=vid1",
  durationMs: 225_000,
  artworkUrl: null,
  isStream: false,
  isSeekable: true,
  sourceName: "youtube",
  requester: { id: "u1", tag: "Alice#0001" },
};

test("Slash command registry exposes all commands with valid JSON", () => {
  const names = ALL_COMMANDS.map((c) => c.data.name).sort();
  assert.deepEqual(names, [
    "autoplay",
    "clear",
    "history",
    "jump",
    "leave",
    "loop",
    "lyrics",
    "move",
    "nowplaying",
    "pause",
    "play",
    "playnext",
    "prev",
    "queue",
    "remove",
    "restart",
    "resume",
    "search",
    "seek",
    "shuffle",
    "skip",
  ]);

  for (const cmd of ALL_COMMANDS) {
    assert.equal(COMMAND_MAP.get(cmd.data.name), cmd);
    const json = cmd.data.toJSON();
    assert.equal(json.name, cmd.data.name);
    assert.ok(json.description.length > 0);
  }

  const playJson = COMMAND_MAP.get("play")?.data.toJSON() as {
    options?: Array<{ name: string; autocomplete?: boolean }>;
  };
  const playNextJson = COMMAND_MAP.get("playnext")?.data.toJSON() as {
    options?: Array<{ name: string; autocomplete?: boolean }>;
  };
  assert.equal(playJson.options?.find((o) => o.name === "query")?.autocomplete, true);
  assert.equal(playNextJson.options?.find((o) => o.name === "query")?.autocomplete, true);
});

test("parsePrefixMessage parses commands and arguments cleanly", () => {
  assert.deepEqual(parsePrefixMessage("!play https://youtu.be/abc", "!"), {
    command: "play",
    args: "https://youtu.be/abc",
  });
  assert.deepEqual(parsePrefixMessage("!SKIP", "!"), {
    command: "skip",
    args: "",
  });
  assert.equal(parsePrefixMessage("hello world", "!"), null);
  assert.equal(parsePrefixMessage("!", "!"), null);
});

test("formatDuration and embed builders produce clean Discord payloads", () => {
  assert.equal(formatDuration(0), "0:00");
  assert.equal(formatDuration(225_000), "3:45");
  assert.equal(formatDuration(3_725_000), "1:02:05");
  assert.equal(formatDuration(0, true), "LIVE");
  assert.equal(formatProgressBar(0, 180_000), "`0:00` ●───────────── `3:00`");
  assert.equal(formatProgressBar(90_000, 180_000), "`1:30` ━━━━━━━●────── `3:00`");
  assert.equal(formatProgressBar(180_000, 180_000), "`3:00` ━━━━━━━━━━━━━● `3:00`");
  assert.equal(formatProgressBar(0, 0, true), "🔴 LIVE");

  const playEmbed = buildPlayResultEmbed({
    mode: "playing",
    track: sampleTrack,
    addedCount: 1,
    playlistName: null,
    queuePosition: 0,
    startedPlayback: true,
    cacheHit: false,
  }).toJSON();
  assert.equal(playEmbed.title, "Now Playing");

  const skipEmbed = buildSkipEmbed({
    skippedTrack: sampleTrack,
    nextTrack: null,
  }).toJSON();
  assert.equal(skipEmbed.title, "Skipped");

  const prevEmbed = buildPrevEmbed({
    track: sampleTrack,
    requeuedCurrent: null,
    fromDatabaseHistory: true,
  }).toJSON();
  assert.equal(prevEmbed.title, "Previous Track");
  assert.ok(prevEmbed.footer?.text.includes("saved playback history"));

  const queueEmbed = buildQueueEmbed({
    current: sampleTrack,
    upcoming: [],
    previous: [],
    playing: true,
    paused: false,
    loopMode: "playlist",
  }).toJSON();
  assert.equal(queueEmbed.title, "Queue");
  assert.ok(queueEmbed.footer?.text.includes("Loop: Playlist"));
  assert.equal(buildQueuePaginationRow(1, 1), null);

  // Queue pagination across 25 tracks (3 pages of 10)
  const manyTracks = Array.from({ length: 25 }, (_, i) => ({
    ...sampleTrack,
    identifier: `q-${i + 1}`,
    title: `Queue Track ${i + 1}`,
  }));
  const page2 = buildQueuePage(
    {
      current: sampleTrack,
      upcoming: manyTracks,
      previous: [],
      playing: true,
      paused: false,
      loopMode: "off",
    },
    2,
  );
  assert.equal(page2.page, 2);
  assert.equal(page2.totalPages, 3);
  const page2Desc = page2.embed.toJSON().description ?? "";
  assert.ok(page2Desc.includes("`11.`"));
  assert.ok(page2Desc.includes("`20.`"));
  assert.equal(page2Desc.includes("`21.`"), false);
  assert.ok(page2.embed.toJSON().footer?.text.includes("Page 2/3"));

  // Out-of-range page clamps cleanly to last page, and pagination row disables boundary buttons
  const clamped = buildQueuePage(
    {
      current: sampleTrack,
      upcoming: manyTracks,
      previous: [],
      playing: true,
      paused: false,
      loopMode: "off",
    },
    99,
  );
  assert.equal(clamped.page, 3);
  const row3 = buildQueuePaginationRow(3, 3)!.toJSON() as {
    components: Array<{ custom_id?: string; disabled?: boolean }>;
  };
  assert.equal(row3.components[0]?.custom_id, `${BUTTON_IDS.queuePagePrefix}2`);
  assert.equal(row3.components[0]?.disabled, false);
  assert.equal(row3.components[2]?.disabled, true);

  assert.equal(
    buildRemoveEmbed({ removedTrack: sampleTrack, position: 2, remainingCount: 4 }).toJSON().title,
    "Removed from Queue",
  );
  assert.equal(
    buildMoveEmbed({ track: sampleTrack, from: 4, to: 1 }).toJSON().title,
    "Moved Track",
  );
  assert.equal(
    buildJumpEmbed({ targetTrack: sampleTrack, skippedCount: 3, position: 3 }).toJSON().title,
    "Jumped in Queue",
  );
  assert.equal(
    buildAutoplayEmbed({ enabled: true, previousEnabled: false, currentTrack: sampleTrack }).toJSON().title,
    "Autoplay: On",
  );
  assert.equal(
    buildAutoplayEmbed({ enabled: false, previousEnabled: true, currentTrack: sampleTrack }).toJSON().title,
    "Autoplay: Off",
  );

  assert.equal(
    buildLoopEmbed({ mode: "single", previousMode: "off", currentTrack: sampleTrack }).toJSON().title,
    "Loop: Single",
  );
  assert.equal(
    buildLoopEmbed({ mode: "playlist", previousMode: "single", currentTrack: sampleTrack }).toJSON().title,
    "Loop: Playlist",
  );
  assert.equal(
    buildLoopEmbed({ mode: "off", previousMode: "playlist", currentTrack: sampleTrack }).toJSON().title,
    "Loop: Off",
  );

  const shuffleEmbed = buildShuffleEmbed({ shuffledCount: 4, nextTrack: sampleTrack }).toJSON();
  assert.equal(shuffleEmbed.title, "Queue Shuffled");
  assert.ok(shuffleEmbed.description?.includes("4"));

  const controlsJson = buildPlayerControlsRow(false, "single").toJSON();
  assert.equal(controlsJson.components.length, 5);

  assert.equal(
    buildClearEmbed({ stoppedTrack: sampleTrack, clearedCount: 3 }).toJSON().title,
    "Playback Stopped & Queue Cleared",
  );
  assert.equal(
    buildPauseEmbed({ track: sampleTrack, paused: true }).toJSON().title,
    "Paused",
  );
  assert.equal(
    buildPauseEmbed({ track: sampleTrack, paused: false }).toJSON().title,
    "Resumed",
  );
  assert.equal(
    buildRestartEmbed({ track: sampleTrack, resumed: false }).toJSON().title,
    "Restarted",
  );
  const seekEmbed = buildSeekEmbed({ track: sampleTrack, positionMs: 90_000 }).toJSON();
  assert.equal(seekEmbed.title, "Seeked");
  assert.ok(seekEmbed.description?.includes("1:30"));

  const entries = [{ id: 42, track: sampleTrack, playedAt: Date.now() }];
  assert.equal(buildHistoryEmbed(entries).toJSON().title, "Playback History");
  const selectJson = buildHistorySelectRow(entries).toJSON();
  assert.equal(selectJson.components.length, 1);

  const searchTracks = Array.from({ length: 5 }, (_, idx) => ({
    ...sampleTrack,
    identifier: `res-${idx + 1}`,
    title: `Result ${idx + 1}`,
  }));
  const searchResult = {
    searchId: "s1_test",
    query: "daft punk",
    tracks: searchTracks,
  };
  const searchEmbed = buildSearchResultsEmbed(searchResult).toJSON();
  assert.equal(searchEmbed.title, "Search Results");
  assert.ok(searchEmbed.description?.includes("daft punk"));
  assert.ok(searchEmbed.description?.includes("Result 5"));

  const searchRowJson = buildSearchSelectRow(searchResult).toJSON() as {
    components: Array<{
      custom_id?: string;
      options?: Array<{ label: string; value: string }>;
    }>;
  };
  assert.equal(searchRowJson.components.length, 1);
  assert.equal(searchRowJson.components[0]?.custom_id, "muzak:search_pick");
  assert.equal(searchRowJson.components[0]?.options?.length, 5);
  assert.equal(searchRowJson.components[0]?.options?.[0]?.label, "1. Result 1");
  assert.equal(searchRowJson.components[0]?.options?.[0]?.value, "s1_test:0");
  assert.equal(searchRowJson.components[0]?.options?.[4]?.value, "s1_test:4");

  // Lyrics embed builders: 1-page, multi-page pagination & clamping, instrumental
  const shortLyrics = buildLyricsPage({
    trackName: "Passenger",
    artistName: "Deftones",
    albumName: "White Pony",
    lyrics: "Here I lay still and breathless",
    instrumental: false,
    source: "lrclib",
    sourceTrack: sampleTrack,
  });
  assert.equal(shortLyrics.page, 1);
  assert.equal(shortLyrics.totalPages, 1);
  assert.equal(shortLyrics.embed.toJSON().title, "🎤 Passenger");
  assert.equal(buildLyricsPaginationRow("ly1", 1, 1), null);

  const longLyricsText = Array.from(
    { length: 25 },
    (_, i) => `[Verse ${i + 1}]\n${"La la la la la la la la la\n".repeat(4).trim()}`,
  ).join("\n\n");
  const multiLyrics = buildLyricsPage(
    {
      trackName: "Long Song",
      artistName: "Band",
      albumName: null,
      lyrics: longLyricsText,
      instrumental: false,
      source: "lrclib",
      sourceTrack: null,
    },
    99,
  );
  assert.ok(multiLyrics.totalPages >= 2);
  assert.equal(multiLyrics.page, multiLyrics.totalPages);
  assert.ok(multiLyrics.embed.toJSON().footer?.text.includes(`Page ${multiLyrics.page}/${multiLyrics.totalPages}`));

  const lyricsRow = buildLyricsPaginationRow("ly_abc", multiLyrics.page, multiLyrics.totalPages)!.toJSON() as {
    components: Array<{ custom_id?: string; disabled?: boolean }>;
  };
  assert.equal(
    lyricsRow.components[0]?.custom_id,
    `${BUTTON_IDS.lyricsPagePrefix}ly_abc:${multiLyrics.page - 1}`,
  );
  assert.equal(lyricsRow.components[0]?.disabled, false);
  assert.equal(lyricsRow.components[2]?.disabled, true);

  const instrumentalPage = buildLyricsPage({
    trackName: "Orion",
    artistName: "Metallica",
    albumName: "Master of Puppets",
    lyrics: "",
    instrumental: true,
    source: "lrclib",
    sourceTrack: null,
  });
  assert.equal(instrumentalPage.totalPages, 1);
  assert.ok(instrumentalPage.embed.toJSON().description?.includes("Instrumental track"));
});

test("loadConfig validates required env vars and parses defaults", () => {
  assert.throws(() => loadConfig({}), /DISCORD_TOKEN/);

  const cfg = loadConfig({
    DISCORD_TOKEN: "tok",
    DISCORD_CLIENT_ID: "cid",
    PREFIX_COMMANDS_ENABLED: "true",
    LAVALINK_PORT: "2444",
  });

  assert.equal(cfg.discordToken, "tok");
  assert.equal(cfg.discordClientId, "cid");
  assert.equal(cfg.lavalink.host, "localhost");
  assert.equal(cfg.lavalink.port, 2444);
  assert.equal(cfg.prefixCommandsEnabled, true);
  assert.equal(cfg.commandPrefix, "!");
  assert.equal(cfg.emptyChannelDisconnectMs, 60_000);
  assert.equal(cfg.idleDisconnectMs, 300_000);
  assert.equal(cfg.potProvider.url, null);
  assert.equal(cfg.potProvider.refreshIntervalMs, 1_800_000);

  const cfgWithPot = loadConfig({
    DISCORD_TOKEN: "tok",
    DISCORD_CLIENT_ID: "cid",
    EMPTY_CHANNEL_DISCONNECT_MS: "0",
    IDLE_DISCONNECT_MS: "0",
    POT_PROVIDER_URL: "http://pot-provider:4416/",
    POT_REFRESH_INTERVAL_MS: "900000",
  });
  assert.equal(cfgWithPot.emptyChannelDisconnectMs, 0);
  assert.equal(cfgWithPot.idleDisconnectMs, 0);
  assert.equal(cfgWithPot.potProvider.url, "http://pot-provider:4416");
  assert.equal(cfgWithPot.potProvider.refreshIntervalMs, 900_000);
});
