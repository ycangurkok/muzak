import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildPauseEmbed } from "../embeds.js";
import type { PlayerCardManager } from "../playerCardManager.js";
import type { SlashCommand } from "./index.js";

export const pauseCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("pause")
    .setDescription("Pause the currently playing song"),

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

    const result = await music.pause({
      guildId,
      voiceChannelId,
    });

    await interaction.editReply({
      embeds: [buildPauseEmbed(result)],
    });

    await cards?.syncActiveCard(guildId, {
      actionNote: `Paused by ${interaction.user.tag}`,
      channelId: interaction.channelId,
      ensureIfMissing: true,
    });
  },
};
