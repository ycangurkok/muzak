import type { HistoryRepository } from "../db/historyRepository.js";
import type { Logger } from "../utils/logger.js";
import {
  MusicError,
  type AutocompleteChoice,
  type AutoplayRequest,
  type AutoplayResult,
  type ClearResult,
  type GuildPlayerAdapter,
  type HistoryEntry,
  type HistoryQuery,
  type JumpRequest,
  type JumpResult,
  type LeaveResult,
  type LoopMode,
  type LoopRequest,
  type LoopResult,
  type LyricsRequest,
  type LyricsResult,
  type LyricsSessionResult,
  type MoveRequest,
  type MoveResult,
  type MusicTrack,
  type PauseResult,
  type PlayerManagerAdapter,
  type PlayFromHistoryRequest,
  type PlayFromSearchRequest,
  type PlayRequest,
  type PlayResult,
  type PrevResult,
  type QueueSnapshot,
  type RemoveRequest,
  type RemoveResult,
  type RestartResult,
  type SearchTracksRequest,
  type SearchTracksResult,
  type SeekRequest,
  type SeekResult,
  type ShuffleResult,
  type SkipResult,
  type TrackRequesterInfo,
  type TrackSearchResult,
  type VoiceActionRequest,
} from "../types/music.js";
import {
  buildPlayAutocompleteChoices,
  DEFAULT_AUTOCOMPLETE_LIMIT,
  isUrlLikeQuery,
  MAX_DISCORD_CHOICES,
  MAX_HISTORY_CHOICES_WHEN_TYPING,
  MIN_YOUTUBE_SUGGEST_QUERY_LENGTH,
  YouTubeSuggestClient,
  type YouTubeSuggestFetcher,
} from "./autocomplete.js";
import {
  AUTOPLAY_REQUESTER,
  buildAutoplayQuery,
  normalizeTrackTitleForDedup,
  pickAutoplayTracks,
} from "./autoplay.js";
import {
  LrclibClient,
  type LyricsProvider,
} from "./lyrics.js";
import {
  parseSpotifyUrl,
  resolveSpotifyTrackWithSearch,
  SpotifyMetadataResolver,
  type ParsedSpotifyUrl,
  type SpotifyTrackMeta,
} from "./spotify.js";
import { parseSeekTimestamp } from "./timestamp.js";
import type { TrackCache } from "./trackCache.js";
import { parseMusicQuery } from "./youtube.js";

export interface MusicServiceDeps {
  players: PlayerManagerAdapter;
  history: HistoryRepository;
  trackCache: TrackCache;
  logger: Logger;
  spotify?: SpotifyMetadataResolver;
  youtubeSuggest?: YouTubeSuggestFetcher;
  lyrics?: LyricsProvider;
  spotifyLavaSrcEnabled?: boolean;
  searchSessionTtlMs?: number;
  lyricsSessionTtlMs?: number;
  onPlaybackStateChange?: (guildId: string) => void;
}

const DEFAULT_SEARCH_SESSION_TTL_MS = 300_000;
const MAX_SEARCH_SESSIONS = 200;
const DEFAULT_LYRICS_SESSION_TTL_MS = 600_000;
const MAX_LYRICS_SESSIONS = 100;

interface SearchSessionEntry {
  guildId: string;
  tracks: MusicTrack[];
  expiresAt: number;
}

interface LyricsSessionEntry {
  guildId: string;
  result: LyricsResult;
  expiresAt: number;
}

export class MusicService {
  private readonly players: PlayerManagerAdapter;
  private readonly history: HistoryRepository;
  private readonly trackCache: TrackCache;
  private readonly logger: Logger;
  private readonly spotify: SpotifyMetadataResolver;
  private readonly youtubeSuggest: YouTubeSuggestFetcher;
  private readonly lyrics: LyricsProvider;
  private readonly spotifyLavaSrcEnabled: boolean;
  private readonly searchSessionTtlMs: number;
  private readonly lyricsSessionTtlMs: number;
  private readonly onPlaybackStateChange?: (guildId: string) => void;
  /** Per-guild SQLite row ID cursor when walking backward through persisted history via /prev */
  private readonly dbHistoryCursor = new Map<string, number>();
  /** Per-guild mutex chain to serialize queue mutations & playback transitions */
  private readonly guildLocks = new Map<string, Promise<void>>();
  /** In-memory search sessions backing /search pick menus */
  private readonly searchSessions = new Map<string, SearchSessionEntry>();
  /** In-memory lyrics sessions backing /lyrics pagination buttons */
  private readonly lyricsSessions = new Map<string, LyricsSessionEntry>();
  /** Per-guild Autoplay / Radio toggle */
  private readonly autoplayEnabled = new Set<string>();
  private searchSessionCounter = 0;
  private lyricsSessionCounter = 0;

  constructor(deps: MusicServiceDeps) {
    this.players = deps.players;
    this.history = deps.history;
    this.trackCache = deps.trackCache;
    this.logger = deps.logger;
    this.spotify = deps.spotify ?? new SpotifyMetadataResolver();
    this.youtubeSuggest = deps.youtubeSuggest ?? new YouTubeSuggestClient({ logger: deps.logger });
    this.lyrics = deps.lyrics ?? new LrclibClient({ logger: deps.logger });
    this.spotifyLavaSrcEnabled = deps.spotifyLavaSrcEnabled ?? false;
    this.searchSessionTtlMs = Math.max(0, deps.searchSessionTtlMs ?? DEFAULT_SEARCH_SESSION_TTL_MS);
    this.lyricsSessionTtlMs = Math.max(0, deps.lyricsSessionTtlMs ?? DEFAULT_LYRICS_SESSION_TTL_MS);
    this.onPlaybackStateChange = deps.onPlaybackStateChange;
  }

  async play(req: PlayRequest): Promise<PlayResult> {
    if (!req.voiceChannelId) {
      throw new MusicError("NOT_IN_VOICE", "Join a voice channel before playing music.");
    }

    const trimmedQuery = req.query.trim();
    if (!trimmedQuery) {
      throw new MusicError(
        "INVALID_QUERY",
        "Provide a YouTube or Spotify link, or a search query.",
      );
    }

    if (!this.players.hasUsableNode()) {
      throw new MusicError(
        "NO_LAVALINK_NODES",
        "Audio engine (Lavalink) is not connected yet. Try again in a moment.",
      );
    }

    const parsedSpotify = parseSpotifyUrl(trimmedQuery);
    const parsed = parsedSpotify ? null : parseMusicQuery(trimmedQuery);
    const cacheKey = parsedSpotify ? parsedSpotify.cacheKey : parsed!.cacheKey;

    let player = this.players.getPlayer(req.guildId);
    let createdNewPlayer = false;

    if (player) {
      const isBusy = player.playing || player.paused || player.currentTrack !== null;
      if (player.connected && player.voiceChannelId && player.voiceChannelId !== req.voiceChannelId) {
        if (isBusy) {
          throw new MusicError(
            "DIFFERENT_VOICE_CHANNEL",
            "I'm already playing in another voice channel. Join my channel to add tracks.",
          );
        }
      }
      player.setTextChannel(req.textChannelId);
    } else {
      player = this.players.createPlayer({
        guildId: req.guildId,
        voiceChannelId: req.voiceChannelId,
        textChannelId: req.textChannelId,
      });
      createdNewPlayer = true;
    }

    // Core low-latency optimization:
    // Run voice channel connect/move and track resolution concurrently!
    const connectTask = this.ensureConnected(player, req.voiceChannelId);

    const cached = this.trackCache.get(cacheKey, req.requester);
    const cacheHit = cached !== null;

    const resolveTask: Promise<TrackSearchResult> = cached
      ? Promise.resolve(cached)
      : parsedSpotify
        ? this.resolveSpotify(player, parsedSpotify, req.requester)
        : player.search(
            parsed!.normalizedQuery,
            req.requester,
            parsed!.isUrl ? undefined : "ytsearch",
          );

    let searchResult: TrackSearchResult;
    try {
      const [, resolved] = await Promise.all([connectTask, resolveTask]);
      searchResult = resolved;
    } catch (error) {
      if (createdNewPlayer) {
        await player.destroy().catch(() => undefined);
      }
      throw error;
    }

    if (searchResult.loadType === "error") {
      if (createdNewPlayer) {
        await player.destroy().catch(() => undefined);
      }
      throw new MusicError(
        "SEARCH_FAILED",
        searchResult.exceptionMessage
          ? `Failed to load track: ${searchResult.exceptionMessage}`
          : "Failed to load track.",
      );
    }

    if (searchResult.loadType === "empty" || searchResult.tracks.length === 0) {
      if (createdNewPlayer) {
        await player.destroy().catch(() => undefined);
      }
      throw new MusicError("NO_RESULTS", `No results found for "${trimmedQuery}".`);
    }

    if (!cacheHit) {
      this.trackCache.set(cacheKey, searchResult);
    }

    // Reset DB prev-step cursor since user is queuing fresh music
    this.dbHistoryCursor.delete(req.guildId);

    const isPlaylist = searchResult.loadType === "playlist" && searchResult.tracks.length > 1;
    const tracksToAdd = isPlaylist ? searchResult.tracks : [searchResult.tracks[0]!];

    return this.withGuildLock(req.guildId, async () => {
      const wasIdle = !player.playing && !player.paused && player.currentTrack === null;
      const positionBeforeAdd = player.upcomingTracks.length;
      const insertIndex = !wasIdle && req.insertNext ? 0 : undefined;
      await player.enqueue(tracksToAdd, insertIndex);

      if (wasIdle) {
        await player.playNext();
        this.notifyStateChange(req.guildId);
        return {
          mode: isPlaylist ? "playlist" : "playing",
          track: tracksToAdd[0]!,
          addedCount: tracksToAdd.length,
          playlistName: searchResult.playlistName,
          queuePosition: 0,
          startedPlayback: true,
          cacheHit,
        };
      }

      this.notifyStateChange(req.guildId);
      return {
        mode: isPlaylist ? "playlist" : "queued",
        track: tracksToAdd[0]!,
        addedCount: tracksToAdd.length,
        playlistName: searchResult.playlistName,
        queuePosition: insertIndex === 0 ? 1 : positionBeforeAdd + 1,
        startedPlayback: false,
        cacheHit,
      };
    });
  }

  async playNext(req: PlayRequest): Promise<PlayResult> {
    return this.play({ ...req, insertNext: true });
  }

  async skip(req: VoiceActionRequest): Promise<SkipResult> {
    return this.withGuildLock(req.guildId, async () => {
      const player = this.requireSameVoicePlayer(req);

      const current = player.currentTrack;
      if (!current && !player.playing && !player.paused) {
        throw new MusicError("NOTHING_PLAYING", "Nothing is currently playing.");
      }

      const skippedTrack = current!;
      if (
        player.upcomingTracks.length === 0 &&
        player.loopMode === "off" &&
        this.autoplayEnabled.has(req.guildId)
      ) {
        await this.resolveAndEnqueueAutoplayUnlocked(req.guildId, player, skippedTrack);
      }

      const nextTrack =
        player.upcomingTracks[0] ?? (player.loopMode === "playlist" ? skippedTrack : null);

      this.dbHistoryCursor.delete(req.guildId);
      await player.skip();
      this.notifyStateChange(req.guildId);

      return {
        skippedTrack,
        nextTrack,
      };
    });
  }

  async prev(req: VoiceActionRequest): Promise<PrevResult> {
    return this.withGuildLock(req.guildId, async () => {
      const player = this.requireSameVoicePlayer(req);

      let previousTrack = await player.shiftPrevious();
      let fromDatabaseHistory = false;

      if (!previousTrack) {
        previousTrack = this.resolvePreviousFromDatabase(req.guildId, player.currentTrack);
        fromDatabaseHistory = previousTrack !== null;
      }

      if (!previousTrack) {
        throw new MusicError("NO_PREVIOUS_TRACK", "There is no previous song to go back to.");
      }

      const requeuedCurrent = player.currentTrack;
      if (requeuedCurrent) {
        // Put the currently playing song back at index 0 so /skip returns forward to it
        await player.enqueue(requeuedCurrent, 0);
      }

      if (!player.connected && req.voiceChannelId) {
        await player.connect();
      }

      await player.playTrackNow(previousTrack);
      this.notifyStateChange(req.guildId);

      return {
        track: previousTrack,
        requeuedCurrent,
        fromDatabaseHistory,
      };
    });
  }

  getQueue(guildId: string): QueueSnapshot {
    const player = this.players.getPlayer(guildId);
    if (!player) {
      return {
        current: null,
        upcoming: [],
        previous: [],
        playing: false,
        paused: false,
        loopMode: "off",
        positionMs: 0,
        autoplay: false,
      };
    }

    return {
      current: player.currentTrack,
      upcoming: [...player.upcomingTracks],
      previous: [...player.previousTracks],
      playing: player.playing,
      paused: player.paused,
      loopMode: player.loopMode,
      positionMs: player.positionMs,
      autoplay: this.autoplayEnabled.has(guildId),
    };
  }

  isAutoplayEnabled(guildId: string): boolean {
    return this.autoplayEnabled.has(guildId);
  }

  clearAutoplay(guildId: string): void {
    this.autoplayEnabled.delete(guildId);
  }

  async setAutoplay(req: AutoplayRequest): Promise<AutoplayResult> {
    return this.withGuildLock(req.guildId, async () => {
      const player = this.requireSameVoicePlayer(req);
      const hasActivity =
        player.currentTrack !== null ||
        player.playing ||
        player.paused ||
        player.upcomingTracks.length > 0;

      if (!hasActivity) {
        throw new MusicError(
          "NOTHING_PLAYING",
          "Play something first so Autoplay has a track to base recommendations on.",
        );
      }

      const previousEnabled = this.autoplayEnabled.has(req.guildId);
      const enabled = req.enabled ?? !previousEnabled;
      if (enabled) {
        this.autoplayEnabled.add(req.guildId);
      } else {
        this.autoplayEnabled.delete(req.guildId);
      }

      this.notifyStateChange(req.guildId);
      return {
        enabled,
        previousEnabled,
        currentTrack: player.currentTrack,
      };
    });
  }

  async handleAutoplay(
    guildId: string,
    lastPlayedTrack: MusicTrack | null,
  ): Promise<MusicTrack | null> {
    return this.withGuildLock(guildId, async () => {
      const player = this.players.getPlayer(guildId);
      if (!player) return null;
      return this.resolveAndEnqueueAutoplayUnlocked(guildId, player, lastPlayedTrack);
    });
  }

  async leave(req: VoiceActionRequest): Promise<LeaveResult> {
    const player = this.requireSameVoicePlayer(req);
    const voiceChannelId = player.voiceChannelId;
    this.dbHistoryCursor.delete(req.guildId);
    this.autoplayEnabled.delete(req.guildId);
    await player.destroy();
    this.notifyStateChange(req.guildId);
    return { voiceChannelId };
  }

  async clear(req: VoiceActionRequest): Promise<ClearResult> {
    return this.withGuildLock(req.guildId, async () => {
      const player = this.requireSameVoicePlayer(req);
      const stoppedTrack = player.currentTrack;
      const clearedCount = player.upcomingTracks.length;

      if (!stoppedTrack && !player.playing && !player.paused && clearedCount === 0) {
        throw new MusicError(
          "NOTHING_PLAYING",
          "Nothing is playing and the queue is already empty.",
        );
      }

      this.dbHistoryCursor.delete(req.guildId);
      this.autoplayEnabled.delete(req.guildId);
      await player.stopAndClear();
      this.notifyStateChange(req.guildId);

      return {
        stoppedTrack,
        clearedCount,
      };
    });
  }

  async pause(req: VoiceActionRequest): Promise<PauseResult> {
    return this.withGuildLock(req.guildId, async () => {
      const player = this.requireSameVoicePlayer(req);
      const current = player.currentTrack;

      if (!current && !player.playing && !player.paused) {
        throw new MusicError("NOTHING_PLAYING", "Nothing is currently playing.");
      }
      if (player.paused) {
        throw new MusicError("ALREADY_PAUSED", "Playback is already paused. Use `/resume` to continue.");
      }

      await player.pause();
      this.notifyStateChange(req.guildId);
      return {
        track: current!,
        paused: true,
      };
    });
  }

  async resume(req: VoiceActionRequest): Promise<PauseResult> {
    return this.withGuildLock(req.guildId, async () => {
      const player = this.requireSameVoicePlayer(req);
      const current = player.currentTrack;

      if (!current && !player.playing && !player.paused) {
        throw new MusicError("NOTHING_PLAYING", "Nothing is currently playing.");
      }
      if (!player.paused) {
        throw new MusicError("NOT_PAUSED", "Playback is not paused.");
      }

      await player.resume();
      this.notifyStateChange(req.guildId);
      return {
        track: current!,
        paused: false,
      };
    });
  }

  async togglePause(req: VoiceActionRequest): Promise<PauseResult> {
    return this.withGuildLock(req.guildId, async () => {
      const player = this.requireSameVoicePlayer(req);
      const current = player.currentTrack;

      if (!current && !player.playing && !player.paused) {
        throw new MusicError("NOTHING_PLAYING", "Nothing is currently playing.");
      }

      if (player.paused) {
        await player.resume();
        this.notifyStateChange(req.guildId);
        return { track: current!, paused: false };
      }

      await player.pause();
      this.notifyStateChange(req.guildId);
      return { track: current!, paused: true };
    });
  }

  async restart(req: VoiceActionRequest): Promise<RestartResult> {
    return this.withGuildLock(req.guildId, async () => {
      const player = this.requireSameVoicePlayer(req);
      const current = player.currentTrack;

      if (!current && !player.playing && !player.paused) {
        throw new MusicError("NOTHING_PLAYING", "Nothing is currently playing.");
      }

      const track = current!;
      if (!track.isSeekable || track.isStream) {
        throw new MusicError("TRACK_NOT_SEEKABLE", "This track is a live stream and cannot be restarted.");
      }

      await player.seek(0);
      let resumed = false;
      if (player.paused) {
        await player.resume();
        resumed = true;
        this.notifyStateChange(req.guildId);
      }

      return { track, resumed };
    });
  }

  async seek(req: SeekRequest): Promise<SeekResult> {
    return this.withGuildLock(req.guildId, async () => {
      const player = this.requireSameVoicePlayer(req);
      const current = player.currentTrack;

      if (!current && !player.playing && !player.paused) {
        throw new MusicError("NOTHING_PLAYING", "Nothing is currently playing.");
      }

      const track = current!;
      if (!track.isSeekable || track.isStream) {
        throw new MusicError("TRACK_NOT_SEEKABLE", "This track cannot be seeked.");
      }

      const positionMs = parseSeekTimestamp(req.timestamp, track.durationMs);
      await player.seek(positionMs);

      return { track, positionMs };
    });
  }

  async setLoop(req: LoopRequest): Promise<LoopResult> {
    return this.withGuildLock(req.guildId, async () => {
      const player = this.requireSameVoicePlayer(req);
      const hasActivity =
        player.currentTrack !== null ||
        player.playing ||
        player.paused ||
        player.upcomingTracks.length > 0;

      if (!hasActivity) {
        throw new MusicError("NOTHING_PLAYING", "Nothing is currently playing.");
      }

      const previousMode = player.loopMode;
      const mode = req.mode ?? nextLoopMode(previousMode);
      await player.setLoopMode(mode);
      this.notifyStateChange(req.guildId);

      return {
        mode,
        previousMode,
        currentTrack: player.currentTrack,
      };
    });
  }

  async shuffle(req: VoiceActionRequest): Promise<ShuffleResult> {
    return this.withGuildLock(req.guildId, async () => {
      const player = this.requireSameVoicePlayer(req);

      if (player.upcomingTracks.length < 2) {
        throw new MusicError(
          "QUEUE_TOO_SHORT",
          "Need at least 2 upcoming tracks in the queue to shuffle.",
        );
      }

      const shuffledCount = await player.shuffle();
      this.notifyStateChange(req.guildId);
      return {
        shuffledCount,
        nextTrack: player.upcomingTracks[0]!,
      };
    });
  }

  async remove(req: RemoveRequest): Promise<RemoveResult> {
    return this.withGuildLock(req.guildId, async () => {
      const player = this.requireSameVoicePlayer(req);
      const count = player.upcomingTracks.length;
      if (count === 0) {
        throw new MusicError("QUEUE_TOO_SHORT", "The upcoming queue is empty.");
      }
      if (!Number.isInteger(req.position) || req.position < 1 || req.position > count) {
        throw new MusicError(
          "INVALID_POSITION",
          `Invalid queue position \`${req.position}\`. Choose a number between 1 and ${count}.`,
        );
      }

      const removedTrack = await player.removeAt(req.position - 1);
      if (!removedTrack) {
        throw new MusicError("INVALID_POSITION", `Could not remove track at position #${req.position}.`);
      }

      this.notifyStateChange(req.guildId);
      return {
        removedTrack,
        position: req.position,
        remainingCount: player.upcomingTracks.length,
      };
    });
  }

  async move(req: MoveRequest): Promise<MoveResult> {
    return this.withGuildLock(req.guildId, async () => {
      const player = this.requireSameVoicePlayer(req);
      const count = player.upcomingTracks.length;
      if (count < 2) {
        throw new MusicError(
          "QUEUE_TOO_SHORT",
          "Need at least 2 upcoming tracks in the queue to move a track.",
        );
      }
      if (
        !Number.isInteger(req.from) ||
        !Number.isInteger(req.to) ||
        req.from < 1 ||
        req.from > count ||
        req.to < 1 ||
        req.to > count
      ) {
        throw new MusicError(
          "INVALID_POSITION",
          `Positions must be between 1 and ${count}.`,
        );
      }
      if (req.from === req.to) {
        throw new MusicError(
          "INVALID_POSITION",
          `Track #${req.from} is already at position #${req.to}.`,
        );
      }

      const track = await player.move(req.from - 1, req.to - 1);
      if (!track) {
        throw new MusicError("INVALID_POSITION", `Could not move track #${req.from}.`);
      }

      this.notifyStateChange(req.guildId);
      return {
        track,
        from: req.from,
        to: req.to,
      };
    });
  }

  async jump(req: JumpRequest): Promise<JumpResult> {
    return this.withGuildLock(req.guildId, async () => {
      const player = this.requireSameVoicePlayer(req);
      const count = player.upcomingTracks.length;
      if (count === 0) {
        throw new MusicError("QUEUE_TOO_SHORT", "The upcoming queue is empty.");
      }
      if (!Number.isInteger(req.position) || req.position < 1 || req.position > count) {
        throw new MusicError(
          "INVALID_POSITION",
          `Invalid queue position \`${req.position}\`. Choose a number between 1 and ${count}.`,
        );
      }

      const targetTrack = player.upcomingTracks[req.position - 1]!;
      const skippedCount = req.position - 1 + (player.currentTrack ? 1 : 0);

      this.dbHistoryCursor.delete(req.guildId);
      await player.jumpTo(req.position - 1);
      this.notifyStateChange(req.guildId);

      return {
        targetTrack,
        skippedCount,
        position: req.position,
      };
    });
  }

  getHistory(query: HistoryQuery): HistoryEntry[] {
    const limit = Math.max(1, Math.min(25, Math.floor(query.limit ?? 10)));
    const records = query.requesterId
      ? this.history.getByRequester(query.guildId, query.requesterId, limit)
      : this.history.getRecent(query.guildId, limit);

    return records.map((record) => ({
      id: record.id,
      track: record.track,
      playedAt: record.playedAt,
    }));
  }

  async getPlayAutocompleteSuggestions(
    guildId: string,
    query: string,
    limit = DEFAULT_AUTOCOMPLETE_LIMIT,
  ): Promise<AutocompleteChoice[]> {
    const safeLimit = Math.max(1, Math.min(MAX_DISCORD_CHOICES, Math.floor(limit)));
    const trimmed = query.trim();

    if (!trimmed) {
      const historyRecords = this.history.searchRecentDistinct(guildId, "", safeLimit);
      return buildPlayAutocompleteChoices({
        query: "",
        historyTracks: historyRecords.map((record) => record.track),
        youtubeSuggestions: [],
        limit: safeLimit,
      });
    }

    const historyCap = Math.min(MAX_HISTORY_CHOICES_WHEN_TYPING, safeLimit);
    const historyRecords = this.history.searchRecentDistinct(guildId, trimmed, historyCap);

    if (isUrlLikeQuery(trimmed)) {
      return buildPlayAutocompleteChoices({
        query: trimmed,
        historyTracks: historyRecords.map((record) => record.track),
        youtubeSuggestions: [],
        limit: safeLimit,
      });
    }

    const youtubeSuggestions =
      trimmed.length >= MIN_YOUTUBE_SUGGEST_QUERY_LENGTH
        ? await this.youtubeSuggest.suggest(trimmed)
        : [];

    return buildPlayAutocompleteChoices({
      query: trimmed,
      historyTracks: historyRecords.map((record) => record.track),
      youtubeSuggestions,
      limit: safeLimit,
    });
  }

  async getLyrics(req: LyricsRequest): Promise<LyricsSessionResult> {
    const trimmed = req.query?.trim() ?? "";

    let match: Omit<LyricsResult, "sourceTrack"> | null;
    let sourceTrack: MusicTrack | null = null;

    if (trimmed) {
      match = await this.lyrics.lookupQuery(trimmed);
      if (!match) {
        throw new MusicError("LYRICS_NOT_FOUND", `No lyrics found for "${trimmed}".`);
      }
    } else {
      const player = this.players.getPlayer(req.guildId);
      const current = player?.currentTrack ?? null;
      if (!current) {
        throw new MusicError(
          "NOTHING_PLAYING",
          "Nothing is currently playing. Play a track or pass a `query` to `/lyrics`.",
        );
      }
      sourceTrack = current;
      match = await this.lyrics.lookupTrack({
        title: current.title,
        author: current.author,
        durationMs: current.isStream ? undefined : current.durationMs,
      });
      if (!match) {
        throw new MusicError("LYRICS_NOT_FOUND", `No lyrics found for "${current.title}".`);
      }
    }

    const now = Date.now();
    this.pruneLyricsSessions(now);

    const lyricsId = `ly${++this.lyricsSessionCounter}_${now.toString(36)}`;
    const result: LyricsResult = {
      ...match,
      sourceTrack,
    };

    this.lyricsSessions.set(lyricsId, {
      guildId: req.guildId,
      result,
      expiresAt: now + this.lyricsSessionTtlMs,
    });

    return { lyricsId, result };
  }

  getLyricsSession(guildId: string, lyricsId: string): LyricsResult {
    this.pruneLyricsSessions(Date.now());
    const entry = this.lyricsSessions.get(lyricsId);
    if (!entry || entry.guildId !== guildId) {
      throw new MusicError("LYRICS_EXPIRED", "These lyrics have expired. Run `/lyrics` again.");
    }
    return entry.result;
  }

  async searchTracks(req: SearchTracksRequest): Promise<SearchTracksResult> {
    const trimmedQuery = req.query.trim();
    if (!trimmedQuery) {
      throw new MusicError("INVALID_QUERY", "Provide a search query.");
    }

    if (!this.players.hasUsableNode()) {
      throw new MusicError(
        "NO_LAVALINK_NODES",
        "Audio engine (Lavalink) is not connected yet. Try again in a moment.",
      );
    }

    const limit = Math.max(1, Math.min(10, Math.floor(req.limit ?? 5)));
    const searchResult = await this.players.search(trimmedQuery, req.requester, "ytsearch");

    if (searchResult.loadType === "error") {
      throw new MusicError(
        "SEARCH_FAILED",
        searchResult.exceptionMessage
          ? `Search failed: ${searchResult.exceptionMessage}`
          : "Search failed.",
      );
    }

    if (searchResult.loadType === "empty" || searchResult.tracks.length === 0) {
      throw new MusicError("NO_RESULTS", `No results found for "${trimmedQuery}".`);
    }

    const now = Date.now();
    this.pruneSearchSessions(now);

    const tracks = searchResult.tracks.slice(0, limit);
    const searchId = `s${++this.searchSessionCounter}_${now.toString(36)}`;
    this.searchSessions.set(searchId, {
      guildId: req.guildId,
      tracks,
      expiresAt: now + this.searchSessionTtlMs,
    });

    return {
      searchId,
      query: trimmedQuery,
      tracks,
    };
  }

  async playFromSearch(req: PlayFromSearchRequest): Promise<PlayResult> {
    if (!req.voiceChannelId) {
      throw new MusicError("NOT_IN_VOICE", "Join a voice channel before playing music.");
    }

    if (!this.players.hasUsableNode()) {
      throw new MusicError(
        "NO_LAVALINK_NODES",
        "Audio engine (Lavalink) is not connected yet. Try again in a moment.",
      );
    }

    const session = this.searchSessions.get(req.searchId);
    if (!session || session.guildId !== req.guildId || session.expiresAt <= Date.now()) {
      if (session && session.expiresAt <= Date.now()) {
        this.searchSessions.delete(req.searchId);
      }
      throw new MusicError(
        "SEARCH_EXPIRED",
        "That search menu has expired. Run `/search` again.",
      );
    }

    const selected =
      Number.isInteger(req.index) && req.index >= 0 ? session.tracks[req.index] : undefined;
    if (!selected) {
      throw new MusicError(
        "SEARCH_EXPIRED",
        "Invalid search selection. Run `/search` again.",
      );
    }

    const trackToPlay: MusicTrack = {
      ...selected,
      requester: { ...req.requester },
    };

    return this.enqueueResolvedTrack({
      guildId: req.guildId,
      voiceChannelId: req.voiceChannelId,
      textChannelId: req.textChannelId,
      track: trackToPlay,
      cacheHit: true,
    });
  }

  async playFromHistory(req: PlayFromHistoryRequest): Promise<PlayResult> {
    if (!req.voiceChannelId) {
      throw new MusicError("NOT_IN_VOICE", "Join a voice channel before playing music.");
    }

    if (!this.players.hasUsableNode()) {
      throw new MusicError(
        "NO_LAVALINK_NODES",
        "Audio engine (Lavalink) is not connected yet. Try again in a moment.",
      );
    }

    const record = this.history.getById(req.guildId, req.historyId);
    if (!record) {
      throw new MusicError("HISTORY_NOT_FOUND", "That track could not be found in playback history.");
    }

    const trackToPlay: MusicTrack = {
      ...record.track,
      requester: { ...req.requester },
    };

    return this.enqueueResolvedTrack({
      guildId: req.guildId,
      voiceChannelId: req.voiceChannelId,
      textChannelId: req.textChannelId,
      track: trackToPlay,
      cacheHit: true,
    });
  }

  private async enqueueResolvedTrack(params: {
    guildId: string;
    voiceChannelId: string;
    textChannelId: string;
    track: MusicTrack;
    cacheHit: boolean;
  }): Promise<PlayResult> {
    let player = this.players.getPlayer(params.guildId);
    if (player) {
      const isBusy = player.playing || player.paused || player.currentTrack !== null;
      if (player.connected && player.voiceChannelId && player.voiceChannelId !== params.voiceChannelId) {
        if (isBusy) {
          throw new MusicError(
            "DIFFERENT_VOICE_CHANNEL",
            "I'm already playing in another voice channel. Join my channel to add tracks.",
          );
        }
      }
      player.setTextChannel(params.textChannelId);
    } else {
      player = this.players.createPlayer({
        guildId: params.guildId,
        voiceChannelId: params.voiceChannelId,
        textChannelId: params.textChannelId,
      });
    }

    await this.ensureConnected(player, params.voiceChannelId);
    this.dbHistoryCursor.delete(params.guildId);

    return this.withGuildLock(params.guildId, async () => {
      const wasIdle = !player.playing && !player.paused && player.currentTrack === null;
      const positionBeforeAdd = player.upcomingTracks.length;
      await player.enqueue(params.track);

      if (wasIdle) {
        await player.playNext();
        this.notifyStateChange(params.guildId);
        return {
          mode: "playing",
          track: params.track,
          addedCount: 1,
          playlistName: null,
          queuePosition: 0,
          startedPlayback: true,
          cacheHit: params.cacheHit,
        };
      }

      this.notifyStateChange(params.guildId);
      return {
        mode: "queued",
        track: params.track,
        addedCount: 1,
        playlistName: null,
        queuePosition: positionBeforeAdd + 1,
        startedPlayback: false,
        cacheHit: params.cacheHit,
      };
    });
  }

  private pruneSearchSessions(now: number): void {
    pruneTimedSessions(this.searchSessions, now, MAX_SEARCH_SESSIONS);
  }

  private pruneLyricsSessions(now: number): void {
    pruneTimedSessions(this.lyricsSessions, now, MAX_LYRICS_SESSIONS);
  }

  private notifyStateChange(guildId: string): void {
    try {
      this.onPlaybackStateChange?.(guildId);
    } catch (error) {
      this.logger.warn("Playback state change listener failed", {
        guildId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  recordTrackStarted(guildId: string, track: MusicTrack): void {
    try {
      this.history.recordPlay(guildId, track);
    } catch (error) {
      this.logger.error("Failed to persist track play history", {
        guildId,
        title: track.title,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async resolveSpotify(
    player: GuildPlayerAdapter,
    parsed: ParsedSpotifyUrl,
    requester: TrackRequesterInfo,
  ): Promise<TrackSearchResult> {
    if (this.spotifyLavaSrcEnabled && parsed.type !== "shortlink") {
      try {
        const lavaSrcResult = await player.search(parsed.normalizedUrl, requester);
        if (
          lavaSrcResult.loadType !== "error" &&
          lavaSrcResult.loadType !== "empty" &&
          lavaSrcResult.tracks.length > 0
        ) {
          return lavaSrcResult;
        }
      } catch (error) {
        this.logger.warn("LavaSrc Spotify resolution failed, falling back to embed resolver", {
          url: parsed.normalizedUrl,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const collection = await this.spotify.resolve(parsed);
    const firstItem = collection.items[0]!;
    const firstResolved = await this.searchBestSpotifyMatch(player, firstItem, requester);

    if (collection.kind === "track") {
      return {
        loadType: "track",
        tracks: [firstResolved],
        playlistName: null,
        exceptionMessage: null,
      };
    }

    const lazyRest: MusicTrack[] = collection.items.slice(1).map((item) => ({
      encoded: "",
      identifier: item.identifier,
      title: item.title,
      author: item.author,
      uri: item.uri,
      durationMs: item.durationMs,
      artworkUrl: item.artworkUrl,
      isStream: false,
      isSeekable: true,
      sourceName: "spotify",
      requester: { ...requester },
    }));

    return {
      loadType: "playlist",
      tracks: [firstResolved, ...lazyRest],
      playlistName: collection.name,
      exceptionMessage: null,
    };
  }

  private async searchBestSpotifyMatch(
    player: GuildPlayerAdapter,
    item: SpotifyTrackMeta,
    requester: TrackRequesterInfo,
  ): Promise<MusicTrack> {
    const matched = await resolveSpotifyTrackWithSearch(
      (query, req, source) => player.search(query, req, source),
      item,
      requester,
    );

    if (!matched) {
      throw new MusicError(
        "NO_RESULTS",
        `Could not find a matching stream for "${item.title}" by ${item.author}.`,
      );
    }

    return matched;
  }

  private async ensureConnected(
    player: GuildPlayerAdapter,
    targetVoiceChannelId: string,
  ): Promise<void> {
    if (!player.connected) {
      if (player.voiceChannelId && player.voiceChannelId !== targetVoiceChannelId) {
        await player.setVoiceChannel(targetVoiceChannelId);
      } else {
        await player.connect();
      }
      return;
    }

    if (player.voiceChannelId !== targetVoiceChannelId) {
      await player.setVoiceChannel(targetVoiceChannelId);
    }
  }

  private requireSameVoicePlayer(req: VoiceActionRequest): GuildPlayerAdapter {
    if (!req.voiceChannelId) {
      throw new MusicError("NOT_IN_VOICE", "Join a voice channel to control playback.");
    }

    const player = this.players.getPlayer(req.guildId);
    if (!player) {
      throw new MusicError("NO_PLAYER", "I'm not currently in a voice channel.");
    }

    if (player.voiceChannelId && player.voiceChannelId !== req.voiceChannelId) {
      throw new MusicError(
        "DIFFERENT_VOICE_CHANNEL",
        "You must be in the same voice channel as me to use this command.",
      );
    }

    return player;
  }

  private resolvePreviousFromDatabase(
    guildId: string,
    currentTrack: MusicTrack | null,
  ): MusicTrack | null {
    const cursor = this.dbHistoryCursor.get(guildId);
    const records =
      cursor !== undefined
        ? this.history.getOlderThan(guildId, cursor, 10)
        : this.history.getRecent(guildId, 10);

    if (records.length === 0) return null;

    // On first DB step back, skip the newest row if it is the track currently playing
    let candidate = records[0]!;
    if (
      cursor === undefined &&
      currentTrack &&
      candidate.track.identifier === currentTrack.identifier
    ) {
      if (records.length < 2) return null;
      candidate = records[1]!;
    }

    this.dbHistoryCursor.set(guildId, candidate.id);
    return candidate.track;
  }

  private async resolveAndEnqueueAutoplayUnlocked(
    guildId: string,
    player: GuildPlayerAdapter,
    lastPlayedTrack: MusicTrack | null,
  ): Promise<MusicTrack | null> {
    if (!this.autoplayEnabled.has(guildId)) return null;
    if (!player.connected || player.loopMode !== "off") return null;

    const seedTrack =
      lastPlayedTrack ??
      player.previousTracks[0] ??
      this.history.getRecent(guildId, 1)[0]?.track ??
      null;
    if (!seedTrack) return null;

    const primaryQuery = buildAutoplayQuery(seedTrack);
    let searchResult = await player
      .search(primaryQuery.query, AUTOPLAY_REQUESTER, primaryQuery.source)
      .catch(() => null);

    if (
      (!searchResult || searchResult.loadType === "error" || searchResult.tracks.length === 0) &&
      primaryQuery.source === undefined
    ) {
      const cleanAuthor = seedTrack.author.replace(/\s*-\s*topic$/i, "").trim();
      const fallbackQuery =
        cleanAuthor && cleanAuthor.toLowerCase() !== "unknown artist"
          ? `${cleanAuthor} - ${seedTrack.title}`
          : seedTrack.title;
      searchResult = await player
        .search(fallbackQuery, AUTOPLAY_REQUESTER, "ytmsearch")
        .catch(() => null);
    }

    if (!searchResult || searchResult.loadType === "error" || searchResult.tracks.length === 0) {
      return null;
    }

    const recent50 = this.history.getRecent(guildId, 50);
    const buildExclusions = (historyLimit: number) => {
      const ids = new Set<string>();
      const titles = new Set<string>();
      const add = (t: MusicTrack | null | undefined) => {
        if (!t) return;
        ids.add(t.identifier);
        const norm = normalizeTrackTitleForDedup(t.title);
        if (norm) titles.add(norm);
      };
      add(seedTrack);
      add(player.currentTrack);
      for (const t of player.upcomingTracks) add(t);
      for (const t of player.previousTracks) add(t);
      for (const rec of recent50.slice(0, historyLimit)) add(rec.track);
      return { ids, titles };
    };

    const wide = buildExclusions(50);
    let pickedList = pickAutoplayTracks(searchResult.tracks, wide.ids, wide.titles, 1);

    if (pickedList.length === 0) {
      const narrow = buildExclusions(10);
      pickedList = pickAutoplayTracks(searchResult.tracks, narrow.ids, narrow.titles, 1);
    }

    const candidate = pickedList[0];
    if (!candidate) return null;

    const picked: MusicTrack = {
      ...candidate,
      requester: { ...AUTOPLAY_REQUESTER },
    };

    await player.enqueue(picked);
    this.logger.info("Autoplay queued related track", {
      guildId,
      title: picked.title,
      author: picked.author,
      identifier: picked.identifier,
    });
    this.notifyStateChange(guildId);
    return picked;
  }

  private async withGuildLock<T>(guildId: string, fn: () => Promise<T>): Promise<T> {
    const prior = this.guildLocks.get(guildId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prior.then(() => next);
    this.guildLocks.set(guildId, tail);

    await prior;
    try {
      return await fn();
    } finally {
      release();
      if (this.guildLocks.get(guildId) === tail) {
        this.guildLocks.delete(guildId);
      }
    }
  }
}

function nextLoopMode(current: LoopMode): LoopMode {
  if (current === "off") return "single";
  if (current === "single") return "playlist";
  return "off";
}

function pruneTimedSessions<T extends { expiresAt: number }>(
  map: Map<string, T>,
  now: number,
  maxEntries: number,
): void {
  for (const [id, entry] of map.entries()) {
    if (entry.expiresAt <= now) {
      map.delete(id);
    }
  }
  while (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}
