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
  buildLoopEmbed,
  buildNowPlayingEmbed,
  buildPlayerControlsRow,
  buildPlayResultEmbed,
  buildPrevEmbed,
  buildSkipEmbed,
} from "./embeds.js";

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
  onDeferredUpdate: () => void,
): Promise<void> {
  if (!interaction.guildId) return;

  const member = interaction.member as GuildMember | null;
  const voiceChannelId = member?.voice?.channelId ?? null;

  if (interaction.customId === BUTTON_IDS.skip) {
    await interaction.deferReply();
    const result = await music.skip({
      guildId: interaction.guildId,
      voiceChannelId,
    });
    const queue = music.getQueue(interaction.guildId);
    await interaction.editReply({
      embeds: [buildSkipEmbed(result)],
      components: result.nextTrack ? [buildPlayerControlsRow(false, queue.loopMode)] : [],
    });
    return;
  }

  if (interaction.customId === BUTTON_IDS.prev) {
    await interaction.deferReply();
    const result = await music.prev({
      guildId: interaction.guildId,
      voiceChannelId,
    });
    const queue = music.getQueue(interaction.guildId);
    await interaction.editReply({
      embeds: [buildPrevEmbed(result)],
      components: [buildPlayerControlsRow(false, queue.loopMode)],
    });
    return;
  }

  if (interaction.customId === BUTTON_IDS.togglePause) {
    await interaction.deferUpdate();
    onDeferredUpdate();
    const result = await music.togglePause({
      guildId: interaction.guildId,
      voiceChannelId,
    });
    const queue = music.getQueue(interaction.guildId);
    const actionNote = `${result.paused ? "Paused" : "Resumed"} by ${interaction.user.tag}`;
    await interaction.editReply({
      embeds: [
        buildNowPlayingEmbed(result.track, {
          paused: result.paused,
          loopMode: queue.loopMode,
          actionNote,
        }),
      ],
      components: [buildPlayerControlsRow(result.paused, queue.loopMode)],
    });
    return;
  }

  if (interaction.customId === BUTTON_IDS.restart) {
    await interaction.deferUpdate();
    onDeferredUpdate();
    const result = await music.restart({
      guildId: interaction.guildId,
      voiceChannelId,
    });
    const queue = music.getQueue(interaction.guildId);
    const actionNote = result.resumed
      ? `Restarted & resumed by ${interaction.user.tag}`
      : `Restarted from 0:00 by ${interaction.user.tag}`;
    await interaction.editReply({
      embeds: [
        buildNowPlayingEmbed(result.track, {
          paused: false,
          loopMode: queue.loopMode,
          actionNote,
        }),
      ],
      components: [buildPlayerControlsRow(false, queue.loopMode)],
    });
    return;
  }

  if (interaction.customId === BUTTON_IDS.cycleLoop) {
    await interaction.deferUpdate();
    onDeferredUpdate();
    const result = await music.setLoop({
      guildId: interaction.guildId,
      voiceChannelId,
    });
    const queue = music.getQueue(interaction.guildId);
    const currentTrack = queue.current ?? result.currentTrack;
    const loopLabel =
      result.mode === "single" ? "Single" : result.mode === "playlist" ? "Playlist" : "Off";
    const embed = currentTrack
      ? buildNowPlayingEmbed(currentTrack, {
          paused: queue.paused,
          loopMode: result.mode,
          actionNote: `Loop: ${loopLabel} (by ${interaction.user.tag})`,
        })
      : buildLoopEmbed(result);
    await interaction.editReply({
      embeds: [embed],
      components: [buildPlayerControlsRow(queue.paused, result.mode)],
    });
  }
}

async function handleSelectMenuInteraction(
  interaction: StringSelectMenuInteraction,
  music: MusicService,
): Promise<void> {
  if (!interaction.guildId) return;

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

    const result = await music.playFromHistory({
      guildId: interaction.guildId,
      voiceChannelId,
      textChannelId: interaction.channelId,
      historyId,
      requester,
    });

    const queue = music.getQueue(interaction.guildId);
    await interaction.editReply({
      embeds: [buildPlayResultEmbed(result)],
      components: result.startedPlayback ? [buildPlayerControlsRow(false, queue.loopMode)] : [],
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

    const result = await music.playFromSearch({
      guildId: interaction.guildId,
      voiceChannelId,
      textChannelId: interaction.channelId,
      searchId,
      index,
      requester,
    });

    const queue = music.getQueue(interaction.guildId);
    await interaction.editReply({
      embeds: [buildPlayResultEmbed(result)],
      components: result.startedPlayback ? [buildPlayerControlsRow(false, queue.loopMode)] : [],
    });
  }
}

export async function handleInteraction(
  interaction: Interaction,
  music: MusicService,
  logger: Logger,
): Promise<void> {
  const startedAt = performance.now();
  let deferredUpdate = false;
  try {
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
      await command.execute(interaction, music);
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
      await handleButtonInteraction(interaction, music, () => {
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
      await handleSelectMenuInteraction(interaction, music);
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
