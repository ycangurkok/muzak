import type { Logger } from "../utils/logger.js";

export type AutoLeaveReason = "empty_channel" | "idle";

export interface AutoLeavePlayerSnapshot {
  guildId: string;
  connected: boolean;
  voiceChannelId: string | null;
  playing: boolean;
  paused: boolean;
  hasCurrentTrack: boolean;
  upcomingCount: number;
}

export interface AutoLeaveManagerDeps {
  emptyChannelDisconnectMs: number;
  idleDisconnectMs: number;
  getPlayerSnapshot: (guildId: string) => AutoLeavePlayerSnapshot | null;
  getHumanListenerCount: (guildId: string, voiceChannelId: string) => number | null;
  disconnectGuild: (guildId: string, reason: AutoLeaveReason) => Promise<void>;
  logger: Logger;
}

interface GuildTimerState {
  emptyTimer: ReturnType<typeof setTimeout> | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

export class AutoLeaveManager {
  private readonly deps: AutoLeaveManagerDeps;
  private readonly emptyChannelDisconnectMs: number;
  private readonly idleDisconnectMs: number;
  private readonly timers = new Map<string, GuildTimerState>();
  private disposed = false;

  constructor(deps: AutoLeaveManagerDeps) {
    this.deps = deps;
    this.emptyChannelDisconnectMs = Math.max(0, deps.emptyChannelDisconnectMs);
    this.idleDisconnectMs = Math.max(0, deps.idleDisconnectMs);
  }

  evaluateGuild(guildId: string): void {
    if (this.disposed) return;

    const snapshot = this.deps.getPlayerSnapshot(guildId);
    if (!snapshot || !snapshot.connected || !snapshot.voiceChannelId) {
      this.clearGuild(guildId);
      return;
    }

    const state = this.getOrCreateState(guildId);

    // 1. Empty voice channel countdown (disconnects even if paused when no humans remain)
    const humans = this.deps.getHumanListenerCount(guildId, snapshot.voiceChannelId);
    if (this.emptyChannelDisconnectMs > 0 && humans === 0) {
      if (!state.emptyTimer) {
        state.emptyTimer = setTimeout(() => {
          void this.handleTimerFired(guildId, "empty_channel");
        }, this.emptyChannelDisconnectMs);
      }
    } else if (state.emptyTimer) {
      clearTimeout(state.emptyTimer);
      state.emptyTimer = null;
    }

    // 2. Idle queue countdown (only when nothing is playing AND not paused)
    const isIdle =
      !snapshot.playing &&
      !snapshot.paused &&
      !snapshot.hasCurrentTrack &&
      snapshot.upcomingCount === 0;
    if (this.idleDisconnectMs > 0 && isIdle) {
      if (!state.idleTimer) {
        state.idleTimer = setTimeout(() => {
          void this.handleTimerFired(guildId, "idle");
        }, this.idleDisconnectMs);
      }
    } else if (state.idleTimer) {
      clearTimeout(state.idleTimer);
      state.idleTimer = null;
    }

    if (!state.emptyTimer && !state.idleTimer) {
      this.timers.delete(guildId);
    }
  }

  clearGuild(guildId: string): void {
    const state = this.timers.get(guildId);
    if (!state) return;
    if (state.emptyTimer) clearTimeout(state.emptyTimer);
    if (state.idleTimer) clearTimeout(state.idleTimer);
    this.timers.delete(guildId);
  }

  dispose(): void {
    this.disposed = true;
    for (const guildId of Array.from(this.timers.keys())) {
      this.clearGuild(guildId);
    }
    this.timers.clear();
  }

  private getOrCreateState(guildId: string): GuildTimerState {
    let state = this.timers.get(guildId);
    if (!state) {
      state = { emptyTimer: null, idleTimer: null };
      this.timers.set(guildId, state);
    }
    return state;
  }

  private async handleTimerFired(guildId: string, reason: AutoLeaveReason): Promise<void> {
    const state = this.timers.get(guildId);
    if (state) {
      if (reason === "empty_channel") state.emptyTimer = null;
      if (reason === "idle") state.idleTimer = null;
      if (!state.emptyTimer && !state.idleTimer) {
        this.timers.delete(guildId);
      }
    }

    if (this.disposed) return;

    const snapshot = this.deps.getPlayerSnapshot(guildId);
    if (!snapshot || !snapshot.connected || !snapshot.voiceChannelId) {
      this.clearGuild(guildId);
      return;
    }

    if (reason === "empty_channel") {
      if (this.deps.getHumanListenerCount(guildId, snapshot.voiceChannelId) !== 0) {
        this.evaluateGuild(guildId);
        return;
      }
    } else {
      if (
        snapshot.playing ||
        snapshot.paused ||
        snapshot.hasCurrentTrack ||
        snapshot.upcomingCount > 0
      ) {
        return;
      }
    }

    this.clearGuild(guildId);
    this.deps.logger.info("Auto-disconnecting from voice channel", { guildId, reason });

    try {
      await this.deps.disconnectGuild(guildId, reason);
    } catch (error) {
      this.deps.logger.warn("Failed during auto-disconnect cleanup", {
        guildId,
        reason,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
