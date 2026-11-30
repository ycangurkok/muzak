import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildPauseEmbed } from "../embeds.js";
import type { PlayerCardManager } from "../playerCardManager.js";
import type { SlashCommand } from "./index.js";

export const resumeCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("resume")
    .setDescription("Resume paused playback"),

  async execute(
    interaction: ChatInputCommandInteraction,
    music: MusicService,
    cards?: PlayerCardManager,
  ): Promise<void> {
    if (!interaction.guildId) {
      await interaction.reply({ content: "This command only works in a server.", ephemeral: true });
      return;
    }

    const guildId = interaction.guildId;
    const member = interaction.member as GuildMember | null;
    const voiceChannelId = member?.voice?.channelId ?? null;

    await interaction.deferReply({ ephemeral: true });

    const result = await music.resume({
      guildId,
      voiceChannelId,
    });

    await interaction.editReply({
      embeds: [buildPauseEmbed(result)],
    });

    await cards?.syncActiveCard(guildId, {
      actionNote: `Resumed by ${interaction.user.tag}`,
      channelId: interaction.channelId,
      ensureIfMissing: true,
    });
  },
};
