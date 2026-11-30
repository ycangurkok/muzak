export interface TrackRequesterInfo {
  id: string;
  tag: string;
}

export interface MusicTrack {
  encoded: string;
  identifier: string;
  title: string;
  author: string;
  uri: string;
  durationMs: number;
  artworkUrl: string | null;
  isStream: boolean;
  isSeekable: boolean;
  sourceName: string;
  requester: TrackRequesterInfo;
  /** Optional opaque native track object (e.g. lavalink-client Track) for direct zero-copy playback. */
  raw?: unknown;
}

export type SearchLoadType = "track" | "playlist" | "search" | "empty" | "error";

export type LoopMode = "off" | "single" | "playlist";

export interface TrackSearchResult {
  loadType: SearchLoadType;
  tracks: MusicTrack[];
  playlistName: string | null;
  exceptionMessage: string | null;
}

export interface GuildPlayerAdapter {
  readonly guildId: string;
  readonly voiceChannelId: string | null;
  readonly textChannelId: string | null;
  readonly connected: boolean;
  readonly playing: boolean;
  readonly paused: boolean;
  readonly positionMs: number;
  readonly loopMode: LoopMode;
  readonly currentTrack: MusicTrack | null;
  readonly upcomingTracks: readonly MusicTrack[];
  readonly previousTracks: readonly MusicTrack[];

  connect(): Promise<void>;
  setVoiceChannel(voiceChannelId: string): Promise<void>;
  setTextChannel(textChannelId: string): void;
  search(query: string, requester: TrackRequesterInfo, source?: string): Promise<TrackSearchResult>;
  enqueue(tracks: MusicTrack | MusicTrack[], index?: number): Promise<void>;
  removeAt(index: number): Promise<MusicTrack | null>;
  move(fromIndex: number, toIndex: number): Promise<MusicTrack | null>;
  jumpTo(index: number): Promise<void>;
  playNext(): Promise<void>;
  playTrackNow(track: MusicTrack): Promise<void>;
  skip(): Promise<void>;
  shiftPrevious(): Promise<MusicTrack | null>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  seek(positionMs: number): Promise<void>;
  setLoopMode(mode: LoopMode): Promise<void>;
  shuffle(): Promise<number>;
  stopAndClear(): Promise<void>;
  destroy(): Promise<void>;
}

export interface CreatePlayerParams {
  guildId: string;
  voiceChannelId: string;
  textChannelId: string;
}

export interface PlayerManagerAdapter {
  hasUsableNode(): boolean;
  getPlayer(guildId: string): GuildPlayerAdapter | undefined;
  createPlayer(params: CreatePlayerParams): GuildPlayerAdapter;
  search(query: string, requester: TrackRequesterInfo, source?: string): Promise<TrackSearchResult>;
}

export interface PlayRequest {
  guildId: string;
  voiceChannelId: string | null;
  textChannelId: string;
  query: string;
  requester: TrackRequesterInfo;
  insertNext?: boolean;
}

export interface PlayResult {
  mode: "playing" | "queued" | "playlist";
  track: MusicTrack;
  addedCount: number;
  playlistName: string | null;
  queuePosition: number;
  startedPlayback: boolean;
  cacheHit: boolean;
}

export interface VoiceActionRequest {
  guildId: string;
  voiceChannelId: string | null;
}

export interface SkipResult {
  skippedTrack: MusicTrack;
  nextTrack: MusicTrack | null;
}

export interface PrevResult {
  track: MusicTrack;
  requeuedCurrent: MusicTrack | null;
  fromDatabaseHistory: boolean;
}

export interface QueueSnapshot {
  current: MusicTrack | null;
  upcoming: MusicTrack[];
  previous: MusicTrack[];
  playing: boolean;
  paused: boolean;
  loopMode: LoopMode;
  positionMs?: number;
  autoplay?: boolean;
}

export interface LeaveResult {
  voiceChannelId: string | null;
}

export interface ClearResult {
  stoppedTrack: MusicTrack | null;
  clearedCount: number;
}

export interface PauseResult {
  track: MusicTrack;
  paused: boolean;
}

export interface RestartResult {
  track: MusicTrack;
  resumed: boolean;
}

export interface SeekRequest extends VoiceActionRequest {
  timestamp: string;
}

export interface SeekResult {
  track: MusicTrack;
  positionMs: number;
}

export interface HistoryQuery {
  guildId: string;
  requesterId?: string;
  limit?: number;
}

export interface HistoryEntry {
  id: number;
  track: MusicTrack;
  playedAt: number;
}

export interface PlayFromHistoryRequest {
  guildId: string;
  voiceChannelId: string | null;
  textChannelId: string;
  historyId: number;
  requester: TrackRequesterInfo;
}

export interface SearchTracksRequest {
  guildId: string;
  query: string;
  requester: TrackRequesterInfo;
  limit?: number;
}

export interface SearchTracksResult {
  searchId: string;
  query: string;
  tracks: MusicTrack[];
}

export interface PlayFromSearchRequest {
  guildId: string;
  voiceChannelId: string | null;
  textChannelId: string;
  searchId: string;
  index: number;
  requester: TrackRequesterInfo;
}

export interface LoopRequest extends VoiceActionRequest {
  mode?: LoopMode;
}

export interface LoopResult {
  mode: LoopMode;
  previousMode: LoopMode;
  currentTrack: MusicTrack | null;
}

export interface AutoplayRequest extends VoiceActionRequest {
  enabled?: boolean;
}

export interface AutoplayResult {
  enabled: boolean;
  previousEnabled: boolean;
  currentTrack: MusicTrack | null;
}

export interface ShuffleResult {
  shuffledCount: number;
  nextTrack: MusicTrack;
}

export interface RemoveRequest extends VoiceActionRequest {
  position: number;
}

export interface RemoveResult {
  removedTrack: MusicTrack;
  position: number;
  remainingCount: number;
}

export interface MoveRequest extends VoiceActionRequest {
  from: number;
  to: number;
}

export interface MoveResult {
  track: MusicTrack;
  from: number;
  to: number;
}

export interface JumpRequest extends VoiceActionRequest {
  position: number;
}

export interface JumpResult {
  targetTrack: MusicTrack;
  skippedCount: number;
  position: number;
}

export interface AutocompleteChoice {
  name: string;
  value: string;
}

export interface LyricsRequest {
  guildId: string;
  query?: string;
}

export interface LyricsResult {
  trackName: string;
  artistName: string;
  albumName: string | null;
  lyrics: string;
  instrumental: boolean;
  source: "lrclib";
  /** Present when fetched for the currently playing track */
  sourceTrack: MusicTrack | null;
}

export interface LyricsSessionResult {
  lyricsId: string;
  result: LyricsResult;
}

export type MusicErrorCode =
  | "NOT_IN_VOICE"
  | "DIFFERENT_VOICE_CHANNEL"
  | "NO_PLAYER"
  | "NOTHING_PLAYING"
  | "ALREADY_PAUSED"
  | "NOT_PAUSED"
  | "TRACK_NOT_SEEKABLE"
  | "INVALID_TIMESTAMP"
  | "TIMESTAMP_OUT_OF_RANGE"
  | "NO_PREVIOUS_TRACK"
  | "QUEUE_TOO_SHORT"
  | "INVALID_POSITION"
  | "HISTORY_NOT_FOUND"
  | "SEARCH_EXPIRED"
  | "LYRICS_NOT_FOUND"
  | "LYRICS_EXPIRED"
  | "INVALID_QUERY"
  | "NO_RESULTS"
  | "SEARCH_FAILED"
  | "NO_LAVALINK_NODES";

export class MusicError extends Error {
  readonly code: MusicErrorCode;

  constructor(code: MusicErrorCode, message: string) {
    super(message);
    this.name = "MusicError";
    this.code = code;
  }
}
