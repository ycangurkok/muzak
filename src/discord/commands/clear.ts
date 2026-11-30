import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildClearEmbed } from "../embeds.js";
import type { PlayerCardManager } from "../playerCardManager.js";
import type { SlashCommand } from "./index.js";

export const clearCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("clear")
    .setDescription("Stop playback and clear all songs from the queue"),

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

    const runClear = async (
      finalizeFn?: (title: string, description: string, lastTrack?: any) => Promise<void>,
    ) => {
      const result = await music.clear({
        guildId,
        voiceChannelId,
      });

      await interaction.editReply({
        embeds: [buildClearEmbed(result)],
      });

      if (finalizeFn) {
        await finalizeFn(
          "Queue Cleared",
          `Stopped & cleared by ${interaction.user.tag}.`,
          result.stoppedTrack,
        );
      }
    };

    if (cards) {
      await cards.runCommand(guildId, (scope) => runClear(scope.finalize));
    } else {
      await runClear();
    }
  },
};
