import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildInfoEmbed } from "../embeds.js";
import type { PlayerCardManager } from "../playerCardManager.js";
import type { SlashCommand } from "./index.js";

export const leaveCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("leave")
    .setDescription("Disconnect the bot from the voice channel and clear the queue"),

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

    const runLeave = async (finalizeFn?: (title: string, description: string) => Promise<void>) => {
      await music.leave({
        guildId,
        voiceChannelId,
      });

      await interaction.editReply({
        embeds: [buildInfoEmbed("Disconnected from the voice channel.")],
      });

      if (finalizeFn) {
        await finalizeFn("Disconnected", `Disconnected by ${interaction.user.tag}.`);
      }
    };

    if (cards) {
      await cards.runCommand(guildId, (scope) => runLeave(scope.finalize));
    } else {
      await runLeave();
    }
  },
};
