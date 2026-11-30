import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildAutoplayEmbed } from "../embeds.js";
import type { PlayerCardManager } from "../playerCardManager.js";
import type { SlashCommand } from "./index.js";

export const autoplayCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("autoplay")
    .setDescription("Toggle radio autoplay mode to queue related tracks automatically when the queue ends")
    .addBooleanOption((option) =>
      option
        .setName("enabled")
        .setDescription("Enable or disable autoplay (omit to toggle)")
        .setRequired(false),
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
    const enabled = interaction.options.getBoolean("enabled", false);

    await interaction.deferReply({ ephemeral: true });

    const result = await music.setAutoplay({
      guildId,
      voiceChannelId,
      enabled: enabled ?? undefined,
    });

    await interaction.editReply({
      embeds: [buildAutoplayEmbed(result)],
    });

    await cards?.syncActiveCard(guildId, {
      actionNote: `Autoplay: ${result.enabled ? "On" : "Off"} (by ${interaction.user.tag})`,
      channelId: interaction.channelId,
      ensureIfMissing: true,
    });
  },
};
