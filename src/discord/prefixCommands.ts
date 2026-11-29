import type { Message } from "discord.js";
import { MusicError, type LoopMode } from "../types/music.js";
import type { MusicService } from "../music/musicService.js";
import type { Logger } from "../utils/logger.js";
import {
  buildClearEmbed,
  buildErrorEmbed,
  buildHistoryEmbed,
  buildHistorySelectRow,
  buildInfoEmbed,
  buildLoopEmbed,
  buildPauseEmbed,
  buildPlayerControlsRow,
  buildPlayResultEmbed,
  buildPrevEmbed,
  buildQueueEmbed,
  buildRestartEmbed,
  buildSeekEmbed,
  buildShuffleEmbed,
  buildSkipEmbed,
} from "./embeds.js";

export interface ParsedPrefixCommand {
  command: string;
  args: string;
}

export function parsePrefixMessage(content: string, prefix: string): ParsedPrefixCommand | null {
  if (!content.startsWith(prefix)) return null;
  const withoutPrefix = content.slice(prefix.length).trim();
  if (!withoutPrefix) return null;

  const firstSpace = withoutPrefix.search(/\s/);
  if (firstSpace === -1) {
    return { command: withoutPrefix.toLowerCase(), args: "" };
  }

  return {
    command: withoutPrefix.slice(0, firstSpace).toLowerCase(),
    args: withoutPrefix.slice(firstSpace).trim(),
  };
}

export async function handlePrefixMessage(
  message: Message,
  prefix: string,
  music: MusicService,
  logger: Logger,
): Promise<void> {
  if (message.author.bot || !message.guildId) return;

  const parsed = parsePrefixMessage(message.content, prefix);
  if (!parsed) return;

  const voiceChannelId = message.member?.voice?.channelId ?? null;

  try {
    switch (parsed.command) {
      case "play":
      case "p": {
        const result = await music.play({
          guildId: message.guildId,
          voiceChannelId,
          textChannelId: message.channelId,
          query: parsed.args,
          requester: {
            id: message.author.id,
            tag: message.author.tag,
          },
        });
        await message.reply({
          embeds: [buildPlayResultEmbed(result)],
          components: result.startedPlayback ? [buildPlayerControlsRow(false)] : [],
        });
        return;
      }

      case "pause": {
        const result = await music.pause({
          guildId: message.guildId,
          voiceChannelId,
        });
        await message.reply({
          embeds: [buildPauseEmbed(result)],
          components: [buildPlayerControlsRow(true)],
        });
        return;
      }

      case "resume":
      case "unpause": {
        const result = await music.resume({
          guildId: message.guildId,
          voiceChannelId,
        });
        await message.reply({
          embeds: [buildPauseEmbed(result)],
          components: [buildPlayerControlsRow(false)],
        });
        return;
      }

      case "skip":
      case "s":
      case "next": {
        const result = await music.skip({
          guildId: message.guildId,
          voiceChannelId,
        });
        await message.reply({
          embeds: [buildSkipEmbed(result)],
          components: result.nextTrack ? [buildPlayerControlsRow(false)] : [],
        });
        return;
      }

      case "prev":
      case "previous":
      case "back":
      case "b": {
        const result = await music.prev({
          guildId: message.guildId,
          voiceChannelId,
        });
        await message.reply({
          embeds: [buildPrevEmbed(result)],
          components: [buildPlayerControlsRow(false)],
        });
        return;
      }

      case "restart": {
        const result = await music.restart({
          guildId: message.guildId,
          voiceChannelId,
        });
        await message.reply({
          embeds: [buildRestartEmbed(result)],
          components: [buildPlayerControlsRow(false)],
        });
        return;
      }

      case "seek": {
        const result = await music.seek({
          guildId: message.guildId,
          voiceChannelId,
          timestamp: parsed.args,
        });
        const queue = music.getQueue(message.guildId);
        await message.reply({
          embeds: [buildSeekEmbed(result)],
          components: [buildPlayerControlsRow(queue.paused, queue.loopMode)],
        });
        return;
      }

      case "loop":
      case "repeat":
      case "l": {
        const mode = parsePrefixLoopArg(parsed.args);
        const result = await music.setLoop({
          guildId: message.guildId,
          voiceChannelId,
          mode,
        });
        const queue = music.getQueue(message.guildId);
        await message.reply({
          embeds: [buildLoopEmbed(result)],
          components: [buildPlayerControlsRow(queue.paused, result.mode)],
        });
        return;
      }

      case "shuffle":
      case "sh": {
        const result = await music.shuffle({
          guildId: message.guildId,
          voiceChannelId,
        });
        const queue = music.getQueue(message.guildId);
        await message.reply({
          embeds: [buildShuffleEmbed(result)],
          components: [buildPlayerControlsRow(queue.paused, queue.loopMode)],
        });
        return;
      }

      case "clear":
      case "stop": {
        const result = await music.clear({
          guildId: message.guildId,
          voiceChannelId,
        });
        await message.reply({
          embeds: [buildClearEmbed(result)],
        });
        return;
      }

      case "history":
      case "h": {
        const entries = music.getHistory({ guildId: message.guildId, limit: 10 });
        await message.reply({
          embeds: [buildHistoryEmbed(entries)],
          components: entries.length > 0 ? [buildHistorySelectRow(entries)] : [],
        });
        return;
      }

      case "queue":
      case "q": {
        const snapshot = music.getQueue(message.guildId);
        await message.reply({ embeds: [buildQueueEmbed(snapshot)] });
        return;
      }

      case "leave":
      case "disconnect":
      case "dc": {
        await music.leave({
          guildId: message.guildId,
          voiceChannelId,
        });
        await message.reply({
          embeds: [buildInfoEmbed("Disconnected from the voice channel.")],
        });
        return;
      }

      default:
        return;
    }
  } catch (error) {
    const isKnown = error instanceof MusicError;
    const text = isKnown
      ? error.message
      : "An unexpected error occurred while processing your command.";

    if (!isKnown) {
      logger.error("Unhandled prefix command error", {
        command: parsed.command,
        error: error instanceof Error ? error.stack ?? error.message : String(error),
      });
    }

    await message.reply({ embeds: [buildErrorEmbed(text)] }).catch(() => undefined);
  }
}

function parsePrefixLoopArg(raw: string): LoopMode | undefined {
  const arg = raw.trim().toLowerCase();
  if (!arg) return undefined;
  if (arg === "single" || arg === "track" || arg === "song" || arg === "1") return "single";
  if (arg === "playlist" || arg === "queue" || arg === "all") return "playlist";
  if (arg === "off" || arg === "none" || arg === "disable") return "off";
  throw new MusicError(
    "INVALID_QUERY",
    `Unknown loop mode "${raw.trim()}". Use \`single\`, \`playlist\`, or \`off\`.`,
  );
}
