import {
  LavalinkManager,
  TrackSymbol,
  UnresolvedTrackSymbol,
  type LavalinkTrack,
  type Player,
  type RepeatMode,
  type SearchPlatform,
  type SearchResult,
  type Track,
  type UnresolvedSearchResult,
  type UnresolvedTrack,
} from "lavalink-client";
import type { Client } from "discord.js";
import type { AppConfig } from "../config.js";
import type { Logger } from "../utils/logger.js";
import type {
  CreatePlayerParams,
  GuildPlayerAdapter,
  LoopMode,
  MusicTrack,
  PlayerManagerAdapter,
  SearchLoadType,
  TrackRequesterInfo,
  TrackSearchResult,
} from "../types/music.js";
import {
  resolveSpotifyTrackWithSearch,
  type SpotifyTrackMeta,
  type TrackSearchFn,
} from "./spotify.js";

function repeatModeToLoopMode(mode: RepeatMode): LoopMode {
  if (mode === "track") return "single";
  if (mode === "queue") return "playlist";
  return "off";
}

function loopModeToRepeatMode(mode: LoopMode): RepeatMode {
  if (mode === "single") return "track";
  if (mode === "playlist") return "queue";
  return "off";
}

const DEFAULT_REQUESTER: TrackRequesterInfo = {
  id: "unknown",
  tag: "Unknown",
};

function extractRequester(raw: unknown): TrackRequesterInfo {
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.id === "string" && typeof obj.tag === "string") {
      return { id: obj.id, tag: obj.tag };
    }
    if (typeof obj.id === "string" && typeof obj.username === "string") {
      return { id: obj.id, tag: obj.username };
    }
  }
  return DEFAULT_REQUESTER;
}

export function lavalinkTrackToMusicTrack(track: Track | UnresolvedTrack): MusicTrack {
  return {
    encoded: track.encoded ?? "",
    identifier: track.info.identifier ?? "",
    title: track.info.title ?? "Unknown Title",
    author: track.info.author ?? "Unknown Artist",
    uri: track.info.uri ?? track.pluginInfo?.url ?? "",
    durationMs: track.info.duration ?? 0,
    artworkUrl: track.info.artworkUrl ?? null,
    isStream: Boolean(track.info.isStream),
    isSeekable: track.info.isSeekable ?? true,
    sourceName: String(track.info.sourceName ?? "youtube"),
    requester: extractRequester(track.requester),
    raw: track,
  };
}

export function toLavalinkTrack(
  manager: Pick<LavalinkManager, "utils">,
  track: MusicTrack,
): Track | UnresolvedTrack {
  if (
    track.encoded &&
    track.raw &&
    (manager.utils.isTrack(track.raw as Track) ||
      manager.utils.isUnresolvedTrack(track.raw as UnresolvedTrack))
  ) {
    const existing = track.raw as Track | UnresolvedTrack;
    existing.requester = track.requester;
    return existing;
  }

  if (!track.encoded) {
    const unresolved = manager.utils.buildUnresolvedTrack(
      {
        title: track.title,
        author: track.author,
        duration: track.durationMs || undefined,
        artworkUrl: track.artworkUrl ?? undefined,
        sourceName: "ytmsearch" as LavalinkTrack["info"]["sourceName"],
      },
      track.requester,
    );
    if (track.uri) {
      unresolved.pluginInfo = {
        ...unresolved.pluginInfo,
        url: track.uri,
      };
    }

    const targetMeta: SpotifyTrackMeta = {
      identifier: track.identifier,
      title: track.title,
      author: track.author,
      durationMs: track.durationMs,
      uri: track.uri,
      artworkUrl: track.artworkUrl,
    };
    const requester = { ...track.requester };

    unresolved.resolve = async (player: Player): Promise<void> => {
      const searchFn: TrackSearchFn = async (query, req, source) => {
        const res = await player.search(
          source ? { query, source: source as SearchPlatform } : { query },
          req,
          false,
        );
        return {
          loadType: res.loadType as SearchLoadType,
          tracks: res.tracks.map(lavalinkTrackToMusicTrack),
          playlistName: res.playlist?.name ?? null,
          exceptionMessage: res.exception?.message ?? null,
        };
      };

      const matched = await resolveSpotifyTrackWithSearch(searchFn, targetMeta, requester);
      if (!matched) {
        throw new Error(
          `No matching YouTube track found for "${targetMeta.title}" by ${targetMeta.author}`,
        );
      }

      const resolvedTrack = toLavalinkTrack(player.LavalinkManager ?? manager, matched) as Track;
      for (const prop of Object.getOwnPropertyNames(unresolved)) {
        delete (unresolved as unknown as Record<string, unknown>)[prop];
      }
      delete (unresolved as unknown as Record<symbol, unknown>)[UnresolvedTrackSymbol];
      Object.defineProperty(unresolved, TrackSymbol, {
        configurable: true,
        value: true,
      });
      Object.assign(unresolved, resolvedTrack);
    };

    return unresolved;
  }

  const rawPayload: LavalinkTrack = {
    encoded: track.encoded,
    info: {
      identifier: track.identifier,
      isSeekable: track.isSeekable,
      author: track.author,
      length: track.durationMs,
      isStream: track.isStream,
      title: track.title,
      uri: track.uri,
      artworkUrl: track.artworkUrl,
      isrc: null,
      sourceName: track.sourceName as LavalinkTrack["info"]["sourceName"],
    },
    pluginInfo: {},
  };

  return manager.utils.buildTrack(rawPayload, track.requester);
}

function toSearchPlatformQuery(query: string, source?: string) {
  return source ? { query, source: source as SearchPlatform } : { query };
}

function normalizeLavalinkSearchResult(res: SearchResult | UnresolvedSearchResult): TrackSearchResult {
  return {
    loadType: res.loadType as SearchLoadType,
    tracks: res.tracks.map(lavalinkTrackToMusicTrack),
    playlistName: res.playlist?.name ?? null,
    exceptionMessage: res.exception?.message ?? null,
  };
}

class LavalinkGuildPlayerAdapter implements GuildPlayerAdapter {
  constructor(
    private readonly manager: LavalinkManager,
    private readonly player: Player,
  ) {}

  get guildId(): string {
    return this.player.guildId;
  }

  get voiceChannelId(): string | null {
    return this.player.voiceChannelId;
  }

  get textChannelId(): string | null {
    return this.player.textChannelId;
  }

  get connected(): boolean {
    return Boolean(this.player.connected);
  }

  get playing(): boolean {
    return this.player.playing;
  }

  get paused(): boolean {
    return this.player.paused;
  }

  get positionMs(): number {
    return this.player.position;
  }

  get loopMode(): LoopMode {
    return repeatModeToLoopMode(this.player.repeatMode);
  }

  get currentTrack(): MusicTrack | null {
    return this.player.queue.current ? lavalinkTrackToMusicTrack(this.player.queue.current) : null;
  }

  get upcomingTracks(): readonly MusicTrack[] {
    return this.player.queue.tracks.map(lavalinkTrackToMusicTrack);
  }

  get previousTracks(): readonly MusicTrack[] {
    return this.player.queue.previous.map(lavalinkTrackToMusicTrack);
  }

  async connect(): Promise<void> {
    await this.player.connect();
  }

  async setVoiceChannel(voiceChannelId: string): Promise<void> {
    if (this.player.voiceChannelId === voiceChannelId) {
      if (!this.player.connected) {
        await this.player.connect();
      }
      return;
    }
    await this.player.changeVoiceState({
      voiceChannelId,
      selfDeaf: true,
      selfMute: false,
    });
  }

  setTextChannel(textChannelId: string): void {
    this.player.textChannelId = textChannelId;
  }

  async search(
    query: string,
    requester: TrackRequesterInfo,
    source?: string,
  ): Promise<TrackSearchResult> {
    const res = await this.player.search(toSearchPlatformQuery(query, source), requester, false);
    return normalizeLavalinkSearchResult(res);
  }

  async enqueue(tracks: MusicTrack | MusicTrack[], index?: number): Promise<void> {
    const list = Array.isArray(tracks) ? tracks : [tracks];
    const nativeTracks = list.map((t) => toLavalinkTrack(this.manager, t));
    await this.player.queue.add(nativeTracks, index);
  }

  async removeAt(index: number): Promise<MusicTrack | null> {
    const spliced = await this.player.queue.splice(index, 1);
    const removed = Array.isArray(spliced) ? spliced[0] : spliced;
    return removed ? lavalinkTrackToMusicTrack(removed) : null;
  }

  async move(fromIndex: number, toIndex: number): Promise<MusicTrack | null> {
    const spliced = await this.player.queue.splice(fromIndex, 1);
    const moved = Array.isArray(spliced) ? spliced[0] : spliced;
    if (!moved) return null;
    await this.player.queue.splice(toIndex, 0, moved);
    return lavalinkTrackToMusicTrack(moved);
  }

  async jumpTo(index: number): Promise<void> {
    await this.player.skip(index + 1, false);
  }

  async playNext(): Promise<void> {
    await this.player.play({ paused: false });
  }

  async playTrackNow(track: MusicTrack): Promise<void> {
    const nativeTrack = toLavalinkTrack(this.manager, track);
    await this.player.play({
      clientTrack: nativeTrack,
      noReplace: false,
      paused: false,
    });
  }

  async skip(): Promise<void> {
    await this.player.skip(0, false);
  }

  async shiftPrevious(): Promise<MusicTrack | null> {
    const prev = await this.player.queue.shiftPrevious();
    return prev ? lavalinkTrackToMusicTrack(prev) : null;
  }

  async pause(): Promise<void> {
    await this.player.pause();
  }

  async resume(): Promise<void> {
    await this.player.resume();
  }

  async seek(positionMs: number): Promise<void> {
    await this.player.seek(positionMs);
  }

  async setLoopMode(mode: LoopMode): Promise<void> {
    await this.player.setRepeatMode(loopModeToRepeatMode(mode));
  }

  async shuffle(): Promise<number> {
    return await this.player.queue.shuffle();
  }

  async stopAndClear(): Promise<void> {
    if (this.player.repeatMode !== "off") {
      await this.player.setRepeatMode("off");
    }
    await this.player.stopPlaying(true, false);
  }

  async destroy(): Promise<void> {
    await this.player.destroy("User requested disconnect", true);
  }
}

export class LavalinkPlayerManagerAdapter implements PlayerManagerAdapter {
  readonly manager: LavalinkManager;
  private autoplayHandler: ((guildId: string, lastPlayedTrack: MusicTrack | null) => Promise<void>) | null = null;

  constructor(
    private readonly client: Client,
    private readonly config: AppConfig,
    private readonly logger: Logger,
  ) {
    this.manager = new LavalinkManager({
      nodes: [
        {
          id: "main",
          host: config.lavalink.host,
          port: config.lavalink.port,
          authorization: config.lavalink.password,
          secure: config.lavalink.secure,
          retryAmount: 15,
          retryDelay: 3_000,
        },
      ],
      sendToShard: (guildId, payload) => {
        this.client.guilds.cache.get(guildId)?.shard?.send(payload);
      },
      autoSkip: true,
      client: {
        id: config.discordClientId,
        username: "Muzak",
      },
      playerOptions: {
        defaultSearchPlatform: "ytsearch",
        clientBasedPositionUpdateInterval: 150,
        volumeDecrementer: 1,
        minAutoPlayMs: 1_000,
        onDisconnect: {
          autoReconnect: false,
          destroyPlayer: true,
        },
        onEmptyQueue: {
          autoPlayFunction: async (player, lastPlayedTrack) => {
            if (!this.autoplayHandler) return;
            const normalized = lastPlayedTrack
              ? lavalinkTrackToMusicTrack(lastPlayedTrack)
              : null;
            await this.autoplayHandler(player.guildId, normalized);
          },
        },
      },
      queueOptions: {
        maxPreviousTracks: 50,
      },
    });

    this.attachNodeLogging();
  }

  setAutoplayHandler(
    handler: (guildId: string, lastPlayedTrack: MusicTrack | null) => Promise<void>,
  ): void {
    this.autoplayHandler = handler;
  }

  private attachNodeLogging(): void {
    this.manager.nodeManager.on("connect", (node) => {
      this.logger.info("Connected to Lavalink node", { nodeId: node.id });
    });

    this.manager.nodeManager.on("reconnecting", (node) => {
      this.logger.warn("Reconnecting to Lavalink node", { nodeId: node.id });
    });

    this.manager.nodeManager.on("disconnect", (node, reason) => {
      this.logger.warn("Disconnected from Lavalink node", {
        nodeId: node.id,
        code: reason.code,
        reason: reason.reason,
      });
      // Destroy players bound to the disconnected node so they perform a fresh voice
      // handshake after Lavalink restarts instead of sending tracks without voice state.
      for (const player of this.manager.players.values()) {
        if (player.node.id === node.id) {
          void player.destroy("Lavalink node disconnected", true).catch(() => undefined);
        }
      }
    });

    this.manager.nodeManager.on("error", (node, error) => {
      this.logger.error("Lavalink node error", {
        nodeId: node.id,
        error: error.message,
      });
    });
  }

  hasUsableNode(): boolean {
    return this.manager.useable;
  }

  getPlayer(guildId: string): GuildPlayerAdapter | undefined {
    const player = this.manager.getPlayer(guildId);
    if (!player) return undefined;
    return new LavalinkGuildPlayerAdapter(this.manager, player);
  }

  getAllPlayers(): GuildPlayerAdapter[] {
    return Array.from(
      this.manager.players.values(),
      (player) => new LavalinkGuildPlayerAdapter(this.manager, player),
    );
  }

  async search(
    query: string,
    requester: TrackRequesterInfo,
    source?: string,
  ): Promise<TrackSearchResult> {
    const node =
      this.manager.nodeManager.leastUsedNodes("memory")[0] ??
      Array.from(this.manager.nodeManager.nodes.values()).find((n) => n.connected);
    if (!node) {
      throw new Error("No connected Lavalink nodes available.");
    }

    const res = await node.search(toSearchPlatformQuery(query, source), requester, false);
    return normalizeLavalinkSearchResult(res);
  }

  createPlayer(params: CreatePlayerParams): GuildPlayerAdapter {
    const player = this.manager.createPlayer({
      guildId: params.guildId,
      voiceChannelId: params.voiceChannelId,
      textChannelId: params.textChannelId,
      selfDeaf: true,
      selfMute: false,
      volume: this.config.defaultVolume,
    });
    return new LavalinkGuildPlayerAdapter(this.manager, player);
  }
}
