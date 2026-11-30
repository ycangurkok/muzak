import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildSeekEmbed, formatDuration } from "../embeds.js";
import type { PlayerCardManager } from "../playerCardManager.js";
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

    await interaction.deferReply({ ephemeral: true });

    const result = await music.seek({
      guildId,
      voiceChannelId,
      timestamp,
    });

    await interaction.editReply({
      embeds: [buildSeekEmbed(result)],
    });

    await cards?.syncActiveCard(guildId, {
      actionNote: `Seeked to ${formatDuration(result.positionMs)} by ${interaction.user.tag}`,
      positionMsOverride: result.positionMs,
      channelId: interaction.channelId,
      ensureIfMissing: true,
    });
  },
};
