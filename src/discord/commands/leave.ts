import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildInfoEmbed } from "../embeds.js";
import type { SlashCommand } from "./index.js";

export const leaveCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("leave")
    .setDescription("Disconnect the bot from the voice channel and clear the queue"),

  async execute(interaction: ChatInputCommandInteraction, music: MusicService): Promise<void> {
    if (!interaction.guildId) {
      await interaction.reply({ content: "This command only works in a server.", ephemeral: true });
      return;
    }

    const member = interaction.member as GuildMember | null;
    const voiceChannelId = member?.voice?.channelId ?? null;

    await interaction.deferReply();

    await music.leave({
      guildId: interaction.guildId,
      voiceChannelId,
    });

    await interaction.editReply({
      embeds: [buildInfoEmbed("Disconnected from the voice channel.")],
    });
  },
};
