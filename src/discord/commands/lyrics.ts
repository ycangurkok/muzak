import { SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildLyricsPage, buildLyricsPaginationRow } from "../embeds.js";
import type { SlashCommand } from "./index.js";

export const lyricsCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("lyrics")
    .setDescription("Fetch lyrics for the currently playing track or a search query")
    .addStringOption((option) =>
      option
        .setName("query")
        .setDescription("Song title or artist to search (defaults to currently playing track)")
        .setRequired(false),
    ),

  async execute(interaction: ChatInputCommandInteraction, music: MusicService): Promise<void> {
    if (!interaction.guildId) {
      await interaction.reply({ content: "This command only works in a server.", ephemeral: true });
      return;
    }

    const query = interaction.options.getString("query", false) ?? undefined;
    await interaction.deferReply({ ephemeral: true });

    const session = await music.getLyrics({
      guildId: interaction.guildId,
      query,
    });

    const { embed, page, totalPages } = buildLyricsPage(session.result, 1);
    const row = buildLyricsPaginationRow(session.lyricsId, page, totalPages);

    await interaction.editReply({
      embeds: [embed],
      components: row ? [row] : [],
    });
  },
};
