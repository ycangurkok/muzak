import { SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildHistoryEmbed, buildHistorySelectRow } from "../embeds.js";
import type { SlashCommand } from "./index.js";

export const historyCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("history")
    .setDescription("Show recently played songs and pick one to play or queue again")
    .addUserOption((option) =>
      option
        .setName("user")
        .setDescription("Filter history to songs played by a specific user")
        .setRequired(false),
    )
    .addIntegerOption((option) =>
      option
        .setName("limit")
        .setDescription("Number of recent tracks to show (1-25, default 10)")
        .setMinValue(1)
        .setMaxValue(25)
        .setRequired(false),
    ),

  async execute(interaction: ChatInputCommandInteraction, music: MusicService): Promise<void> {
    if (!interaction.guildId) {
      await interaction.reply({ content: "This command only works in a server.", ephemeral: true });
      return;
    }

    const filterUser = interaction.options.getUser("user", false);
    const limit = interaction.options.getInteger("limit", false) ?? 10;

    const entries = music.getHistory({
      guildId: interaction.guildId,
      requesterId: filterUser?.id,
      limit,
    });

    await interaction.reply({
      embeds: [buildHistoryEmbed(entries, filterUser?.tag ?? null)],
      components: entries.length > 0 ? [buildHistorySelectRow(entries)] : [],
    });
  },
};
