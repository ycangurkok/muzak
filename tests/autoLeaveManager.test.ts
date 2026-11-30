import test from "node:test";
import assert from "node:assert/strict";
import {
  AutoLeaveManager,
  type AutoLeavePlayerSnapshot,
  type AutoLeaveReason,
} from "../src/discord/autoLeaveManager.js";
import type { Logger } from "../src/utils/logger.js";

const silentLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createHarness(opts?: { emptyMs?: number; idleMs?: number }) {
  const state = {
    connected: true,
    voiceChannelId: "vc-1" as string | null,
    playing: true,
    paused: false,
    hasCurrentTrack: true,
    upcomingCount: 0,
    humans: 2 as number | null,
  };

  const disconnects: Array<{ guildId: string; reason: AutoLeaveReason; at: number }> = [];

  const manager = new AutoLeaveManager({
    emptyChannelDisconnectMs: opts?.emptyMs ?? 35,
    idleDisconnectMs: opts?.idleMs ?? 60,
    getPlayerSnapshot: (guildId): AutoLeavePlayerSnapshot | null => ({
      guildId,
      connected: state.connected,
      voiceChannelId: state.voiceChannelId,
      playing: state.playing,
      paused: state.paused,
      hasCurrentTrack: state.hasCurrentTrack,
      upcomingCount: state.upcomingCount,
    }),
    getHumanListenerCount: () => state.humans,
    disconnectGuild: async (guildId, reason) => {
      disconnects.push({ guildId, reason, at: Date.now() });
      state.connected = false;
      state.playing = false;
      state.paused = false;
      state.hasCurrentTrack = false;
    },
    logger: silentLogger,
  });

  return { state, disconnects, manager };
}

test("AutoLeaveManager disconnects after timeout when everyone leaves voice, and cancels if someone rejoins", async () => {
  const { state, disconnects, manager } = createHarness({ emptyMs: 35, idleMs: 0 });
  try {
    // Everyone leaves while track is playing
    state.humans = 0;
    manager.evaluateGuild("g1");
    await sleep(15);

    // Human rejoins before 35ms -> timer must be cancelled
    state.humans = 1;
    manager.evaluateGuild("g1");
    await sleep(40);
    assert.equal(disconnects.length, 0);

    // Everyone leaves again -> repeated evaluations do not reset countdown
    state.humans = 0;
    manager.evaluateGuild("g1");
    await sleep(15);
    manager.evaluateGuild("g1");
    await sleep(35);

    assert.equal(disconnects.length, 1);
    assert.equal(disconnects[0]?.guildId, "g1");
    assert.equal(disconnects[0]?.reason, "empty_channel");
  } finally {
    manager.dispose();
  }
});

test("AutoLeaveManager disconnects after idle timeout when queue completes, never while paused, and cancels on new track", async () => {
  const { state, disconnects, manager } = createHarness({ emptyMs: 120, idleMs: 40 });
  try {
    // Paused track with humans in VC must NOT trigger idle disconnect
    state.playing = false;
    state.paused = true;
    state.hasCurrentTrack = true;
    manager.evaluateGuild("g1");
    await sleep(65);
    assert.equal(disconnects.length, 0);

    // Queue completed and nothing is playing or paused -> starts idle timer
    state.paused = false;
    state.hasCurrentTrack = false;
    state.upcomingCount = 0;
    manager.evaluateGuild("g1");
    await sleep(15);

    // New track starts before idle timeout -> cancels idle timer
    state.playing = true;
    state.hasCurrentTrack = true;
    manager.evaluateGuild("g1");
    await sleep(45);
    assert.equal(disconnects.length, 0);

    // Queue completes again -> disconnects after idle timeout
    state.playing = false;
    state.hasCurrentTrack = false;
    manager.evaluateGuild("g1");
    await sleep(60);

    assert.equal(disconnects.length, 1);
    assert.equal(disconnects[0]?.reason, "idle");
  } finally {
    manager.dispose();
  }
});

test("AutoLeaveManager still disconnects a paused player when everyone leaves the voice channel", async () => {
  const { state, disconnects, manager } = createHarness({ emptyMs: 30, idleMs: 200 });
  try {
    state.playing = false;
    state.paused = true;
    state.humans = 0;
    manager.evaluateGuild("g1");
    await sleep(50);

    assert.equal(disconnects.length, 1);
    assert.equal(disconnects[0]?.reason, "empty_channel");
  } finally {
    manager.dispose();
  }
});

test("AutoLeaveManager honors 0ms disabled timeouts and clearGuild / dispose cleanup", async () => {
  const disabled = createHarness({ emptyMs: 0, idleMs: 0 });
  try {
    disabled.state.humans = 0;
    disabled.state.playing = false;
    disabled.state.hasCurrentTrack = false;
    disabled.manager.evaluateGuild("g1");
    await sleep(30);
    assert.equal(disabled.disconnects.length, 0);
  } finally {
    disabled.manager.dispose();
  }

  const cleared = createHarness({ emptyMs: 30, idleMs: 30 });
  try {
    cleared.state.humans = 0;
    cleared.manager.evaluateGuild("g1");
    cleared.manager.clearGuild("g1");
    await sleep(50);
    assert.equal(cleared.disconnects.length, 0);
  } finally {
    cleared.manager.dispose();
  }
});
