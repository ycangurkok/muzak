import type { Message, MessageReplyOptions } from "discord.js";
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
  buildSearchResultsEmbed,
  buildSearchSelectRow,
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

async function sendReply(message: Message, payload: MessageReplyOptions): Promise<void> {
  try {
    await message.reply(payload);
  } catch (replyErr) {
    if ("send" in message.channel && typeof message.channel.send === "function") {
      await message.channel.send({
        embeds: payload.embeds,
        components: payload.components,
      });
      return;
    }
    throw replyErr;
  }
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

  const startedAt = performance.now();
  const voiceChannelId = message.member?.voice?.channelId ?? null;

  logger.info("Received prefix command", {
    command: parsed.command,
    guildId: message.guildId,
    user: message.author.tag,
  });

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
        const queue = music.getQueue(message.guildId);
        await sendReply(message, {
          embeds: [buildPlayResultEmbed(result)],
          components: result.startedPlayback
            ? [buildPlayerControlsRow(false, queue.loopMode)]
            : [],
        });
        break;
      }

      case "search":
      case "find": {
        const result = await music.searchTracks({
          guildId: message.guildId,
          query: parsed.args,
          requester: {
            id: message.author.id,
            tag: message.author.tag,
          },
          limit: 5,
        });
        await sendReply(message, {
          embeds: [buildSearchResultsEmbed(result)],
          components: [buildSearchSelectRow(result)],
        });
        break;
      }

      case "pause": {
        const result = await music.pause({
          guildId: message.guildId,
          voiceChannelId,
        });
        const queue = music.getQueue(message.guildId);
        await sendReply(message, {
          embeds: [buildPauseEmbed(result)],
          components: [buildPlayerControlsRow(true, queue.loopMode)],
        });
        break;
      }

      case "resume":
      case "unpause": {
        const result = await music.resume({
          guildId: message.guildId,
          voiceChannelId,
        });
        const queue = music.getQueue(message.guildId);
        await sendReply(message, {
          embeds: [buildPauseEmbed(result)],
          components: [buildPlayerControlsRow(false, queue.loopMode)],
        });
        break;
      }

      case "skip":
      case "s":
      case "next": {
        const result = await music.skip({
          guildId: message.guildId,
          voiceChannelId,
        });
        const queue = music.getQueue(message.guildId);
        await sendReply(message, {
          embeds: [buildSkipEmbed(result)],
          components: result.nextTrack ? [buildPlayerControlsRow(false, queue.loopMode)] : [],
        });
        break;
      }

      case "prev":
      case "previous":
      case "back":
      case "b": {
        const result = await music.prev({
          guildId: message.guildId,
          voiceChannelId,
        });
        const queue = music.getQueue(message.guildId);
        await sendReply(message, {
          embeds: [buildPrevEmbed(result)],
          components: [buildPlayerControlsRow(false, queue.loopMode)],
        });
        break;
      }

      case "restart": {
        const result = await music.restart({
          guildId: message.guildId,
          voiceChannelId,
        });
        const queue = music.getQueue(message.guildId);
        await sendReply(message, {
          embeds: [buildRestartEmbed(result)],
          components: [buildPlayerControlsRow(false, queue.loopMode)],
        });
        break;
      }

      case "seek": {
        const result = await music.seek({
          guildId: message.guildId,
          voiceChannelId,
          timestamp: parsed.args,
        });
        const queue = music.getQueue(message.guildId);
        await sendReply(message, {
          embeds: [buildSeekEmbed(result)],
          components: [buildPlayerControlsRow(queue.paused, queue.loopMode)],
        });
        break;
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
        await sendReply(message, {
          embeds: [buildLoopEmbed(result)],
          components: [buildPlayerControlsRow(queue.paused, result.mode)],
        });
        break;
      }

      case "shuffle":
      case "sh": {
        const result = await music.shuffle({
          guildId: message.guildId,
          voiceChannelId,
        });
        const queue = music.getQueue(message.guildId);
        await sendReply(message, {
          embeds: [buildShuffleEmbed(result)],
          components: [buildPlayerControlsRow(queue.paused, queue.loopMode)],
        });
        break;
      }

      case "clear":
      case "stop": {
        const result = await music.clear({
          guildId: message.guildId,
          voiceChannelId,
        });
        await sendReply(message, {
          embeds: [buildClearEmbed(result)],
        });
        break;
      }

      case "history":
      case "h": {
        const entries = music.getHistory({ guildId: message.guildId, limit: 10 });
        await sendReply(message, {
          embeds: [buildHistoryEmbed(entries)],
          components: entries.length > 0 ? [buildHistorySelectRow(entries)] : [],
        });
        break;
      }

      case "queue":
      case "q": {
        const snapshot = music.getQueue(message.guildId);
        await sendReply(message, { embeds: [buildQueueEmbed(snapshot)] });
        break;
      }

      case "leave":
      case "disconnect":
      case "dc": {
        await music.leave({
          guildId: message.guildId,
          voiceChannelId,
        });
        await sendReply(message, {
          embeds: [buildInfoEmbed("Disconnected from the voice channel.")],
        });
        break;
      }

      default:
        return;
    }

    logger.info("Completed prefix command", {
      command: parsed.command,
      elapsedMs: Math.round(performance.now() - startedAt),
    });
  } catch (error) {
    const isKnown = error instanceof MusicError;
    const text = isKnown
      ? error.message
      : "An unexpected error occurred while processing your command.";

    if (isKnown) {
      logger.info("Handled prefix music error", {
        command: parsed.command,
        code: error.code,
        message: error.message,
        elapsedMs: Math.round(performance.now() - startedAt),
      });
    } else {
      logger.error("Unhandled prefix command error", {
        command: parsed.command,
        error: error instanceof Error ? error.stack ?? error.message : String(error),
        elapsedMs: Math.round(performance.now() - startedAt),
      });
    }

    await sendReply(message, { embeds: [buildErrorEmbed(text)] }).catch(() => undefined);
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
