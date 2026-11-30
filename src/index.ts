import { Client, Events, GatewayIntentBits } from "discord.js";
import type { VoicePacket } from "lavalink-client";
import { loadConfig } from "./config.js";
import { MuzakDatabase } from "./db/database.js";
import { HistoryRepository } from "./db/historyRepository.js";
import { AutoLeaveManager } from "./discord/autoLeaveManager.js";
import { registerSlashCommands } from "./discord/commands/index.js";
import { handleInteraction } from "./discord/interactions.js";
import { PlayerCardManager, toCardMessageHandle } from "./discord/playerCardManager.js";
import { handlePrefixMessage } from "./discord/prefixCommands.js";
import { PresenceManager } from "./discord/presenceManager.js";
import {
  LavalinkPlayerManagerAdapter,
  lavalinkTrackToMusicTrack,
} from "./music/lavalinkAdapter.js";
import { MusicService } from "./music/musicService.js";
import { PotTokenManager } from "./music/potTokenManager.js";
import { TrackCache } from "./music/trackCache.js";
import { createLogger } from "./utils/logger.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config.logLevel);

  const database = new MuzakDatabase(config.databasePath);
  const historyRepo = new HistoryRepository(database.db);
  const trackCache = new TrackCache(config.trackCacheTtlMs, config.trackCacheMaxEntries);

  const intents: GatewayIntentBits[] = [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates,
  ];

  if (config.prefixCommandsEnabled) {
    intents.push(GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent);
  }

  const client = new Client({ intents });
  const lavalinkAdapter = new LavalinkPlayerManagerAdapter(client, config, logger);

  let potTokenManager: PotTokenManager | null = null;
  if (config.potProvider.url) {
    const lavalinkBaseUrl = `${config.lavalink.secure ? "https" : "http"}://${config.lavalink.host}:${config.lavalink.port}`;
    potTokenManager = new PotTokenManager({
      potProviderUrl: config.potProvider.url,
      lavalinkBaseUrl,
      lavalinkPassword: config.lavalink.password,
      refreshIntervalMs: config.potProvider.refreshIntervalMs,
      logger,
    });
    lavalinkAdapter.manager.nodeManager.on("connect", () => {
      void potTokenManager?.refreshNow(false);
    });
  }

  let musicService: MusicService | null = null;

  const presenceManager = new PresenceManager({
    setBotPresence: (data) => {
      client.user?.setPresence(data);
    },
    getPlayers: () =>
      lavalinkAdapter.getAllPlayers().map((player) => ({
        guildId: player.guildId,
        currentTrack: player.currentTrack,
        playing: player.playing,
        paused: player.paused,
        upcomingCount: player.upcomingTracks.length,
        loopMode: player.loopMode,
        autoplay: musicService?.isAutoplayEnabled(player.guildId) ?? false,
      })),
    formatOptions: {
      prefixCommandsEnabled: config.prefixCommandsEnabled,
      commandPrefix: config.commandPrefix,
    },
    logger,
  });

  let autoLeaveManager: AutoLeaveManager | null = null;

  musicService = new MusicService({
    players: lavalinkAdapter,
    history: historyRepo,
    trackCache,
    logger,
    spotifyLavaSrcEnabled: config.spotify.lavaSrcEnabled,
    onPlaybackStateChange: (guildId) => {
      presenceManager.scheduleSync();
      autoLeaveManager?.evaluateGuild(guildId);
    },
  });

  lavalinkAdapter.setAutoplayHandler(async (guildId, lastPlayedTrack) => {
    await musicService!.handleAutoplay(guildId, lastPlayedTrack);
  });

  const playerCardManager = new PlayerCardManager({
    getChannel: async (channelId) => {
      const ch =
        client.channels.cache.get(channelId) ??
        (await client.channels.fetch(channelId).catch(() => null));
      if (ch && "send" in ch && typeof ch.send === "function") {
        return {
          lastMessageId: "lastMessageId" in ch ? ch.lastMessageId : null,
          send: async (payload) => {
            const msg = await ch.send(payload);
            return toCardMessageHandle(msg)!;
          },
        };
      }
      return null;
    },
    getQueue: (guildId) => musicService!.getQueue(guildId),
    logger,
  });

  autoLeaveManager = new AutoLeaveManager({
    emptyChannelDisconnectMs: config.emptyChannelDisconnectMs,
    idleDisconnectMs: config.idleDisconnectMs,
    getPlayerSnapshot: (guildId) => {
      const player = lavalinkAdapter.getPlayer(guildId);
      if (!player) return null;
      return {
        guildId: player.guildId,
        connected: player.connected,
        voiceChannelId: player.voiceChannelId,
        playing: player.playing,
        paused: player.paused,
        hasCurrentTrack: player.currentTrack !== null,
        upcomingCount: player.upcomingTracks.length,
      };
    },
    getHumanListenerCount: (guildId, voiceChannelId) => {
      const guild = client.guilds.cache.get(guildId);
      if (!guild) return null;
      let count = 0;
      for (const vs of guild.voiceStates.cache.values()) {
        if (vs.channelId !== voiceChannelId) continue;
        if (vs.id === client.user?.id) continue;
        if (vs.member?.user?.bot) continue;
        count++;
      }
      return count;
    },
    disconnectGuild: async (guildId, reason) => {
      const player = lavalinkAdapter.getPlayer(guildId);
      if (!player) return;
      const description =
        reason === "empty_channel"
          ? "Everyone left the voice channel."
          : "Disconnected due to inactivity.";
      await playerCardManager.onPlayerEnded(guildId, "Auto-Disconnected", description);
      await player.destroy();
      presenceManager.scheduleSync();
    },
    logger,
  });

  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    const guildId = newState.guild?.id ?? oldState.guild?.id;
    if (guildId) {
      autoLeaveManager?.evaluateGuild(guildId);
    }
  });

  // Forward raw voice gateway events to Lavalink (required for voice connection handshake)
  client.on(Events.Raw, (packet: { t?: string | null; op?: number }) => {
    if (packet?.t && packet.t !== "PRESENCE_UPDATE") {
      logger.debug("Gateway dispatch", { event: packet.t });
    }
    void lavalinkAdapter.manager.sendRawData(packet as VoicePacket);
  });

  // Persist every played track into SQLite history and keep live player card in sync
  lavalinkAdapter.manager.on("trackStart", (player, track) => {
    if (!track) return;
    const normalized = lavalinkTrackToMusicTrack(track);
    musicService!.recordTrackStarted(player.guildId, normalized);
    presenceManager.scheduleSync();
    autoLeaveManager?.evaluateGuild(player.guildId);
    void playerCardManager.onTrackStart(player.guildId, normalized, player.textChannelId ?? null);
    logger.debug("Track started", {
      guildId: player.guildId,
      title: normalized.title,
      requester: normalized.requester.tag,
    });
  });

  lavalinkAdapter.manager.on("trackEnd", () => {
    presenceManager.scheduleSync();
  });

  lavalinkAdapter.manager.on("queueEnd", (player) => {
    presenceManager.scheduleSync();
    autoLeaveManager?.evaluateGuild(player.guildId);
    void playerCardManager.onQueueEnd(player.guildId);
  });

  lavalinkAdapter.manager.on("playerClientUpdate", (player) => {
    presenceManager.scheduleSync();
    autoLeaveManager?.evaluateGuild(player.guildId);
  });

  lavalinkAdapter.manager.on("playerDisconnect", (player) => {
    presenceManager.scheduleSync();
    musicService!.clearAutoplay(player.guildId);
    autoLeaveManager?.clearGuild(player.guildId);
    void playerCardManager.onPlayerEnded(
      player.guildId,
      "Disconnected",
      "Disconnected from the voice channel.",
    );
  });

  lavalinkAdapter.manager.on("playerDestroy", (player) => {
    presenceManager.scheduleSync();
    musicService!.clearAutoplay(player.guildId);
    autoLeaveManager?.clearGuild(player.guildId);
    void playerCardManager.onPlayerEnded(
      player.guildId,
      "Playback Ended",
      "Player session ended.",
    );
  });

  lavalinkAdapter.manager.on("trackError", (player, track, payload) => {
    logger.error("Track playback error", {
      guildId: player.guildId,
      title: track?.info?.title ?? "unknown",
      message: payload.exception?.message ?? "unknown",
    });
  });

  lavalinkAdapter.manager.on("trackStuck", (player, track, payload) => {
    logger.warn("Track stuck", {
      guildId: player.guildId,
      title: track?.info?.title ?? "unknown",
      thresholdMs: payload.thresholdMs,
    });
  });

  client.on(Events.Debug, (info) => {
    logger.debug("Discord debug", { info });
  });

  client.on(Events.Error, (error) => {
    logger.error("Discord client error", { error: error.message });
  });

  client.on(Events.Warn, (warning) => {
    logger.warn("Discord client warning", { warning });
  });

  client.on(Events.ShardError, (error, shardId) => {
    logger.error("Discord shard error", { shardId, error: error.message });
  });

  client.on(Events.ShardDisconnect, (event, shardId) => {
    logger.warn("Discord shard disconnected", { shardId, code: event.code, reason: event.reason });
  });

  client.on(Events.ShardReconnecting, (shardId) => {
    logger.warn("Discord shard reconnecting", { shardId });
  });

  client.on(Events.ShardResume, (shardId, replayedEvents) => {
    logger.info("Discord shard resumed", { shardId, replayedEvents });
  });

  client.on(Events.InteractionCreate, (interaction) => {
    void handleInteraction(interaction, musicService!, logger, playerCardManager);
  });

  if (config.prefixCommandsEnabled) {
    client.on(Events.MessageCreate, (message) => {
      void handlePrefixMessage(
        message,
        config.commandPrefix,
        musicService!,
        logger,
        playerCardManager,
      );
    });
  }

  client.once(Events.ClientReady, async (readyClient) => {
    logger.info("Discord client ready", {
      user: readyClient.user.tag,
      guilds: readyClient.guilds.cache.size,
      prefixCommandsEnabled: config.prefixCommandsEnabled,
    });

    await lavalinkAdapter.manager.init({
      id: readyClient.user.id,
      username: readyClient.user.username,
    });

    presenceManager.syncNow();
    await registerSlashCommands(config, logger);
  });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info("Shutting down Muzak", { signal });
    try {
      potTokenManager?.dispose();
      presenceManager.dispose();
      autoLeaveManager?.dispose();
      await client.destroy();
      database.close();
    } catch (error) {
      logger.error("Error during shutdown", {
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      process.exit(0);
    }
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await client.login(config.discordToken);
}

main().catch((error) => {
  console.error("Fatal startup error:", error);
  process.exit(1);
});
