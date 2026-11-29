import { SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildSearchResultsEmbed, buildSearchSelectRow } from "../embeds.js";
import type { SlashCommand } from "./index.js";

export const searchCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("search")
    .setDescription("Search YouTube and pick from the top 5 results to play or queue")
    .addStringOption((option) =>
      option
        .setName("query")
        .setDescription("Search terms (e.g. Massive Attack Teardrop)")
        .setRequired(true),
    ),

  async execute(interaction: ChatInputCommandInteraction, music: MusicService): Promise<void> {
    if (!interaction.guildId) {
      await interaction.reply({ content: "This command only works in a server.", ephemeral: true });
      return;
    }

    const query = interaction.options.getString("query", true);
    await interaction.deferReply();

    const result = await music.searchTracks({
      guildId: interaction.guildId,
      query,
      requester: {
        id: interaction.user.id,
        tag: interaction.user.tag,
      },
      limit: 5,
    });

    await interaction.editReply({
      embeds: [buildSearchResultsEmbed(result)],
      components: [buildSearchSelectRow(result)],
    });
  },
};
