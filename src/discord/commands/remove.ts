import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildRemoveEmbed } from "../embeds.js";
import type { PlayerCardManager } from "../playerCardManager.js";
import type { SlashCommand } from "./index.js";

export const removeCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("remove")
    .setDescription("Remove a song from the upcoming queue by its position number")
    .addIntegerOption((option) =>
      option
        .setName("position")
        .setDescription("Queue position (1-based, see /queue)")
        .setMinValue(1)
        .setRequired(true),
    ),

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
    const position = interaction.options.getInteger("position", true);

    await interaction.deferReply({ ephemeral: true });

    const result = await music.remove({
      guildId,
      voiceChannelId,
      position,
    });

    await interaction.editReply({
      embeds: [buildRemoveEmbed(result)],
    });

    await cards?.syncActiveCard(guildId, {
      actionNote: `Removed #${position} by ${interaction.user.tag}`,
      channelId: interaction.channelId,
      ensureIfMissing: true,
    });
  },
};
