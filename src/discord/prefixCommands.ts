import type { Message, MessageReplyOptions } from "discord.js";
import { MusicError, type LoopMode } from "../types/music.js";
import type { MusicService } from "../music/musicService.js";
import type { Logger } from "../utils/logger.js";
import {
  buildAutoplayEmbed,
  buildClearEmbed,
  buildErrorEmbed,
  buildHistoryEmbed,
  buildHistorySelectRow,
  buildInfoEmbed,
  buildJumpEmbed,
  buildLoopEmbed,
  buildLyricsPage,
  buildLyricsPaginationRow,
  buildMoveEmbed,
  buildNowPlayingEmbed,
  buildPauseEmbed,
  buildPlayerControlsRow,
  buildPlayResultEmbed,
  buildPrevEmbed,
  buildQueuePage,
  buildQueuePaginationRow,
  buildRemoveEmbed,
  buildRestartEmbed,
  buildSearchResultsEmbed,
  buildSearchSelectRow,
  buildSeekEmbed,
  buildShuffleEmbed,
  buildSkipEmbed,
  formatDuration,
} from "./embeds.js";
import {
  buildPlayerCardRenderKey,
  replyWithPlayerCardSync,
  toCardMessageHandle,
  type PlayerCardCommandScope,
  type PlayerCardManager,
} from "./playerCardManager.js";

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

async function sendReply(message: Message, payload: MessageReplyOptions): Promise<Message | null> {
  try {
    return await message.reply(payload);
  } catch (replyErr) {
    if ("send" in message.channel && typeof message.channel.send === "function") {
      return await message.channel.send({
        embeds: payload.embeds,
        components: payload.components,
      });
    }
    throw replyErr;
  }
}

export async function handlePrefixMessage(
  message: Message,
  prefix: string,
  music: MusicService,
  logger: Logger,
  cards?: PlayerCardManager,
): Promise<void> {
  if (message.author.bot || !message.guildId) return;
  const guildId = message.guildId;

  const parsed = parsePrefixMessage(message.content, prefix);
  if (!parsed) return;

  const startedAt = performance.now();
  const voiceChannelId = message.member?.voice?.channelId ?? null;

  logger.info("Received prefix command", {
    command: parsed.command,
    guildId,
    user: message.author.tag,
  });

  try {
    switch (parsed.command) {
      case "play":
      case "p": {
        const runPlay = async (scope?: PlayerCardCommandScope) => {
          const result = await music.play({
            guildId,
            voiceChannelId,
            textChannelId: message.channelId,
            query: parsed.args,
            requester: {
              id: message.author.id,
              tag: message.author.tag,
            },
          });
          const queue = music.getQueue(guildId);
          const replyMsg = await sendReply(message, {
            embeds: [buildPlayResultEmbed(result)],
            components: result.startedPlayback
              ? [buildPlayerControlsRow(false, queue.loopMode)]
              : [],
          });
          if (scope) {
            if (result.startedPlayback) {
              await scope.register(toCardMessageHandle(replyMsg), result.track);
            } else {
              await scope.sync({
                floatIfBuried: true,
                forceFloat: true,
                channelId: message.channelId,
              });
            }
          }
        };

        if (cards) {
          await cards.runCommand(guildId, (scope) => runPlay(scope));
        } else {
          await runPlay();
        }
        break;
      }

      case "playnext":
      case "pn": {
        const runPlayNext = async (scope?: PlayerCardCommandScope) => {
          const result = await music.playNext({
            guildId,
            voiceChannelId,
            textChannelId: message.channelId,
            query: parsed.args,
            requester: {
              id: message.author.id,
              tag: message.author.tag,
            },
          });
          const queue = music.getQueue(guildId);
          const replyMsg = await sendReply(message, {
            embeds: [buildPlayResultEmbed(result)],
            components: result.startedPlayback
              ? [buildPlayerControlsRow(false, queue.loopMode)]
              : [],
          });
          if (scope) {
            if (result.startedPlayback) {
              await scope.register(toCardMessageHandle(replyMsg), result.track);
            } else {
              await scope.sync({
                floatIfBuried: true,
                forceFloat: true,
                channelId: message.channelId,
              });
            }
          }
        };

        if (cards) {
          await cards.runCommand(guildId, (scope) => runPlayNext(scope));
        } else {
          await runPlayNext();
        }
        break;
      }

      case "nowplaying":
      case "np": {
        const queue = music.getQueue(guildId);
        if (!queue.current) {
          await sendReply(message, {
            embeds: [buildInfoEmbed("Nothing is currently playing. Use `!play` to start listening.")],
          });
          break;
        }

        const currentTrack = queue.current;
        const positionMs = queue.positionMs ?? 0;
        const autoplay = Boolean(queue.autoplay);
        const renderKey = buildPlayerCardRenderKey(
          currentTrack,
          queue.paused,
          queue.loopMode,
          queue.upcoming.length,
          undefined,
          positionMs,
          autoplay,
        );
        const runNowPlaying = async (scope?: PlayerCardCommandScope) => {
          const replyMsg = await sendReply(message, {
            embeds: [
              buildNowPlayingEmbed(currentTrack, {
                paused: queue.paused,
                loopMode: queue.loopMode,
                autoplay,
                upcomingCount: queue.upcoming.length,
                positionMs,
              }),
            ],
            components: [buildPlayerControlsRow(queue.paused, queue.loopMode)],
          });
          await scope?.register(toCardMessageHandle(replyMsg), currentTrack, renderKey);
        };

        if (cards) {
          await cards.runCommand(guildId, (scope) => runNowPlaying(scope));
        } else {
          await runNowPlaying();
        }
        break;
      }

      case "search":
      case "find": {
        const result = await music.searchTracks({
          guildId,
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
          guildId,
          voiceChannelId,
        });
        const queue = music.getQueue(guildId);
        await replyWithPlayerCardSync({
          cards,
          guildId,
          track: result.track,
          paused: true,
          loopMode: queue.loopMode,
          actionNote: `Paused by ${message.author.tag}`,
          channelId: message.channelId,
          floatIfBuried: true,
          forceFloat: true,
          sendReply: (components) =>
            sendReply(message, {
              embeds: [buildPauseEmbed(result)],
              components,
            }),
        });
        break;
      }

      case "resume":
      case "unpause": {
        const result = await music.resume({
          guildId,
          voiceChannelId,
        });
        const queue = music.getQueue(guildId);
        await replyWithPlayerCardSync({
          cards,
          guildId,
          track: result.track,
          paused: false,
          loopMode: queue.loopMode,
          actionNote: `Resumed by ${message.author.tag}`,
          channelId: message.channelId,
          floatIfBuried: true,
          forceFloat: true,
          sendReply: (components) =>
            sendReply(message, {
              embeds: [buildPauseEmbed(result)],
              components,
            }),
        });
        break;
      }

      case "skip":
      case "s":
      case "next": {
        const runSkip = async (scope?: PlayerCardCommandScope) => {
          const result = await music.skip({
            guildId,
            voiceChannelId,
          });
          const queue = music.getQueue(guildId);
          if (result.nextTrack) {
            const hasCard = scope?.hasActiveCard() ?? false;
            const replyMsg = await sendReply(message, {
              embeds: [buildSkipEmbed(result)],
              components: hasCard ? [] : [buildPlayerControlsRow(false, queue.loopMode)],
            });
            if (scope) {
              if (hasCard) {
                await scope.sync({
                  actionNote: `Skipped by ${message.author.tag}`,
                  positionMsOverride: 0,
                  floatIfBuried: true,
                  forceFloat: true,
                  channelId: message.channelId,
                });
              } else {
                await scope.register(toCardMessageHandle(replyMsg), result.nextTrack);
              }
            }
          } else {
            await sendReply(message, {
              embeds: [buildSkipEmbed(result)],
              components: [],
            });
            await scope?.finalize("Playback Finished", "Queue is now empty.", result.skippedTrack);
          }
        };

        if (cards) {
          await cards.runCommand(guildId, (scope) => runSkip(scope));
        } else {
          await runSkip();
        }
        break;
      }

      case "prev":
      case "previous":
      case "back":
      case "b": {
        const runPrev = async (scope?: PlayerCardCommandScope) => {
          const result = await music.prev({
            guildId,
            voiceChannelId,
          });
          const queue = music.getQueue(guildId);
          const hasCard = scope?.hasActiveCard() ?? false;
          const replyMsg = await sendReply(message, {
            embeds: [buildPrevEmbed(result)],
            components: hasCard ? [] : [buildPlayerControlsRow(false, queue.loopMode)],
          });
          if (scope) {
            if (hasCard) {
              await scope.sync({
                actionNote: `Previous by ${message.author.tag}`,
                positionMsOverride: 0,
                floatIfBuried: true,
                forceFloat: true,
                channelId: message.channelId,
              });
            } else {
              await scope.register(toCardMessageHandle(replyMsg), result.track);
            }
          }
        };

        if (cards) {
          await cards.runCommand(guildId, (scope) => runPrev(scope));
        } else {
          await runPrev();
        }
        break;
      }

      case "restart": {
        const result = await music.restart({
          guildId,
          voiceChannelId,
        });
        const queue = music.getQueue(guildId);
        const actionNote = result.resumed
          ? `Restarted & resumed by ${message.author.tag}`
          : `Restarted from 0:00 by ${message.author.tag}`;
        await replyWithPlayerCardSync({
          cards,
          guildId,
          track: result.track,
          paused: false,
          loopMode: queue.loopMode,
          actionNote,
          positionMsOverride: 0,
          channelId: message.channelId,
          floatIfBuried: true,
          forceFloat: true,
          sendReply: (components) =>
            sendReply(message, {
              embeds: [buildRestartEmbed(result)],
              components,
            }),
        });
        break;
      }

      case "seek": {
        const result = await music.seek({
          guildId,
          voiceChannelId,
          timestamp: parsed.args,
        });
        const queue = music.getQueue(guildId);
        await replyWithPlayerCardSync({
          cards,
          guildId,
          track: result.track,
          paused: queue.paused,
          loopMode: queue.loopMode,
          actionNote: `Seeked to ${formatDuration(result.positionMs)} by ${message.author.tag}`,
          positionMsOverride: result.positionMs,
          channelId: message.channelId,
          floatIfBuried: true,
          forceFloat: true,
          sendReply: (components) =>
            sendReply(message, {
              embeds: [buildSeekEmbed(result)],
              components,
            }),
        });
        break;
      }

      case "loop":
      case "repeat":
      case "l": {
        const mode = parsePrefixLoopArg(parsed.args);
        const result = await music.setLoop({
          guildId,
          voiceChannelId,
          mode,
        });
        const queue = music.getQueue(guildId);
        const loopLabel =
          result.mode === "single" ? "Single" : result.mode === "playlist" ? "Playlist" : "Off";
        await replyWithPlayerCardSync({
          cards,
          guildId,
          track: queue.current ?? result.currentTrack,
          paused: queue.paused,
          loopMode: result.mode,
          actionNote: `Loop: ${loopLabel} (by ${message.author.tag})`,
          channelId: message.channelId,
          floatIfBuried: true,
          forceFloat: true,
          sendReply: (components) =>
            sendReply(message, {
              embeds: [buildLoopEmbed(result)],
              components,
            }),
        });
        break;
      }

      case "autoplay":
      case "ap":
      case "radio": {
        const enabledArg = parsePrefixAutoplayArg(parsed.args);
        const result = await music.setAutoplay({
          guildId,
          voiceChannelId,
          enabled: enabledArg,
        });
        const queue = music.getQueue(guildId);
        await replyWithPlayerCardSync({
          cards,
          guildId,
          track: queue.current ?? result.currentTrack,
          paused: queue.paused,
          loopMode: queue.loopMode,
          actionNote: `Autoplay: ${result.enabled ? "On" : "Off"} (by ${message.author.tag})`,
          channelId: message.channelId,
          floatIfBuried: true,
          forceFloat: true,
          sendReply: (components) =>
            sendReply(message, {
              embeds: [buildAutoplayEmbed(result)],
              components,
            }),
        });
        break;
      }

      case "shuffle":
      case "sh": {
        const result = await music.shuffle({
          guildId,
          voiceChannelId,
        });
        const queue = music.getQueue(guildId);
        await replyWithPlayerCardSync({
          cards,
          guildId,
          track: queue.current,
          paused: queue.paused,
          loopMode: queue.loopMode,
          actionNote: `Shuffled by ${message.author.tag}`,
          channelId: message.channelId,
          floatIfBuried: true,
          forceFloat: true,
          sendReply: (components) =>
            sendReply(message, {
              embeds: [buildShuffleEmbed(result)],
              components,
            }),
        });
        break;
      }

      case "clear":
      case "stop": {
        const runClear = async (
          finalizeFn?: (title: string, description: string, lastTrack?: any) => Promise<void>,
        ) => {
          const result = await music.clear({
            guildId,
            voiceChannelId,
          });
          await sendReply(message, {
            embeds: [buildClearEmbed(result)],
          });
          if (finalizeFn) {
            await finalizeFn(
              "Queue Cleared",
              `Stopped & cleared by ${message.author.tag}.`,
              result.stoppedTrack,
            );
          }
        };

        if (cards) {
          await cards.runCommand(guildId, (scope) => runClear(scope.finalize));
        } else {
          await runClear();
        }
        break;
      }

      case "history":
      case "h": {
        const entries = music.getHistory({ guildId, limit: 10 });
        await sendReply(message, {
          embeds: [buildHistoryEmbed(entries)],
          components: entries.length > 0 ? [buildHistorySelectRow(entries)] : [],
        });
        break;
      }

      case "lyrics":
      case "ly": {
        const session = await music.getLyrics({
          guildId,
          query: parsed.args || undefined,
        });
        const { embed, page, totalPages } = buildLyricsPage(session.result, 1);
        const row = buildLyricsPaginationRow(session.lyricsId, page, totalPages);
        await sendReply(message, {
          embeds: [embed],
          components: row ? [row] : [],
        });
        break;
      }

      case "queue":
      case "q": {
        const requestedPage = parsed.args ? Number.parseInt(parsed.args, 10) || 1 : 1;
        const snapshot = music.getQueue(guildId);
        const { embed, page, totalPages } = buildQueuePage(snapshot, requestedPage);
        const row = buildQueuePaginationRow(page, totalPages);
        await sendReply(message, {
          embeds: [embed],
          components: row ? [row] : [],
        });
        break;
      }

      case "remove":
      case "rm": {
        const position = parsePositiveIntArg(parsed.args, "remove <position>");
        const result = await music.remove({
          guildId,
          voiceChannelId,
          position,
        });
        await sendReply(message, { embeds: [buildRemoveEmbed(result)] });
        await cards?.syncActiveCard(guildId, {
          actionNote: `Removed #${position} by ${message.author.tag}`,
          floatIfBuried: true,
          forceFloat: true,
          channelId: message.channelId,
        });
        break;
      }

      case "move":
      case "mv": {
        const parts = parsed.args.trim().split(/\s+/);
        if (parts.length !== 2) {
          throw new MusicError("INVALID_QUERY", "Usage: `move <from> <to>` (e.g. `!move 5 1`).");
        }
        const from = parsePositiveIntArg(parts[0]!, "move <from> <to>");
        const to = parsePositiveIntArg(parts[1]!, "move <from> <to>");
        const result = await music.move({
          guildId,
          voiceChannelId,
          from,
          to,
        });
        await sendReply(message, { embeds: [buildMoveEmbed(result)] });
        await cards?.syncActiveCard(guildId, {
          actionNote: `Moved #${from} -> #${to} by ${message.author.tag}`,
          floatIfBuried: true,
          forceFloat: true,
          channelId: message.channelId,
        });
        break;
      }

      case "jump":
      case "skipto": {
        const position = parsePositiveIntArg(parsed.args, "jump <position>");
        const runJump = async (scope?: PlayerCardCommandScope) => {
          const result = await music.jump({
            guildId,
            voiceChannelId,
            position,
          });
          const queue = music.getQueue(guildId);
          const hasCard = scope?.hasActiveCard() ?? false;
          const replyMsg = await sendReply(message, {
            embeds: [buildJumpEmbed(result)],
            components: hasCard ? [] : [buildPlayerControlsRow(false, queue.loopMode)],
          });
          if (scope) {
            if (hasCard) {
              await scope.sync({
                actionNote: `Jumped to #${result.position} by ${message.author.tag}`,
                positionMsOverride: 0,
                floatIfBuried: true,
                forceFloat: true,
                channelId: message.channelId,
              });
            } else {
              await scope.register(toCardMessageHandle(replyMsg), result.targetTrack);
            }
          }
        };

        if (cards) {
          await cards.runCommand(guildId, (scope) => runJump(scope));
        } else {
          await runJump();
        }
        break;
      }

      case "leave":
      case "disconnect":
      case "dc": {
        const runLeave = async (
          finalizeFn?: (title: string, description: string) => Promise<void>,
        ) => {
          await music.leave({
            guildId,
            voiceChannelId,
          });
          await sendReply(message, {
            embeds: [buildInfoEmbed("Disconnected from the voice channel.")],
          });
          if (finalizeFn) {
            await finalizeFn("Disconnected", `Disconnected by ${message.author.tag}.`);
          }
        };

        if (cards) {
          await cards.runCommand(guildId, (scope) => runLeave(scope.finalize));
        } else {
          await runLeave();
        }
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

function parsePositiveIntArg(raw: string, usage: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new MusicError("INVALID_POSITION", `Provide a valid queue position. Usage: \`${usage}\`.`);
  }
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(value) || value < 1) {
    throw new MusicError("INVALID_POSITION", `Position must be 1 or greater. Usage: \`${usage}\`.`);
  }
  return value;
}

function parsePrefixAutoplayArg(raw: string): boolean | undefined {
  const arg = raw.trim().toLowerCase();
  if (!arg) return undefined;
  if (arg === "on" || arg === "true" || arg === "enable" || arg === "enabled" || arg === "1") {
    return true;
  }
  if (arg === "off" || arg === "false" || arg === "disable" || arg === "disabled" || arg === "0") {
    return false;
  }
  throw new MusicError(
    "INVALID_QUERY",
    `Unknown autoplay option "${raw.trim()}". Use \`on\`, \`off\`, or omit to toggle.`,
  );
}
