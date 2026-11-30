import type { ActionRowBuilder, ButtonBuilder, EmbedBuilder } from "discord.js";
import type { LoopMode, MusicTrack, QueueSnapshot } from "../types/music.js";
import type { Logger } from "../utils/logger.js";
import {
  buildFinishedEmbed,
  buildNowPlayingEmbed,
  buildPlayerControlsRow,
} from "./embeds.js";

export interface CardMessagePayload {
  embeds?: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
}

export interface CardMessageHandle {
  id: string;
  channelId: string;
  edit: (payload: CardMessagePayload) => Promise<unknown>;
  delete?: () => Promise<unknown>;
}

export interface PlayerCardChannel {
  lastMessageId?: string | null;
  send: (payload: CardMessagePayload) => Promise<CardMessageHandle>;
}

export interface PlayerCardManagerDeps {
  getChannel: (channelId: string) => Promise<PlayerCardChannel | null>;
  getQueue: (guildId: string) => QueueSnapshot;
  logger: Logger;
}

export interface SyncCardOptions {
  actionNote?: string | null;
  positionMsOverride?: number;
  channelId?: string | null;
  floatIfBuried?: boolean;
  forceFloat?: boolean;
  ensureIfMissing?: boolean;
}

export type SyncCardInput = string | null | SyncCardOptions;

export interface PlayerCardCommandScope {
  hasActiveCard(): boolean;
  register(
    handle: CardMessageHandle | null,
    track: MusicTrack | null,
    renderKey?: string | null,
  ): Promise<void>;
  markUpdated(
    handle: CardMessageHandle | null,
    track: MusicTrack | null,
    renderKey: string,
  ): Promise<void>;
  sync(options?: SyncCardInput): Promise<void>;
  finalize(title: string, description: string, lastTrack?: MusicTrack | null): Promise<void>;
  clearTracked(): void;
}

interface TrackedCard {
  handle: CardMessageHandle;
  trackKey: string | null;
  lastTrack: MusicTrack | null;
  lastRenderKey: string | null;
}

export function toCardMessageHandle(value: unknown): CardMessageHandle | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as {
    id?: unknown;
    channelId?: unknown;
    edit?: unknown;
    delete?: unknown;
  };
  if (
    typeof candidate.id !== "string" ||
    typeof candidate.channelId !== "string" ||
    typeof candidate.edit !== "function"
  ) {
    return null;
  }
  const editFn = candidate.edit as (payload: CardMessagePayload) => Promise<unknown>;
  const deleteFn =
    typeof candidate.delete === "function"
      ? (candidate.delete as () => Promise<unknown>)
      : null;

  return {
    id: candidate.id,
    channelId: candidate.channelId,
    edit: (payload) => editFn.call(value, payload),
    ...(deleteFn ? { delete: () => deleteFn.call(value) } : {}),
  };
}

export function makeTrackKey(track: MusicTrack | null): string | null {
  return track ? `${track.identifier}::${track.title}` : null;
}

export function buildPlayerCardRenderKey(
  track: MusicTrack,
  paused: boolean,
  loopMode: LoopMode,
  upcomingCount: number,
  actionNote?: string | null,
  positionMs?: number,
  autoplay = false,
): string {
  const sec = positionMs !== undefined ? Math.max(0, Math.floor(positionMs / 1000)) : "";
  return `${makeTrackKey(track) ?? ""}|${paused ? 1 : 0}|${loopMode}|${autoplay ? 1 : 0}|${upcomingCount}|${sec}|${actionNote ?? ""}`;
}

function normalizeSyncOptions(input?: SyncCardInput): SyncCardOptions {
  if (input === undefined || input === null) return {};
  if (typeof input === "string") return { actionNote: input };
  return input;
}

export async function replyWithPlayerCardSync(params: {
  cards?: PlayerCardManager;
  guildId: string;
  track: MusicTrack | null;
  paused: boolean;
  loopMode: LoopMode;
  actionNote?: string | null;
  positionMsOverride?: number;
  channelId?: string | null;
  floatIfBuried?: boolean;
  forceFloat?: boolean;
  sendReply: (components: ActionRowBuilder<ButtonBuilder>[]) => Promise<unknown>;
}): Promise<void> {
  const {
    cards,
    guildId,
    track,
    paused,
    loopMode,
    actionNote,
    positionMsOverride,
    channelId,
    floatIfBuried,
    forceFloat,
    sendReply,
  } = params;
  if (!cards) {
    await sendReply([buildPlayerControlsRow(paused, loopMode)]);
    return;
  }

  await cards.runCommand(guildId, async (scope) => {
    const hasCard = scope.hasActiveCard();
    const replyMsg = await sendReply(hasCard ? [] : [buildPlayerControlsRow(paused, loopMode)]);
    if (hasCard) {
      await scope.sync({
        actionNote,
        positionMsOverride,
        channelId,
        floatIfBuried,
        forceFloat,
      });
    } else if (track) {
      await scope.register(toCardMessageHandle(replyMsg), track);
    }
  });
}

export class PlayerCardManager {
  private readonly deps: PlayerCardManagerDeps;
  private readonly activeCards = new Map<string, TrackedCard>();
  private readonly guildLocks = new Map<string, Promise<void>>();

  constructor(deps: PlayerCardManagerDeps) {
    this.deps = deps;
  }

  hasActiveCard(guildId: string): boolean {
    return this.activeCards.has(guildId);
  }

  async runCommand<T>(
    guildId: string,
    fn: (scope: PlayerCardCommandScope) => Promise<T>,
  ): Promise<T> {
    return this.withGuildLock(guildId, () => {
      const scope: PlayerCardCommandScope = {
        hasActiveCard: () => this.activeCards.has(guildId),
        register: (handle, track, renderKey) =>
          this.registerUnlocked(guildId, handle, track, renderKey),
        markUpdated: (handle, track, renderKey) =>
          this.markUpdatedUnlocked(guildId, handle, track, renderKey),
        sync: (options) => this.syncUnlocked(guildId, options),
        finalize: (title, description, lastTrack) =>
          this.finalizeUnlocked(guildId, title, description, lastTrack),
        clearTracked: () => {
          this.activeCards.delete(guildId);
        },
      };
      return fn(scope);
    });
  }

  async onTrackStart(
    guildId: string,
    track: MusicTrack,
    textChannelId: string | null,
  ): Promise<void> {
    await this.withGuildLock(guildId, async () => {
      const nextKey = makeTrackKey(track);
      const existing = this.activeCards.get(guildId);

      if (existing && existing.trackKey === nextKey) {
        return;
      }

      const queue = this.deps.getQueue(guildId);
      const positionMs = 0;
      const autoplay = Boolean(queue.autoplay);
      const renderKey = buildPlayerCardRenderKey(
        track,
        queue.paused,
        queue.loopMode,
        queue.upcoming.length,
        undefined,
        positionMs,
        autoplay,
      );
      const payload: CardMessagePayload = {
        embeds: [
          buildNowPlayingEmbed(track, {
            paused: queue.paused,
            loopMode: queue.loopMode,
            autoplay,
            upcomingCount: queue.upcoming.length,
            positionMs,
          }),
        ],
        components: [buildPlayerControlsRow(queue.paused, queue.loopMode)],
      };

      const targetChannelId = textChannelId ?? existing?.handle.channelId ?? null;
      const targetChannel = targetChannelId ? await this.deps.getChannel(targetChannelId) : null;

      if (existing) {
        const channelChanged = targetChannelId !== null && targetChannelId !== existing.handle.channelId;
        const buried = Boolean(
          targetChannel?.lastMessageId && targetChannel.lastMessageId !== existing.handle.id,
        );

        if ((channelChanged || buried) && targetChannel) {
          await this.sendFreshCardUnlocked(guildId, targetChannel, payload, track, renderKey, existing);
          return;
        }

        try {
          await existing.handle.edit(payload);
          existing.trackKey = nextKey;
          existing.lastTrack = track;
          existing.lastRenderKey = renderKey;
          return;
        } catch (error) {
          this.deps.logger.warn("Failed to edit live player card on track start; sending a new card", {
            guildId,
            error: error instanceof Error ? error.message : String(error),
          });
          this.activeCards.delete(guildId);
        }
      }

      if (!targetChannel) return;
      await this.sendFreshCardUnlocked(guildId, targetChannel, payload, track, renderKey, null);
    });
  }

  async syncActiveCard(guildId: string, options?: SyncCardInput): Promise<void> {
    await this.withGuildLock(guildId, () => this.syncUnlocked(guildId, options));
  }

  async finalizeCard(
    guildId: string,
    title: string,
    description: string,
    lastTrack?: MusicTrack | null,
  ): Promise<void> {
    await this.withGuildLock(guildId, () =>
      this.finalizeUnlocked(guildId, title, description, lastTrack),
    );
  }

  async onQueueEnd(guildId: string): Promise<void> {
    await this.finalizeCard(guildId, "Playback Finished", "Queue is now empty.");
  }

  async onPlayerEnded(guildId: string, title: string, description: string): Promise<void> {
    await this.finalizeCard(guildId, title, description);
  }

  private async registerUnlocked(
    guildId: string,
    handle: CardMessageHandle | null,
    track: MusicTrack | null,
    renderKey?: string | null,
  ): Promise<void> {
    if (!handle) return;

    const existing = this.activeCards.get(guildId);
    if (existing && existing.handle.id !== handle.id) {
      await this.retireCard(guildId, existing);
    }

    this.activeCards.set(guildId, {
      handle,
      trackKey: makeTrackKey(track),
      lastTrack: track,
      lastRenderKey: renderKey ?? null,
    });
  }

  private async markUpdatedUnlocked(
    guildId: string,
    handle: CardMessageHandle | null,
    track: MusicTrack | null,
    renderKey: string,
  ): Promise<void> {
    const existing = this.activeCards.get(guildId);
    if (!handle && !existing) return;

    if (handle && existing && existing.handle.id !== handle.id) {
      await this.retireCard(guildId, existing);
    }

    const effectiveHandle = handle ?? existing!.handle;
    this.activeCards.set(guildId, {
      handle: effectiveHandle,
      trackKey: makeTrackKey(track),
      lastTrack: track ?? existing?.lastTrack ?? null,
      lastRenderKey: renderKey,
    });
  }

  private async syncUnlocked(guildId: string, optionsOrNote?: SyncCardInput): Promise<void> {
    const opts = normalizeSyncOptions(optionsOrNote);
    const existing = this.activeCards.get(guildId);
    const queue = this.deps.getQueue(guildId);

    if (!queue.current) {
      if (existing) {
        await this.finalizeUnlocked(guildId, "Playback Finished", "Queue is now empty.");
      }
      return;
    }

    const positionMs = opts.positionMsOverride ?? queue.positionMs ?? 0;
    const autoplay = Boolean(queue.autoplay);
    const renderKey = buildPlayerCardRenderKey(
      queue.current,
      queue.paused,
      queue.loopMode,
      queue.upcoming.length,
      opts.actionNote,
      positionMs,
      autoplay,
    );
    const payload: CardMessagePayload = {
      embeds: [
        buildNowPlayingEmbed(queue.current, {
          paused: queue.paused,
          loopMode: queue.loopMode,
          autoplay,
          upcomingCount: queue.upcoming.length,
          positionMs,
          actionNote: opts.actionNote,
        }),
      ],
      components: [buildPlayerControlsRow(queue.paused, queue.loopMode)],
    };

    if (!existing) {
      if (opts.ensureIfMissing && opts.channelId) {
        const channel = await this.deps.getChannel(opts.channelId);
        if (channel) {
          await this.sendFreshCardUnlocked(guildId, channel, payload, queue.current, renderKey, null);
        }
      }
      return;
    }

    const targetChannelId = opts.channelId ?? existing.handle.channelId;
    const channelChanged = targetChannelId !== existing.handle.channelId;
    let shouldFloat = Boolean(opts.forceFloat || channelChanged);
    let targetChannel: PlayerCardChannel | null = null;

    if (opts.floatIfBuried || opts.forceFloat || channelChanged) {
      targetChannel = await this.deps.getChannel(targetChannelId);
      if (!shouldFloat && opts.floatIfBuried && targetChannel?.lastMessageId) {
        shouldFloat = targetChannel.lastMessageId !== existing.handle.id;
      }
    }

    if (shouldFloat && targetChannel) {
      await this.sendFreshCardUnlocked(guildId, targetChannel, payload, queue.current, renderKey, existing);
      return;
    }

    if (existing.lastRenderKey === renderKey) {
      return;
    }

    try {
      await existing.handle.edit(payload);
      existing.trackKey = makeTrackKey(queue.current);
      existing.lastTrack = queue.current;
      existing.lastRenderKey = renderKey;
    } catch (error) {
      this.deps.logger.warn("Failed to sync active player card; clearing tracked reference", {
        guildId,
        error: error instanceof Error ? error.message : String(error),
      });
      this.activeCards.delete(guildId);
      if (opts.ensureIfMissing && targetChannelId) {
        const fallbackChannel = targetChannel ?? (await this.deps.getChannel(targetChannelId));
        if (fallbackChannel) {
          await this.sendFreshCardUnlocked(
            guildId,
            fallbackChannel,
            payload,
            queue.current,
            renderKey,
            null,
          );
        }
      }
    }
  }

  private async sendFreshCardUnlocked(
    guildId: string,
    channel: PlayerCardChannel,
    payload: CardMessagePayload,
    track: MusicTrack,
    renderKey: string,
    previousCard: TrackedCard | null,
  ): Promise<void> {
    try {
      const sent = await channel.send(payload);
      if (previousCard && previousCard.handle.id !== sent.id) {
        await this.retireCard(guildId, previousCard);
      }
      this.activeCards.set(guildId, {
        handle: sent,
        trackKey: makeTrackKey(track),
        lastTrack: track,
        lastRenderKey: renderKey,
      });
    } catch (error) {
      this.deps.logger.warn("Failed to send live player card", {
        guildId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async finalizeUnlocked(
    guildId: string,
    title: string,
    description: string,
    lastTrack?: MusicTrack | null,
  ): Promise<void> {
    const existing = this.activeCards.get(guildId);
    if (!existing) return;

    this.activeCards.delete(guildId);

    try {
      await existing.handle.edit({
        embeds: [buildFinishedEmbed(title, description, lastTrack ?? existing.lastTrack)],
        components: [],
      });
    } catch (error) {
      this.deps.logger.debug("Failed to finalize player card", {
        guildId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async retireCard(guildId: string, card: TrackedCard): Promise<void> {
    if (card.handle.delete) {
      try {
        await card.handle.delete();
        return;
      } catch (error) {
        this.deps.logger.debug("Failed to delete previous player card; stripping components instead", {
          guildId,
          messageId: card.handle.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    try {
      await card.handle.edit({ components: [] });
    } catch (error) {
      this.deps.logger.debug("Failed to strip components from previous player card", {
        guildId,
        messageId: card.handle.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async withGuildLock<T>(guildId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.guildLocks.get(guildId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => gate);
    this.guildLocks.set(guildId, chained);

    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.guildLocks.get(guildId) === chained) {
        this.guildLocks.delete(guildId);
      }
    }
  }
}
