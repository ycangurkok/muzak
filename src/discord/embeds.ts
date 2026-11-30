import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from "discord.js";
import { splitLyricsIntoPages } from "../music/lyrics.js";
import type {
  AutoplayResult,
  ClearResult,
  HistoryEntry,
  JumpResult,
  LoopMode,
  LoopResult,
  LyricsResult,
  MoveResult,
  MusicTrack,
  PauseResult,
  PlayResult,
  PrevResult,
  QueueSnapshot,
  RemoveResult,
  RestartResult,
  SearchTracksResult,
  SeekResult,
  ShuffleResult,
  SkipResult,
} from "../types/music.js";

export const QUEUE_PAGE_SIZE = 10;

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
  queuePagePrefix: "muzak:queue_page:",
  queuePageInfo: "muzak:queue_page_info",
  lyricsPagePrefix: "muzak:lyrics_page:",
  lyricsPageInfo: "muzak:lyrics_page_info",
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

export function formatProgressBar(
  positionMs: number,
  durationMs: number,
  isStream = false,
  segments = 14,
): string {
  if (isStream) return "🔴 LIVE";

  const safeDuration = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
  const safePosition =
    Number.isFinite(positionMs) && positionMs > 0 ? Math.min(positionMs, safeDuration) : 0;

  const ratio = safeDuration > 0 ? safePosition / safeDuration : 0;
  const clampedSegments = Math.max(2, Math.floor(segments));
  const knobIndex = Math.min(
    clampedSegments - 1,
    Math.max(0, Math.round(ratio * (clampedSegments - 1))),
  );
  const bar = `${"━".repeat(knobIndex)}●${"─".repeat(clampedSegments - 1 - knobIndex)}`;

  return `\`${formatDuration(safePosition)}\` ${bar} \`${formatDuration(safeDuration)}\``;
}

export interface NowPlayingEmbedOptions {
  paused?: boolean;
  loopMode?: LoopMode;
  autoplay?: boolean;
  upcomingCount?: number;
  positionMs?: number;
  actionNote?: string | null;
}

export function buildNowPlayingEmbed(
  track: MusicTrack,
  options: NowPlayingEmbedOptions = {},
): EmbedBuilder {
  const paused = options.paused ?? false;
  const loopMode = options.loopMode ?? "off";
  const autoplay = options.autoplay ?? false;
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

  if (autoplay) {
    fields.push({
      name: "Radio",
      value: "📻 Autoplay",
      inline: true,
    });
  }

  const footerParts = [`Requested by ${track.requester.tag}`];
  if (options.actionNote) {
    footerParts.push(options.actionNote);
  }

  const descriptionLines = [trackLink(track)];
  if (options.positionMs !== undefined) {
    descriptionLines.push(formatProgressBar(options.positionMs, track.durationMs, track.isStream));
  }

  const embed = new EmbedBuilder()
    .setColor(paused ? COLORS.warning : COLORS.playing)
    .setTitle(paused ? "Paused" : "Now Playing")
    .setDescription(descriptionLines.join("\n"))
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
    const addedNote = !result.startedPlayback && result.queuePosition === 1
      ? " — added next in queue"
      : "";
    const embed = new EmbedBuilder()
      .setColor(result.startedPlayback ? COLORS.playing : COLORS.queued)
      .setTitle(title)
      .setDescription(
        `${playlistLabel} — added **${result.addedCount}** tracks${addedNote}.\n` +
          `${result.startedPlayback ? "Now playing" : "First up"}: ${trackLink(track)} \`[${duration}]\``,
      )
      .setFooter({ text: `Requested by ${track.requester.tag}` });

    if (track.artworkUrl) embed.setThumbnail(track.artworkUrl);
    return embed;
  }

  if (result.mode === "playing") {
    return buildNowPlayingEmbed(track, { positionMs: 0 });
  }

  const embed = new EmbedBuilder()
    .setColor(COLORS.queued)
    .setTitle("Added to Queue")
    .setDescription(`${trackLink(track)}`)
    .addFields(
      { name: "Channel", value: track.author, inline: true },
      { name: "Duration", value: duration, inline: true },
      {
        name: "Position",
        value: result.queuePosition === 1 ? "#1 (Up Next)" : `#${result.queuePosition}`,
        inline: true,
      },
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

export function buildAutoplayEmbed(result: AutoplayResult): EmbedBuilder {
  if (result.enabled) {
    const basedOn = result.currentTrack
      ? `\nCurrently seeding from ${trackLink(result.currentTrack)}.`
      : "";
    return new EmbedBuilder()
      .setColor(COLORS.playing)
      .setTitle("Autoplay: On")
      .setDescription(
        `Radio mode is enabled — when the queue ends, Muzak will automatically queue related YouTube Mix tracks.${basedOn}`,
      );
  }

  return new EmbedBuilder()
    .setColor(COLORS.primary)
    .setTitle("Autoplay: Off")
    .setDescription("Radio autoplay is now disabled.");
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

export function buildRemoveEmbed(result: RemoveResult): EmbedBuilder {
  const duration = formatDuration(result.removedTrack.durationMs, result.removedTrack.isStream);
  const embed = new EmbedBuilder()
    .setColor(COLORS.warning)
    .setTitle("Removed from Queue")
    .setDescription(
      `Removed #${result.position}: ${trackLink(result.removedTrack)} \`[${duration}]\`\n` +
        `${result.remainingCount === 0 ? "Upcoming queue is now empty." : `**${result.remainingCount}** upcoming track${result.remainingCount === 1 ? "" : "s"} remaining.`}`,
    );

  if (result.removedTrack.artworkUrl) {
    embed.setThumbnail(result.removedTrack.artworkUrl);
  }
  return embed;
}

export function buildMoveEmbed(result: MoveResult): EmbedBuilder {
  const duration = formatDuration(result.track.durationMs, result.track.isStream);
  const embed = new EmbedBuilder()
    .setColor(COLORS.primary)
    .setTitle("Moved Track")
    .setDescription(
      `Moved ${trackLink(result.track)} \`[${duration}]\` from **#${result.from}** to **#${result.to}**.`,
    );

  if (result.track.artworkUrl) {
    embed.setThumbnail(result.track.artworkUrl);
  }
  return embed;
}

export function buildJumpEmbed(result: JumpResult): EmbedBuilder {
  const duration = formatDuration(result.targetTrack.durationMs, result.targetTrack.isStream);
  const embed = new EmbedBuilder()
    .setColor(COLORS.playing)
    .setTitle("Jumped in Queue")
    .setDescription(
      `Jumped to **#${result.position}**: ${trackLink(result.targetTrack)} \`[${duration}]\` ` +
        `(skipped **${result.skippedCount}** track${result.skippedCount === 1 ? "" : "s"}).`,
    );

  if (result.targetTrack.artworkUrl) {
    embed.setThumbnail(result.targetTrack.artworkUrl);
  }
  return embed;
}

export interface QueuePageResult {
  embed: EmbedBuilder;
  page: number;
  totalPages: number;
}

export function buildQueuePage(snapshot: QueueSnapshot, requestedPage = 1): QueuePageResult {
  const embed = new EmbedBuilder().setColor(COLORS.primary).setTitle("Queue");

  if (!snapshot.current && snapshot.upcoming.length === 0) {
    embed.setDescription("The queue is empty. Use `/play` with a YouTube link to get started.");
    return { embed, page: 1, totalPages: 1 };
  }

  const totalPages = Math.max(1, Math.ceil(snapshot.upcoming.length / QUEUE_PAGE_SIZE));
  const rawPage = Number.isFinite(requestedPage) ? Math.floor(requestedPage) : 1;
  const page = Math.max(1, Math.min(totalPages, rawPage));

  const sections: string[] = [];

  if (snapshot.current) {
    const dur = formatDuration(snapshot.current.durationMs, snapshot.current.isStream);
    const stateTag = snapshot.paused ? " *(Paused)*" : "";
    sections.push(
      `**Now Playing${stateTag}:**\n${trackLink(snapshot.current)} \`[${dur}]\` — *${snapshot.current.requester.tag}*`,
    );
  }

  if (snapshot.upcoming.length > 0) {
    const start = (page - 1) * QUEUE_PAGE_SIZE;
    const shown = snapshot.upcoming.slice(start, start + QUEUE_PAGE_SIZE);
    const list = shown
      .map(
        (t, idx) =>
          `\`${start + idx + 1}.\` ${trackLink(t)} \`[${formatDuration(t.durationMs, t.isStream)}]\` — *${t.requester.tag}*`,
      )
      .join("\n");
    sections.push(`**Up Next (${snapshot.upcoming.length}):**\n${list}`);
  } else {
    sections.push("**Up Next:** *Queue is empty.*");
  }

  embed.setDescription(sections.join("\n\n"));

  const footerParts: string[] = [];
  if (totalPages > 1) {
    footerParts.push(`Page ${page}/${totalPages}`);
  }
  if (snapshot.loopMode === "single") {
    footerParts.push("Loop: Single");
  } else if (snapshot.loopMode === "playlist") {
    footerParts.push("Loop: Playlist");
  }
  if (snapshot.autoplay) {
    footerParts.push("📻 Autoplay");
  }
  if (snapshot.previous.length > 0) {
    footerParts.push(`${snapshot.previous.length} track(s) in session history — use /prev or /history`);
  }
  if (footerParts.length > 0) {
    embed.setFooter({ text: footerParts.join(" • ") });
  }

  return { embed, page, totalPages };
}

function buildPaginationButtons(
  prevCustomId: string,
  infoCustomId: string,
  nextCustomId: string,
  page: number,
  totalPages: number,
): ActionRowBuilder<ButtonBuilder> | null {
  if (totalPages <= 1) return null;

  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(prevCustomId)
      .setLabel("Prev")
      .setEmoji("◀️")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page <= 1),
    new ButtonBuilder()
      .setCustomId(infoCustomId)
      .setLabel(`Page ${page} / ${totalPages}`)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(true),
    new ButtonBuilder()
      .setCustomId(nextCustomId)
      .setLabel("Next")
      .setEmoji("▶️")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page >= totalPages),
  );
}

export function buildQueuePaginationRow(
  page: number,
  totalPages: number,
): ActionRowBuilder<ButtonBuilder> | null {
  return buildPaginationButtons(
    `${BUTTON_IDS.queuePagePrefix}${Math.max(1, page - 1)}`,
    BUTTON_IDS.queuePageInfo,
    `${BUTTON_IDS.queuePagePrefix}${Math.min(totalPages, page + 1)}`,
    page,
    totalPages,
  );
}

export interface LyricsPageResult {
  embed: EmbedBuilder;
  page: number;
  totalPages: number;
}

export function buildLyricsPage(result: LyricsResult, requestedPage = 1): LyricsPageResult {
  const headerParts = [`**${result.artistName}**`];
  if (result.albumName) {
    headerParts.push(`*${result.albumName}*`);
  }
  if (result.sourceTrack?.uri) {
    headerParts.push(`[Source](${result.sourceTrack.uri})`);
  }
  const header = headerParts.join(" • ");

  const buildBase = () => {
    const embed = new EmbedBuilder()
      .setColor(COLORS.primary)
      .setTitle(`🎤 ${truncate(result.trackName, 250)}`);
    if (result.sourceTrack?.artworkUrl) {
      embed.setThumbnail(result.sourceTrack.artworkUrl);
    }
    return embed;
  };

  if (result.instrumental) {
    const embed = buildBase()
      .setDescription(`${header}\n\n*(Instrumental track — no lyrics)*`)
      .setFooter({ text: "Lyrics via LRCLIB" });
    return { embed, page: 1, totalPages: 1 };
  }

  const pages = splitLyricsIntoPages(result.lyrics, 1_800);
  const totalPages = Math.max(1, pages.length);
  const rawPage = Number.isFinite(requestedPage) ? Math.floor(requestedPage) : 1;
  const page = Math.max(1, Math.min(totalPages, rawPage));
  const body = pages[page - 1] ?? "";

  const embed = buildBase()
    .setDescription(truncate(`${header}\n\n${body}`, 4_096))
    .setFooter({
      text: totalPages > 1 ? `Page ${page}/${totalPages} • Lyrics via LRCLIB` : "Lyrics via LRCLIB",
    });

  return { embed, page, totalPages };
}

export function buildLyricsPaginationRow(
  lyricsId: string,
  page: number,
  totalPages: number,
): ActionRowBuilder<ButtonBuilder> | null {
  return buildPaginationButtons(
    `${BUTTON_IDS.lyricsPagePrefix}${lyricsId}:${Math.max(1, page - 1)}`,
    BUTTON_IDS.lyricsPageInfo,
    `${BUTTON_IDS.lyricsPagePrefix}${lyricsId}:${Math.min(totalPages, page + 1)}`,
    page,
    totalPages,
  );
}

export function buildQueueEmbed(snapshot: QueueSnapshot, page = 1): EmbedBuilder {
  return buildQueuePage(snapshot, page).embed;
}

export function buildErrorEmbed(message: string): EmbedBuilder {
  return new EmbedBuilder().setColor(COLORS.error).setDescription(message);
}

export function buildInfoEmbed(message: string): EmbedBuilder {
  return new EmbedBuilder().setColor(COLORS.primary).setDescription(message);
}
