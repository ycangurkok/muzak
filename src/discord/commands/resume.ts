import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildPauseEmbed } from "../embeds.js";
import { replyWithPlayerCardSync, type PlayerCardManager } from "../playerCardManager.js";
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

    await interaction.deferReply();

    const result = await music.resume({
      guildId,
      voiceChannelId,
    });

    const queue = music.getQueue(guildId);
    await replyWithPlayerCardSync({
      cards,
      guildId,
      track: result.track,
      paused: false,
      loopMode: queue.loopMode,
      actionNote: `Resumed by ${interaction.user.tag}`,
      sendReply: (components) =>
        interaction.editReply({
          embeds: [buildPauseEmbed(result)],
          components,
        }),
    });
  },
};
