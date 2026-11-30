import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from "discord.js";
import type {
  ClearResult,
  HistoryEntry,
  LoopMode,
  LoopResult,
  MusicTrack,
  PauseResult,
  PlayResult,
  PrevResult,
  QueueSnapshot,
  RestartResult,
  SearchTracksResult,
  SeekResult,
  ShuffleResult,
  SkipResult,
} from "../types/music.js";

export const COLORS = {
  primary: 0x5865f2,
  playing: 0x2ecc71,
  queued: 0x3498db,
  warning: 0xf39c12,
  error: 0xe74c3c,
  idle: 0x607d8b,
} as const;

export const BUTTON_IDS = {
  prev: "muzak:prev",
  togglePause: "muzak:toggle_pause",
  skip: "muzak:skip",
  restart: "muzak:restart",
  cycleLoop: "muzak:cycle_loop",
} as const;

export const SELECT_IDS = {
  historyPlay: "muzak:history_play",
  searchPick: "muzak:search_pick",
} as const;

export function formatDuration(ms: number, isStream = false): string {
  if (isStream) return "LIVE";
  if (!Number.isFinite(ms) || ms <= 0) return "0:00";

  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const pad = (n: number) => String(n).padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${minutes}:${pad(seconds)}`;
}

function truncate(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1)}…`;
}

function trackLink(track: MusicTrack): string {
  const safeTitle = track.title.replace(/[[\]]/g, "");
  return track.uri ? `[${safeTitle}](${track.uri})` : `**${safeTitle}**`;
}

export function buildPlayerControlsRow(
  paused = false,
  loopMode: LoopMode = "off",
): ActionRowBuilder<ButtonBuilder> {
  const loopLabel =
    loopMode === "single" ? "Loop: Single" : loopMode === "playlist" ? "Loop: Playlist" : "Loop";
  const loopEmoji = loopMode === "single" ? "🔂" : "🔁";
  const loopStyle = loopMode === "off" ? ButtonStyle.Secondary : ButtonStyle.Primary;

  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(BUTTON_IDS.prev)
      .setLabel("Prev")
      .setEmoji("⏮️")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(BUTTON_IDS.togglePause)
      .setLabel(paused ? "Resume" : "Pause")
      .setEmoji(paused ? "▶️" : "⏸️")
      .setStyle(paused ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(BUTTON_IDS.skip)
      .setLabel("Skip")
      .setEmoji("⏭️")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(BUTTON_IDS.restart)
      .setLabel("Restart")
      .setEmoji("🔄")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(BUTTON_IDS.cycleLoop)
      .setLabel(loopLabel)
      .setEmoji(loopEmoji)
      .setStyle(loopStyle),
  );
}

export function buildHistorySelectRow(
  entries: HistoryEntry[],
): ActionRowBuilder<StringSelectMenuBuilder> {
  const options = entries.slice(0, 25).map((entry, idx) => {
    const duration = formatDuration(entry.track.durationMs, entry.track.isStream);
    return new StringSelectMenuOptionBuilder()
      .setLabel(truncate(`${idx + 1}. ${entry.track.title}`, 100))
      .setDescription(truncate(`${duration} • by ${entry.track.requester.tag}`, 100))
      .setValue(String(entry.id));
  });

  const menu = new StringSelectMenuBuilder()
    .setCustomId(SELECT_IDS.historyPlay)
    .setPlaceholder("Pick a song from history to play or queue...")
    .addOptions(options);

  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
}

export function buildSearchSelectRow(
  result: SearchTracksResult,
): ActionRowBuilder<StringSelectMenuBuilder> {
  const options = result.tracks.slice(0, 5).map((track, idx) => {
    const duration = formatDuration(track.durationMs, track.isStream);
    return new StringSelectMenuOptionBuilder()
      .setLabel(truncate(`${idx + 1}. ${track.title}`, 100))
      .setDescription(truncate(`${duration} • ${track.author}`, 100))
      .setValue(`${result.searchId}:${idx}`);
  });

  const menu = new StringSelectMenuBuilder()
    .setCustomId(SELECT_IDS.searchPick)
    .setPlaceholder("Pick a song to play or queue...")
    .addOptions(options);

  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
}

export interface NowPlayingEmbedOptions {
  paused?: boolean;
  loopMode?: LoopMode;
  upcomingCount?: number;
  actionNote?: string | null;
}

export function buildNowPlayingEmbed(
  track: MusicTrack,
  options: NowPlayingEmbedOptions = {},
): EmbedBuilder {
  const paused = options.paused ?? false;
  const loopMode = options.loopMode ?? "off";
  const upcomingCount = Math.max(0, options.upcomingCount ?? 0);
  const duration = formatDuration(track.durationMs, track.isStream);

  const fields = [
    { name: "Channel", value: track.author, inline: true },
    { name: "Duration", value: duration, inline: true },
  ];

  if (upcomingCount > 0) {
    fields.push({
      name: "Up Next",
      value: upcomingCount === 1 ? "1 track" : `${upcomingCount} tracks`,
      inline: true,
    });
  }

  if (loopMode !== "off") {
    fields.push({
      name: "Loop",
      value: loopMode === "single" ? "🔂 Single" : "🔁 Playlist",
      inline: true,
    });
  }

  const footerParts = [`Requested by ${track.requester.tag}`];
  if (options.actionNote) {
    footerParts.push(options.actionNote);
  }

  const embed = new EmbedBuilder()
    .setColor(paused ? COLORS.warning : COLORS.playing)
    .setTitle(paused ? "Paused" : "Now Playing")
    .setDescription(trackLink(track))
    .addFields(fields)
    .setFooter({ text: footerParts.join(" • ") });

  if (track.artworkUrl) embed.setThumbnail(track.artworkUrl);
  return embed;
}

export function buildFinishedEmbed(
  title: string,
  description: string,
  lastTrack?: MusicTrack | null,
): EmbedBuilder {
  const lines: string[] = [];
  if (lastTrack) {
    lines.push(`Last played: ${trackLink(lastTrack)}`);
  }
  lines.push(description);

  const embed = new EmbedBuilder()
    .setColor(COLORS.idle)
    .setTitle(title)
    .setDescription(lines.join("\n"));

  if (lastTrack?.artworkUrl) {
    embed.setThumbnail(lastTrack.artworkUrl);
  }
  return embed;
}

export function buildPlayResultEmbed(result: PlayResult): EmbedBuilder {
  const { track } = result;
  const duration = formatDuration(track.durationMs, track.isStream);

  if (result.mode === "playlist") {
    const title = result.startedPlayback ? "Playing Playlist" : "Queued Playlist";
    const playlistLabel = result.playlistName ? `**${result.playlistName}**` : "Playlist";
    const embed = new EmbedBuilder()
      .setColor(result.startedPlayback ? COLORS.playing : COLORS.queued)
      .setTitle(title)
      .setDescription(
        `${playlistLabel} — added **${result.addedCount}** tracks.\n` +
          `${result.startedPlayback ? "Now playing" : "First up"}: ${trackLink(track)} \`[${duration}]\``,
      )
      .setFooter({ text: `Requested by ${track.requester.tag}` });

    if (track.artworkUrl) embed.setThumbnail(track.artworkUrl);
    return embed;
  }

  if (result.mode === "playing") {
    return buildNowPlayingEmbed(track);
  }

  const embed = new EmbedBuilder()
    .setColor(COLORS.queued)
    .setTitle("Added to Queue")
    .setDescription(`${trackLink(track)}`)
    .addFields(
      { name: "Channel", value: track.author, inline: true },
      { name: "Duration", value: duration, inline: true },
      { name: "Position", value: `#${result.queuePosition}`, inline: true },
    )
    .setFooter({ text: `Requested by ${track.requester.tag}` });

  if (track.artworkUrl) embed.setThumbnail(track.artworkUrl);
  return embed;
}

export function buildSkipEmbed(result: SkipResult): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(COLORS.primary)
    .setTitle("Skipped")
    .setDescription(
      result.nextTrack
        ? `Skipped ${trackLink(result.skippedTrack)}\nUp next: ${trackLink(result.nextTrack)} \`[${formatDuration(result.nextTrack.durationMs, result.nextTrack.isStream)}]\``
        : `Skipped ${trackLink(result.skippedTrack)}\nQueue is now empty.`,
    );

  if (result.nextTrack?.artworkUrl) {
    embed.setThumbnail(result.nextTrack.artworkUrl);
  }
  return embed;
}

export function buildPrevEmbed(result: PrevResult): EmbedBuilder {
  const duration = formatDuration(result.track.durationMs, result.track.isStream);
  const lines = [`Now playing previous track: ${trackLink(result.track)} \`[${duration}]\``];

  if (result.requeuedCurrent) {
    lines.push(`Moved ${trackLink(result.requeuedCurrent)} back to position #1 in queue.`);
  }

  const embed = new EmbedBuilder()
    .setColor(COLORS.playing)
    .setTitle("Previous Track")
    .setDescription(lines.join("\n"));

  if (result.track.artworkUrl) {
    embed.setThumbnail(result.track.artworkUrl);
  }
  if (result.fromDatabaseHistory) {
    embed.setFooter({ text: "Restored from saved playback history" });
  }
  return embed;
}

export function buildClearEmbed(result: ClearResult): EmbedBuilder {
  const parts: string[] = [];
  if (result.stoppedTrack) {
    parts.push(`Stopped ${trackLink(result.stoppedTrack)}.`);
  }
  if (result.clearedCount > 0) {
    parts.push(
      `Cleared **${result.clearedCount}** queued track${result.clearedCount === 1 ? "" : "s"}.`,
    );
  } else {
    parts.push("Queue cleared.");
  }

  return new EmbedBuilder()
    .setColor(COLORS.warning)
    .setTitle("Playback Stopped & Queue Cleared")
    .setDescription(parts.join("\n"));
}

export function buildPauseEmbed(result: PauseResult): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(result.paused ? COLORS.warning : COLORS.playing)
    .setTitle(result.paused ? "Paused" : "Resumed")
    .setDescription(
      `${result.paused ? "Paused" : "Resumed"} ${trackLink(result.track)} \`[${formatDuration(result.track.durationMs, result.track.isStream)}]\``,
    );

  if (result.track.artworkUrl) {
    embed.setThumbnail(result.track.artworkUrl);
  }
  return embed;
}

export function buildRestartEmbed(result: RestartResult): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(COLORS.playing)
    .setTitle("Restarted")
    .setDescription(
      `Restarted ${trackLink(result.track)} from \`0:00\`.` +
        (result.resumed ? " (Resumed playback)" : ""),
    );

  if (result.track.artworkUrl) {
    embed.setThumbnail(result.track.artworkUrl);
  }
  return embed;
}

export function buildSeekEmbed(result: SeekResult): EmbedBuilder {
  const target = formatDuration(result.positionMs);
  const total = formatDuration(result.track.durationMs, result.track.isStream);
  const embed = new EmbedBuilder()
    .setColor(COLORS.primary)
    .setTitle("Seeked")
    .setDescription(`Seeked ${trackLink(result.track)} to \`${target}\` / \`${total}\`.`);

  if (result.track.artworkUrl) {
    embed.setThumbnail(result.track.artworkUrl);
  }
  return embed;
}

export function buildLoopEmbed(result: LoopResult): EmbedBuilder {
  if (result.mode === "single") {
    const desc = result.currentTrack
      ? `Looping single song: ${trackLink(result.currentTrack)}`
      : "Loop mode set to **Single** (will repeat the current song).";
    const embed = new EmbedBuilder()
      .setColor(COLORS.playing)
      .setTitle("Loop: Single")
      .setDescription(desc);
    if (result.currentTrack?.artworkUrl) {
      embed.setThumbnail(result.currentTrack.artworkUrl);
    }
    return embed;
  }

  if (result.mode === "playlist") {
    return new EmbedBuilder()
      .setColor(COLORS.playing)
      .setTitle("Loop: Playlist")
      .setDescription("Looping the entire queue/playlist.");
  }

  return new EmbedBuilder()
    .setColor(COLORS.primary)
    .setTitle("Loop: Off")
    .setDescription("Looping is now disabled.");
}

export function buildShuffleEmbed(result: ShuffleResult): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(COLORS.primary)
    .setTitle("Queue Shuffled")
    .setDescription(
      `Shuffled **${result.shuffledCount}** upcoming tracks.\n` +
        `Up next: ${trackLink(result.nextTrack)} \`[${formatDuration(result.nextTrack.durationMs, result.nextTrack.isStream)}]\``,
    );

  if (result.nextTrack.artworkUrl) {
    embed.setThumbnail(result.nextTrack.artworkUrl);
  }
  return embed;
}

export function buildHistoryEmbed(
  entries: HistoryEntry[],
  filterUserTag?: string | null,
): EmbedBuilder {
  const title = filterUserTag ? `Playback History — ${filterUserTag}` : "Playback History";
  const embed = new EmbedBuilder().setColor(COLORS.primary).setTitle(title);

  if (entries.length === 0) {
    embed.setDescription(
      filterUserTag
        ? `No played tracks found for **${filterUserTag}**.`
        : "No playback history yet. Play a track with `/play` to start logging history.",
    );
    return embed;
  }

  const lines = entries.map((entry, idx) => {
    const dur = formatDuration(entry.track.durationMs, entry.track.isStream);
    const unixSeconds = Math.floor(entry.playedAt / 1000);
    return `\`${idx + 1}.\` ${trackLink(entry.track)} \`[${dur}]\` — *${entry.track.requester.tag}* (<t:${unixSeconds}:R>)`;
  });

  embed
    .setDescription(lines.join("\n"))
    .setFooter({ text: "Select a track below to play or queue it immediately" });

  return embed;
}

export function buildSearchResultsEmbed(result: SearchTracksResult): EmbedBuilder {
  const lines = result.tracks.map((track, idx) => {
    const dur = formatDuration(track.durationMs, track.isStream);
    return `\`${idx + 1}.\` ${trackLink(track)} \`[${dur}]\` — *${track.author}*`;
  });

  const embed = new EmbedBuilder()
    .setColor(COLORS.primary)
    .setTitle("Search Results")
    .setDescription(`Top results for **${result.query}**:\n\n${lines.join("\n")}`)
    .setFooter({ text: "Select a track below to play or queue it" });

  if (result.tracks[0]?.artworkUrl) {
    embed.setThumbnail(result.tracks[0].artworkUrl);
  }
  return embed;
}

export function buildQueueEmbed(snapshot: QueueSnapshot): EmbedBuilder {
  const embed = new EmbedBuilder().setColor(COLORS.primary).setTitle("Queue");

  if (!snapshot.current && snapshot.upcoming.length === 0) {
    embed.setDescription("The queue is empty. Use `/play` with a YouTube link to get started.");
    return embed;
  }

  const sections: string[] = [];

  if (snapshot.current) {
    const dur = formatDuration(snapshot.current.durationMs, snapshot.current.isStream);
    const stateTag = snapshot.paused ? " *(Paused)*" : "";
    sections.push(
      `**Now Playing${stateTag}:**\n${trackLink(snapshot.current)} \`[${dur}]\` — *${snapshot.current.requester.tag}*`,
    );
  }

  if (snapshot.upcoming.length > 0) {
    const shown = snapshot.upcoming.slice(0, 10);
    const list = shown
      .map(
        (t, idx) =>
          `\`${idx + 1}.\` ${trackLink(t)} \`[${formatDuration(t.durationMs, t.isStream)}]\` — *${t.requester.tag}*`,
      )
      .join("\n");
    const overflow =
      snapshot.upcoming.length > shown.length
        ? `\n*...and ${snapshot.upcoming.length - shown.length} more track(s).*`
        : "";
    sections.push(`**Up Next (${snapshot.upcoming.length}):**\n${list}${overflow}`);
  } else {
    sections.push("**Up Next:** *Queue is empty.*");
  }

  embed.setDescription(sections.join("\n\n"));

  const footerParts: string[] = [];
  if (snapshot.loopMode === "single") {
    footerParts.push("Loop: Single");
  } else if (snapshot.loopMode === "playlist") {
    footerParts.push("Loop: Playlist");
  }
  if (snapshot.previous.length > 0) {
    footerParts.push(`${snapshot.previous.length} track(s) in session history — use /prev or /history`);
  }
  if (footerParts.length > 0) {
    embed.setFooter({ text: footerParts.join(" • ") });
  }

  return embed;
}

export function buildErrorEmbed(message: string): EmbedBuilder {
  return new EmbedBuilder().setColor(COLORS.error).setDescription(message);
}

export function buildInfoEmbed(message: string): EmbedBuilder {
  return new EmbedBuilder().setColor(COLORS.primary).setDescription(message);
}
