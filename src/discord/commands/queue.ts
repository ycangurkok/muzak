import { SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildQueueEmbed } from "../embeds.js";
import type { SlashCommand } from "./index.js";

export const queueCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("queue")
    .setDescription("Show the current track and upcoming queue"),

  async execute(interaction: ChatInputCommandInteraction, music: MusicService): Promise<void> {
    if (!interaction.guildId) {
      await interaction.reply({ content: "This command only works in a server.", ephemeral: true });
      return;
    }

    const snapshot = music.getQueue(interaction.guildId);
    await interaction.reply({
      embeds: [buildQueueEmbed(snapshot)],
    });
  },
};
