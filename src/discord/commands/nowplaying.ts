import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildInfoEmbed, buildNowPlayingEmbed, buildPlayerControlsRow } from "../embeds.js";
import {
  buildPlayerCardRenderKey,
  toCardMessageHandle,
  type PlayerCardManager,
} from "../playerCardManager.js";
import type { SlashCommand } from "./index.js";

export const nowplayingCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("nowplaying")
    .setDescription("Bring the live Now Playing card with progress bar to the bottom of the chat"),

  async execute(
    interaction: ChatInputCommandInteraction,
    music: MusicService,
    cards?: PlayerCardManager,
  ): Promise<void> {
    if (!interaction.guildId) {
      await interaction.reply({ content: "This command only works in a server.", ephemeral: true });
      return;
    }

    const guildId = interaction.guildId;
    const queue = music.getQueue(guildId);
    if (!queue.current) {
      await interaction.reply({
        embeds: [buildInfoEmbed("Nothing is currently playing. Use `/play` to start listening.")],
        ephemeral: true,
      });
      return;
    }

    await interaction.deferReply();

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

    const run = async (
      scope?: {
        register: (
          handle: ReturnType<typeof toCardMessageHandle>,
          track: typeof currentTrack,
          key?: string | null,
        ) => Promise<void>;
      },
    ) => {
      const replyMsg = await interaction.editReply({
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
      await cards.runCommand(guildId, (scope) => run(scope));
    } else {
      await run();
    }
  },
};
