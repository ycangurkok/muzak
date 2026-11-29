import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildPauseEmbed, buildPlayerControlsRow } from "../embeds.js";
import type { SlashCommand } from "./index.js";

export const resumeCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("resume")
    .setDescription("Resume paused playback"),

  async execute(interaction: ChatInputCommandInteraction, music: MusicService): Promise<void> {
    if (!interaction.guildId) {
      await interaction.reply({ content: "This command only works in a server.", ephemeral: true });
      return;
    }

    const member = interaction.member as GuildMember | null;
    const voiceChannelId = member?.voice?.channelId ?? null;

    await interaction.deferReply();

    const result = await music.resume({
      guildId: interaction.guildId,
      voiceChannelId,
    });

    const queue = music.getQueue(interaction.guildId);
    await interaction.editReply({
      embeds: [buildPauseEmbed(result)],
      components: [buildPlayerControlsRow(false, queue.loopMode)],
    });
  },
};
