import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildPlayerControlsRow, buildPrevEmbed } from "../embeds.js";
import type { SlashCommand } from "./index.js";

export const prevCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("prev")
    .setDescription("Go back to the previous song in the queue"),

  async execute(interaction: ChatInputCommandInteraction, music: MusicService): Promise<void> {
    if (!interaction.guildId) {
      await interaction.reply({ content: "This command only works in a server.", ephemeral: true });
      return;
    }

    const member = interaction.member as GuildMember | null;
    const voiceChannelId = member?.voice?.channelId ?? null;

    await interaction.deferReply();

    const result = await music.prev({
      guildId: interaction.guildId,
      voiceChannelId,
    });

    const queue = music.getQueue(interaction.guildId);
    await interaction.editReply({
      embeds: [buildPrevEmbed(result)],
      components: [buildPlayerControlsRow(false, queue.loopMode)],
    });
  },
};
