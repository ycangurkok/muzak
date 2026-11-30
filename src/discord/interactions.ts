import type {
  ButtonInteraction,
  GuildMember,
  Interaction,
  StringSelectMenuInteraction,
} from "discord.js";
import { MusicError } from "../types/music.js";
import type { MusicService } from "../music/musicService.js";
import type { Logger } from "../utils/logger.js";
import { COMMAND_MAP } from "./commands/index.js";
import {
  BUTTON_IDS,
  SELECT_IDS,
  buildErrorEmbed,
  buildFinishedEmbed,
  buildLoopEmbed,
  buildLyricsPage,
  buildLyricsPaginationRow,
  buildNowPlayingEmbed,
  buildPlayerControlsRow,
  buildPlayResultEmbed,
  buildQueuePage,
  buildQueuePaginationRow,
} from "./embeds.js";
import {
  buildPlayerCardRenderKey,
  toCardMessageHandle,
  type PlayerCardCommandScope,
  type PlayerCardManager,
} from "./playerCardManager.js";

async function runWithCardScope<T>(
  cards: PlayerCardManager | undefined,
  guildId: string,
  fn: (scope: PlayerCardCommandScope | null) => Promise<T>,
): Promise<T> {
  if (!cards) {
    return fn(null);
  }
  return cards.runCommand(guildId, (scope) => fn(scope));
}

async function respondWithError(
  interaction: { deferred: boolean; replied: boolean; reply: Function; editReply: Function; followUp: Function },
  message: string,
  preferFollowUp = false,
): Promise<void> {
  const payload = { embeds: [buildErrorEmbed(message)], components: [] };
  if (interaction.deferred && !preferFollowUp) {
    await interaction.editReply(payload);
  } else if (interaction.deferred || interaction.replied) {
    await interaction.followUp({ ...payload, ephemeral: true });
  } else {
    await interaction.reply({ ...payload, ephemeral: true });
  }
}

async function handleButtonInteraction(
  interaction: ButtonInteraction,
  music: MusicService,
  cards: PlayerCardManager | undefined,
  onDeferredUpdate: () => void,
): Promise<void> {
  if (!interaction.guildId) return;
  const guildId = interaction.guildId;

  if (interaction.customId.startsWith(BUTTON_IDS.queuePagePrefix)) {
    const rawPage = interaction.customId.slice(BUTTON_IDS.queuePagePrefix.length);
    const targetPage = Number.parseInt(rawPage, 10) || 1;
    await interaction.deferUpdate();
    onDeferredUpdate();
    const snapshot = music.getQueue(guildId);
    const { embed, page, totalPages } = buildQueuePage(snapshot, targetPage);
    const row = buildQueuePaginationRow(page, totalPages);
    await interaction.editReply({
      embeds: [embed],
      components: row ? [row] : [],
    });
    return;
  }

  if (interaction.customId.startsWith(BUTTON_IDS.lyricsPagePrefix)) {
    const suffix = interaction.customId.slice(BUTTON_IDS.lyricsPagePrefix.length);
    const colonIdx = suffix.lastIndexOf(":");
    const lyricsId = colonIdx > 0 ? suffix.slice(0, colonIdx) : "";
    const pageStr = colonIdx > 0 ? suffix.slice(colonIdx + 1) : "";
    const targetPage = Number.parseInt(pageStr, 10) || 1;

    await interaction.deferUpdate();
    onDeferredUpdate();

    if (!lyricsId) {
      throw new MusicError("LYRICS_EXPIRED", "These lyrics have expired. Run `/lyrics` again.");
    }

    const result = music.getLyricsSession(guildId, lyricsId);
    const { embed, page, totalPages } = buildLyricsPage(result, targetPage);
    const row = buildLyricsPaginationRow(lyricsId, page, totalPages);
    await interaction.editReply({
      embeds: [embed],
      components: row ? [row] : [],
    });
    return;
  }

  const member = interaction.member as GuildMember | null;
  const voiceChannelId = member?.voice?.channelId ?? null;

  await runWithCardScope(cards, guildId, async (scope) => {
    if (interaction.customId === BUTTON_IDS.skip) {
      await interaction.deferUpdate();
      onDeferredUpdate();
      const result = await music.skip({
        guildId,
        voiceChannelId,
      });
      const queue = music.getQueue(guildId);
      const autoplay = Boolean(queue.autoplay);
      if (result.nextTrack) {
        const actionNote = `Skipped by ${interaction.user.tag}`;
        const positionMs = 0;
        const renderKey = buildPlayerCardRenderKey(
          result.nextTrack,
          false,
          queue.loopMode,
          queue.upcoming.length,
          actionNote,
          positionMs,
          autoplay,
        );
        const msg = await interaction.editReply({
          embeds: [
            buildNowPlayingEmbed(result.nextTrack, {
              paused: false,
              loopMode: queue.loopMode,
              autoplay,
              upcomingCount: queue.upcoming.length,
              positionMs,
              actionNote,
            }),
          ],
          components: [buildPlayerControlsRow(false, queue.loopMode)],
        });
        await scope?.markUpdated(toCardMessageHandle(msg), result.nextTrack, renderKey);
      } else {
        await interaction.editReply({
          embeds: [
            buildFinishedEmbed(
              "Playback Finished",
              "Queue is now empty.",
              result.skippedTrack,
            ),
          ],
          components: [],
        });
        scope?.clearTracked();
      }
      return;
    }

    if (interaction.customId === BUTTON_IDS.prev) {
      await interaction.deferUpdate();
      onDeferredUpdate();
      const result = await music.prev({
        guildId,
        voiceChannelId,
      });
      const queue = music.getQueue(guildId);
      const autoplay = Boolean(queue.autoplay);
      const actionNote = result.fromDatabaseHistory
        ? `Previous (history) by ${interaction.user.tag}`
        : `Previous by ${interaction.user.tag}`;
      const positionMs = 0;
      const renderKey = buildPlayerCardRenderKey(
        result.track,
        false,
        queue.loopMode,
        queue.upcoming.length,
        actionNote,
        positionMs,
        autoplay,
      );
      const msg = await interaction.editReply({
        embeds: [
          buildNowPlayingEmbed(result.track, {
            paused: false,
            loopMode: queue.loopMode,
            autoplay,
            upcomingCount: queue.upcoming.length,
            positionMs,
            actionNote,
          }),
        ],
        components: [buildPlayerControlsRow(false, queue.loopMode)],
      });
      await scope?.markUpdated(toCardMessageHandle(msg), result.track, renderKey);
      return;
    }

    if (interaction.customId === BUTTON_IDS.togglePause) {
      await interaction.deferUpdate();
      onDeferredUpdate();
      const result = await music.togglePause({
        guildId,
        voiceChannelId,
      });
      const queue = music.getQueue(guildId);
      const autoplay = Boolean(queue.autoplay);
      const actionNote = `${result.paused ? "Paused" : "Resumed"} by ${interaction.user.tag}`;
      const positionMs = queue.positionMs ?? 0;
      const renderKey = buildPlayerCardRenderKey(
        result.track,
        result.paused,
        queue.loopMode,
        queue.upcoming.length,
        actionNote,
        positionMs,
        autoplay,
      );
      const msg = await interaction.editReply({
        embeds: [
          buildNowPlayingEmbed(result.track, {
            paused: result.paused,
            loopMode: queue.loopMode,
            autoplay,
            upcomingCount: queue.upcoming.length,
            positionMs,
            actionNote,
          }),
        ],
        components: [buildPlayerControlsRow(result.paused, queue.loopMode)],
      });
      await scope?.markUpdated(toCardMessageHandle(msg), result.track, renderKey);
      return;
    }

    if (interaction.customId === BUTTON_IDS.restart) {
      await interaction.deferUpdate();
      onDeferredUpdate();
      const result = await music.restart({
        guildId,
        voiceChannelId,
      });
      const queue = music.getQueue(guildId);
      const autoplay = Boolean(queue.autoplay);
      const actionNote = result.resumed
        ? `Restarted & resumed by ${interaction.user.tag}`
        : `Restarted from 0:00 by ${interaction.user.tag}`;
      const positionMs = 0;
      const renderKey = buildPlayerCardRenderKey(
        result.track,
        false,
        queue.loopMode,
        queue.upcoming.length,
        actionNote,
        positionMs,
        autoplay,
      );
      const msg = await interaction.editReply({
        embeds: [
          buildNowPlayingEmbed(result.track, {
            paused: false,
            loopMode: queue.loopMode,
            autoplay,
            upcomingCount: queue.upcoming.length,
            positionMs,
            actionNote,
          }),
        ],
        components: [buildPlayerControlsRow(false, queue.loopMode)],
      });
      await scope?.markUpdated(toCardMessageHandle(msg), result.track, renderKey);
      return;
    }

    if (interaction.customId === BUTTON_IDS.cycleLoop) {
      await interaction.deferUpdate();
      onDeferredUpdate();
      const result = await music.setLoop({
        guildId,
        voiceChannelId,
      });
      const queue = music.getQueue(guildId);
      const autoplay = Boolean(queue.autoplay);
      const currentTrack = queue.current ?? result.currentTrack;
      const loopLabel =
        result.mode === "single" ? "Single" : result.mode === "playlist" ? "Playlist" : "Off";
      const actionNote = `Loop: ${loopLabel} (by ${interaction.user.tag})`;
      const positionMs = queue.positionMs ?? 0;
      const embed = currentTrack
        ? buildNowPlayingEmbed(currentTrack, {
            paused: queue.paused,
            loopMode: result.mode,
            autoplay,
            upcomingCount: queue.upcoming.length,
            positionMs,
            actionNote,
          })
        : buildLoopEmbed(result);
      const renderKey = currentTrack
        ? buildPlayerCardRenderKey(
            currentTrack,
            queue.paused,
            result.mode,
            queue.upcoming.length,
            actionNote,
            positionMs,
            autoplay,
          )
        : `nolive|${result.mode}`;
      const msg = await interaction.editReply({
        embeds: [embed],
        components: [buildPlayerControlsRow(queue.paused, result.mode)],
      });
      await scope?.markUpdated(toCardMessageHandle(msg), currentTrack ?? null, renderKey);
    }
  });
}

async function handleSelectMenuInteraction(
  interaction: StringSelectMenuInteraction,
  music: MusicService,
  cards: PlayerCardManager | undefined,
): Promise<void> {
  if (!interaction.guildId) return;
  const guildId = interaction.guildId;

  const member = interaction.member as GuildMember | null;
  const voiceChannelId = member?.voice?.channelId ?? null;
  const requester = {
    id: interaction.user.id,
    tag: interaction.user.tag,
  };

  if (interaction.customId === SELECT_IDS.historyPlay) {
    const selected = interaction.values[0];
    const historyId = selected ? Number.parseInt(selected, 10) : Number.NaN;
    if (!Number.isFinite(historyId)) {
      throw new MusicError("HISTORY_NOT_FOUND", "Invalid history selection.");
    }

    await interaction.deferReply();

    await runWithCardScope(cards, guildId, async (scope) => {
      const result = await music.playFromHistory({
        guildId,
        voiceChannelId,
        textChannelId: interaction.channelId,
        historyId,
        requester,
      });

      const queue = music.getQueue(guildId);
      const showControls = result.startedPlayback || !scope?.hasActiveCard();
      const msg = await interaction.editReply({
        embeds: [buildPlayResultEmbed(result)],
        components: showControls && result.startedPlayback
          ? [buildPlayerControlsRow(false, queue.loopMode)]
          : [],
      });
      if (result.startedPlayback) {
        await scope?.register(toCardMessageHandle(msg), result.track);
      } else {
        await scope?.sync({
          floatIfBuried: true,
          forceFloat: true,
          channelId: interaction.channelId,
        });
      }
    });
    return;
  }

  if (interaction.customId === SELECT_IDS.searchPick) {
    const selected = interaction.values[0] ?? "";
    const colonIdx = selected.lastIndexOf(":");
    const searchId = colonIdx > 0 ? selected.slice(0, colonIdx) : "";
    const indexStr = colonIdx > 0 ? selected.slice(colonIdx + 1) : "";
    const index = /^\d+$/.test(indexStr) ? Number.parseInt(indexStr, 10) : Number.NaN;

    if (!searchId || !Number.isInteger(index) || index < 0) {
      throw new MusicError("SEARCH_EXPIRED", "Invalid search selection. Run `/search` again.");
    }

    await interaction.deferReply();

    await runWithCardScope(cards, guildId, async (scope) => {
      const result = await music.playFromSearch({
        guildId,
        voiceChannelId,
        textChannelId: interaction.channelId,
        searchId,
        index,
        requester,
      });

      const queue = music.getQueue(guildId);
      const showControls = result.startedPlayback || !scope?.hasActiveCard();
      const msg = await interaction.editReply({
        embeds: [buildPlayResultEmbed(result)],
        components: showControls && result.startedPlayback
          ? [buildPlayerControlsRow(false, queue.loopMode)]
          : [],
      });
      if (result.startedPlayback) {
        await scope?.register(toCardMessageHandle(msg), result.track);
      } else {
        await scope?.sync({
          floatIfBuried: true,
          forceFloat: true,
          channelId: interaction.channelId,
        });
      }
    });
  }
}

export async function handleInteraction(
  interaction: Interaction,
  music: MusicService,
  logger: Logger,
  cards?: PlayerCardManager,
): Promise<void> {
  const startedAt = performance.now();
  let deferredUpdate = false;
  try {
    if (typeof interaction.isAutocomplete === "function" && interaction.isAutocomplete()) {
      const command = COMMAND_MAP.get(interaction.commandName);
      if (!command?.autocomplete) {
        await interaction.respond([]).catch(() => {});
        return;
      }
      try {
        await command.autocomplete(interaction, music);
        logger.debug("Completed autocomplete interaction", {
          command: interaction.commandName,
          guildId: interaction.guildId,
          elapsedMs: Math.round(performance.now() - startedAt),
        });
      } catch (error) {
        const code =
          typeof (error as { code?: unknown })?.code === "number"
            ? (error as { code: number }).code
            : null;
        if (code === 10062 || code === 40060) {
          logger.debug("Autocomplete interaction expired before response", {
            command: interaction.commandName,
            code,
            elapsedMs: Math.round(performance.now() - startedAt),
          });
          return;
        }
        logger.warn("Autocomplete handler failed", {
          command: interaction.commandName,
          error: error instanceof Error ? error.message : String(error),
          elapsedMs: Math.round(performance.now() - startedAt),
        });
        if (!interaction.responded) {
          await interaction.respond([]).catch(() => {});
        }
      }
      return;
    }

    if (interaction.isChatInputCommand()) {
      logger.info("Received slash command", {
        command: interaction.commandName,
        guildId: interaction.guildId,
        user: interaction.user.tag,
      });
      const command = COMMAND_MAP.get(interaction.commandName);
      if (!command) {
        logger.warn("Unknown slash command received", { command: interaction.commandName });
        return;
      }
      await command.execute(interaction, music, cards);
      logger.info("Completed slash command", {
        command: interaction.commandName,
        elapsedMs: Math.round(performance.now() - startedAt),
      });
      return;
    }

    if (interaction.isButton()) {
      logger.info("Received button interaction", {
        customId: interaction.customId,
        guildId: interaction.guildId,
        user: interaction.user.tag,
      });
      await handleButtonInteraction(interaction, music, cards, () => {
        deferredUpdate = true;
      });
      return;
    }

    if (interaction.isStringSelectMenu()) {
      logger.info("Received select menu interaction", {
        customId: interaction.customId,
        guildId: interaction.guildId,
        user: interaction.user.tag,
      });
      await handleSelectMenuInteraction(interaction, music, cards);
    }
  } catch (error) {
    const isKnown = error instanceof MusicError;
    const message = isKnown
      ? error.message
      : "An unexpected error occurred while processing your music command.";

    if (isKnown) {
      logger.info("Handled music error", {
        code: error.code,
        message: error.message,
        elapsedMs: Math.round(performance.now() - startedAt),
      });
    } else {
      logger.error("Unhandled interaction error", {
        error: error instanceof Error ? error.stack ?? error.message : String(error),
        elapsedMs: Math.round(performance.now() - startedAt),
      });
    }

    if (interaction.isRepliable()) {
      await respondWithError(interaction, message, deferredUpdate).catch((replyErr) => {
        logger.error("Failed to send error response to Discord interaction", {
          error: replyErr instanceof Error ? replyErr.message : String(replyErr),
        });
      });
    }
  }
}
