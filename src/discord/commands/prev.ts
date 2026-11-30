import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildPlayerControlsRow, buildPrevEmbed } from "../embeds.js";
import {
  toCardMessageHandle,
  type PlayerCardCommandScope,
  type PlayerCardManager,
} from "../playerCardManager.js";
import type { SlashCommand } from "./index.js";

export const prevCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("prev")
    .setDescription("Go back to the previous song in the queue"),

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

    const runPrev = async (scope?: PlayerCardCommandScope) => {
      const result = await music.prev({
        guildId,
        voiceChannelId,
      });

      const queue = music.getQueue(guildId);
      const hasCard = scope?.hasActiveCard() ?? false;
      const replyMsg = await interaction.editReply({
        embeds: [buildPrevEmbed(result)],
        components: hasCard ? [] : [buildPlayerControlsRow(false, queue.loopMode)],
      });

      if (scope) {
        if (hasCard) {
          await scope.sync({
            actionNote: `Previous by ${interaction.user.tag}`,
            positionMsOverride: 0,
            floatIfBuried: true,
            forceFloat: true,
            channelId: interaction.channelId,
          });
        } else {
          await scope.register(toCardMessageHandle(replyMsg), result.track);
        }
      }
    };

    if (cards) {
      await cards.runCommand(guildId, (scope) => runPrev(scope));
    } else {
      await runPrev();
    }
  },
};
