import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildClearEmbed } from "../embeds.js";
import type { SlashCommand } from "./index.js";

export const clearCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("clear")
    .setDescription("Stop playback and clear all songs from the queue"),

  async execute(interaction: ChatInputCommandInteraction, music: MusicService): Promise<void> {
    if (!interaction.guildId) {
      await interaction.reply({ content: "This command only works in a server.", ephemeral: true });
      return;
    }

    const member = interaction.member as GuildMember | null;
    const voiceChannelId = member?.voice?.channelId ?? null;

    await interaction.deferReply();

    const result = await music.clear({
      guildId: interaction.guildId,
      voiceChannelId,
    });

    await interaction.editReply({
      embeds: [buildClearEmbed(result)],
    });
  },
};
