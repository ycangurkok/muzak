import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildSeekEmbed, formatDuration } from "../embeds.js";
import { replyWithPlayerCardSync, type PlayerCardManager } from "../playerCardManager.js";
import type { SlashCommand } from "./index.js";

export const seekCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("seek")
    .setDescription("Seek to an exact timestamp in the current song (MM:SS or HH:MM:SS)")
    .addStringOption((option) =>
      option
        .setName("timestamp")
        .setDescription("Timestamp to seek to (MM:SS, or HH:MM:SS for tracks > 1 hour)")
        .setRequired(true),
    ),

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
    const member = interaction.member as GuildMember | null;
    const voiceChannelId = member?.voice?.channelId ?? null;
    const timestamp = interaction.options.getString("timestamp", true);

    await interaction.deferReply();

    const result = await music.seek({
      guildId,
      voiceChannelId,
      timestamp,
    });

    const queue = music.getQueue(guildId);
    await replyWithPlayerCardSync({
      cards,
      guildId,
      track: result.track,
      paused: queue.paused,
      loopMode: queue.loopMode,
      actionNote: `Seeked to ${formatDuration(result.positionMs)} by ${interaction.user.tag}`,
      sendReply: (components) =>
        interaction.editReply({
          embeds: [buildSeekEmbed(result)],
          components,
        }),
    });
  },
};
