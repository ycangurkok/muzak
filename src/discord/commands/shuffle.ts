import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildPlayerControlsRow, buildShuffleEmbed } from "../embeds.js";
import type { SlashCommand } from "./index.js";

export const shuffleCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("shuffle")
    .setDescription("Shuffle all upcoming songs in the queue at random"),

  async execute(interaction: ChatInputCommandInteraction, music: MusicService): Promise<void> {
    if (!interaction.guildId) {
      await interaction.reply({ content: "This command only works in a server.", ephemeral: true });
      return;
    }

    const member = interaction.member as GuildMember | null;
    const voiceChannelId = member?.voice?.channelId ?? null;

    await interaction.deferReply();

    const result = await music.shuffle({
      guildId: interaction.guildId,
      voiceChannelId,
    });

    const queue = music.getQueue(interaction.guildId);
    await interaction.editReply({
      embeds: [buildShuffleEmbed(result)],
      components: [buildPlayerControlsRow(queue.paused, queue.loopMode)],
    });
  },
};
