import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildMoveEmbed } from "../embeds.js";
import type { PlayerCardManager } from "../playerCardManager.js";
import type { SlashCommand } from "./index.js";

export const moveCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("move")
    .setDescription("Move an upcoming song to a different position in the queue")
    .addIntegerOption((option) =>
      option
        .setName("from")
        .setDescription("Current queue position of the track (1-based)")
        .setMinValue(1)
        .setRequired(true),
    )
    .addIntegerOption((option) =>
      option
        .setName("to")
        .setDescription("Target queue position (1-based)")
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
    const from = interaction.options.getInteger("from", true);
    const to = interaction.options.getInteger("to", true);

    await interaction.deferReply({ ephemeral: true });

    const result = await music.move({
      guildId,
      voiceChannelId,
      from,
      to,
    });

    await interaction.editReply({
      embeds: [buildMoveEmbed(result)],
    });

    await cards?.syncActiveCard(guildId, {
      actionNote: `Moved #${from} -> #${to} by ${interaction.user.tag}`,
      channelId: interaction.channelId,
      ensureIfMissing: true,
    });
  },
};
