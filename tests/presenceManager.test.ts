import test from "node:test";
import assert from "node:assert/strict";
import { ActivityType, type PresenceData } from "discord.js";
import {
  PresenceManager,
  buildPresencePayload,
  formatTrackDisplay,
  truncateText,
  type GuildPlaybackSummary,
} from "../src/discord/presenceManager.js";
import type { MusicTrack } from "../src/types/music.js";
import type { Logger } from "../src/utils/logger.js";

function createTestLogger(): {
  logger: Logger;
  warns: Array<{ message: string; meta?: Record<string, unknown> }>;
} {
  const warns: Array<{ message: string; meta?: Record<string, unknown> }> = [];
  return {
    warns,
    logger: {
      debug: () => {},
      info: () => {},
      warn: (message, meta) => warns.push({ message, meta }),
      error: () => {},
    },
  };
}

function makeTrack(overrides?: Partial<MusicTrack>): MusicTrack {
  return {
    encoded: "enc-1",
    identifier: "Tb0MC0jFv6M",
    title: "Teardrop",
    author: "Massive Attack",
    uri: "https://www.youtube.com/watch?v=Tb0MC0jFv6M",
    durationMs: 330_000,
    artworkUrl: null,
    isStream: false,
    isSeekable: true,
    sourceName: "youtube",
    requester: { id: "u1", tag: "redch" },
    ...overrides,
  };
}

function makePlayer(overrides?: Partial<GuildPlaybackSummary>): GuildPlaybackSummary {
  return {
    guildId: "g1",
    currentTrack: makeTrack(),
    playing: true,
    paused: false,
    upcomingCount: 0,
    loopMode: "off",
    ...overrides,
  };
}

test("truncateText enforces max length with ellipsis", () => {
  assert.equal(truncateText("hello", 0), "");
  assert.equal(truncateText("hello", 1), "…");
  assert.equal(truncateText("hello", 5), "hello");
  assert.equal(truncateText("hello world", 8), "hello w…");
  assert.equal(truncateText("hello world", 6), "hello…");
});

test("formatTrackDisplay formats normal tracks, strips Topic suffix, avoids duplicate artist, and omits Unknown Artist", () => {
  assert.equal(
    formatTrackDisplay({ title: "Teardrop", author: "Massive Attack" }),
    "Teardrop — Massive Attack",
  );
  assert.equal(
    formatTrackDisplay({ title: "Teardrop", author: "Massive Attack - Topic" }),
    "Teardrop — Massive Attack",
  );
  assert.equal(
    formatTrackDisplay({ title: "Massive Attack - Teardrop", author: "Massive Attack" }),
    "Massive Attack - Teardrop",
  );
  assert.equal(
    formatTrackDisplay({ title: "Mystery Song", author: "Unknown Artist" }),
    "Mystery Song",
  );
});

test("buildPresencePayload formats idle state with slash-only or prefix+slash hint", () => {
  const withPrefix = buildPresencePayload([], {
    prefixCommandsEnabled: true,
    commandPrefix: "!",
  });
  assert.equal(withPrefix.status, "online");
  assert.equal(withPrefix.activities?.[0]?.type, ActivityType.Listening);
  assert.equal(withPrefix.activities?.[0]?.name, "/play or !play");

  const customPrefix = buildPresencePayload([], {
    prefixCommandsEnabled: true,
    commandPrefix: "?",
  });
  assert.equal(customPrefix.activities?.[0]?.name, "/play or ?play");

  const slashOnly = buildPresencePayload([], {
    prefixCommandsEnabled: false,
    commandPrefix: "!",
  });
  assert.equal(slashOnly.activities?.[0]?.name, "/play");
});

test("buildPresencePayload formats single playing track with loop, queue count, requester, live stream, and length cap", () => {
  const simple = buildPresencePayload([makePlayer()], {
    prefixCommandsEnabled: true,
    commandPrefix: "!",
  });
  assert.equal(simple.status, "online");
  assert.equal(simple.activities?.[0]?.type, ActivityType.Listening);
  assert.equal(simple.activities?.[0]?.name, "Teardrop — Massive Attack");
  assert.equal(simple.activities?.[0]?.state, "5:30 • req: redch");

  const withBadges = buildPresencePayload(
    [makePlayer({ loopMode: "playlist", upcomingCount: 4 })],
    { prefixCommandsEnabled: true, commandPrefix: "!" },
  );
  assert.equal(withBadges.activities?.[0]?.name, "Teardrop — Massive Attack • 🔁 Loop • +4 queued");
  assert.equal(withBadges.activities?.[0]?.state, "5:30 • req: redch");

  const liveTrack = buildPresencePayload(
    [
      makePlayer({
        loopMode: "single",
        currentTrack: makeTrack({
          title: "Lofi Radio",
          author: "Lofi Girl",
          isStream: true,
          durationMs: 0,
        }),
      }),
    ],
    { prefixCommandsEnabled: true, commandPrefix: "!" },
  );
  assert.equal(liveTrack.activities?.[0]?.name, "Lofi Radio — Lofi Girl • 🔂 Loop");
  assert.equal(liveTrack.activities?.[0]?.state, "LIVE • req: redch");

  const longTitle = buildPresencePayload(
    [
      makePlayer({
        upcomingCount: 12,
        loopMode: "single",
        currentTrack: makeTrack({
          title: "A".repeat(160),
          author: "Some Very Long Artist Name",
        }),
      }),
    ],
    { prefixCommandsEnabled: true, commandPrefix: "!" },
  );
  const longName = longTitle.activities?.[0]?.name ?? "";
  assert.ok(longName.length <= 128, `Expected length <= 128, got ${longName.length}`);
  assert.ok(longName.endsWith("• 🔂 Loop • +12 queued"));
});

test("buildPresencePayload formats paused track as idle + Custom activity", () => {
  const paused = buildPresencePayload(
    [makePlayer({ playing: false, paused: true, upcomingCount: 2, loopMode: "single" })],
    { prefixCommandsEnabled: true, commandPrefix: "!" },
  );
  assert.equal(paused.status, "idle");
  assert.equal(paused.activities?.[0]?.type, ActivityType.Custom);
  assert.equal(paused.activities?.[0]?.name, "Paused");
  assert.equal(
    paused.activities?.[0]?.state,
    "⏸️ Paused: Teardrop — Massive Attack • 🔂 Loop • +2 queued",
  );
});

test("buildPresencePayload summarizes multiple active guilds and all-paused state", () => {
  const multiActive = buildPresencePayload(
    [
      makePlayer({ guildId: "g1", upcomingCount: 3 }),
      makePlayer({ guildId: "g2", upcomingCount: 5, paused: true, playing: false }),
    ],
    { prefixCommandsEnabled: true, commandPrefix: "!" },
  );
  assert.equal(multiActive.status, "online");
  assert.equal(multiActive.activities?.[0]?.type, ActivityType.Listening);
  assert.equal(multiActive.activities?.[0]?.name, "music in 2 servers • +8 queued");

  const multiAllPaused = buildPresencePayload(
    [
      makePlayer({ guildId: "g1", playing: false, paused: true, upcomingCount: 0 }),
      makePlayer({ guildId: "g2", playing: false, paused: true, upcomingCount: 0 }),
    ],
    { prefixCommandsEnabled: true, commandPrefix: "!" },
  );
  assert.equal(multiAllPaused.status, "idle");
  assert.equal(multiAllPaused.activities?.[0]?.name, "music in 2 servers");
});

test("PresenceManager deduplicates identical updates and tracks idle -> playing -> paused -> idle transitions", () => {
  const presenceCalls: PresenceData[] = [];
  let players: GuildPlaybackSummary[] = [];
  const { logger } = createTestLogger();

  const manager = new PresenceManager({
    setBotPresence: (data) => presenceCalls.push(data),
    getPlayers: () => players,
    formatOptions: { prefixCommandsEnabled: true, commandPrefix: "!" },
    logger,
    debounceMs: 0,
  });

  manager.syncNow();
  manager.syncNow();
  assert.equal(presenceCalls.length, 1);
  assert.equal(presenceCalls[0]?.activities?.[0]?.name, "/play or !play");

  players = [makePlayer()];
  manager.scheduleSync();
  manager.scheduleSync();
  assert.equal(presenceCalls.length, 2);
  assert.equal(presenceCalls[1]?.status, "online");
  assert.equal(presenceCalls[1]?.activities?.[0]?.name, "Teardrop — Massive Attack");

  players = [makePlayer({ playing: false, paused: true })];
  manager.syncNow();
  assert.equal(presenceCalls.length, 3);
  assert.equal(presenceCalls[2]?.status, "idle");
  assert.equal(presenceCalls[2]?.activities?.[0]?.state, "⏸️ Paused: Teardrop — Massive Attack");

  players = [];
  manager.syncNow();
  assert.equal(presenceCalls.length, 4);
  assert.equal(presenceCalls[3]?.status, "online");
  assert.equal(presenceCalls[3]?.activities?.[0]?.name, "/play or !play");

  manager.dispose();
});

test("PresenceManager debounces rapid scheduleSync bursts and cleans up timers on dispose", async () => {
  const presenceCalls: PresenceData[] = [];
  const players: GuildPlaybackSummary[] = [makePlayer()];
  const { logger } = createTestLogger();

  const manager = new PresenceManager({
    setBotPresence: (data) => presenceCalls.push(data),
    getPlayers: () => players,
    formatOptions: { prefixCommandsEnabled: true, commandPrefix: "!" },
    logger,
    debounceMs: 25,
  });

  manager.scheduleSync();
  manager.scheduleSync();
  manager.scheduleSync();
  assert.equal(presenceCalls.length, 0);

  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(presenceCalls.length, 1);

  manager.scheduleSync();
  manager.dispose();
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(presenceCalls.length, 1);
});

test("PresenceManager catches setBotPresence errors, logs warning, and retries on next sync", () => {
  const presenceCalls: PresenceData[] = [];
  const players: GuildPlaybackSummary[] = [makePlayer()];
  const { logger, warns } = createTestLogger();
  let shouldThrow = true;

  const manager = new PresenceManager({
    setBotPresence: (data) => {
      if (shouldThrow) {
        throw new Error("Shard unavailable");
      }
      presenceCalls.push(data);
    },
    getPlayers: () => players,
    formatOptions: { prefixCommandsEnabled: false, commandPrefix: "!" },
    logger,
    debounceMs: 0,
  });

  manager.syncNow();
  assert.equal(presenceCalls.length, 0);
  assert.equal(warns.length, 1);
  assert.ok(warns[0]?.message.includes("Failed to update Discord bot presence"));

  shouldThrow = false;
  manager.syncNow();
  assert.equal(presenceCalls.length, 1);
  assert.equal(presenceCalls[0]?.activities?.[0]?.name, "Teardrop — Massive Attack");

  manager.dispose();
});
