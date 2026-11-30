import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildRestartEmbed } from "../embeds.js";
import { replyWithPlayerCardSync, type PlayerCardManager } from "../playerCardManager.js";
import type { SlashCommand } from "./index.js";

export const restartCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("restart")
    .setDescription("Restart the currently playing song from 0:00"),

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

    const result = await music.restart({
      guildId,
      voiceChannelId,
    });

    const queue = music.getQueue(guildId);
    const actionNote = result.resumed
      ? `Restarted & resumed by ${interaction.user.tag}`
      : `Restarted from 0:00 by ${interaction.user.tag}`;
    await replyWithPlayerCardSync({
      cards,
      guildId,
      track: result.track,
      paused: false,
      loopMode: queue.loopMode,
      actionNote,
      sendReply: (components) =>
        interaction.editReply({
          embeds: [buildRestartEmbed(result)],
          components,
        }),
    });
  },
};
