import { SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildQueuePage, buildQueuePaginationRow } from "../embeds.js";
import type { SlashCommand } from "./index.js";

export const queueCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("queue")
    .setDescription("Show the current track and upcoming queue")
    .addIntegerOption((option) =>
      option
        .setName("page")
        .setDescription("Queue page number (10 tracks per page)")
        .setMinValue(1)
        .setRequired(false),
    ),

  async execute(interaction: ChatInputCommandInteraction, music: MusicService): Promise<void> {
    if (!interaction.guildId) {
      await interaction.reply({ content: "This command only works in a server.", ephemeral: true });
      return;
    }

    const requestedPage = interaction.options.getInteger("page", false) ?? 1;
    const snapshot = music.getQueue(interaction.guildId);
    const { embed, page, totalPages } = buildQueuePage(snapshot, requestedPage);
    const row = buildQueuePaginationRow(page, totalPages);

    await interaction.reply({
      embeds: [embed],
      components: row ? [row] : [],
    });
  },
};
