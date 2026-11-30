import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildPlayerControlsRow, buildPrevEmbed } from "../embeds.js";
import { toCardMessageHandle, type PlayerCardManager } from "../playerCardManager.js";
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

    const runPrev = async (
      scope?: {
        hasActiveCard: () => boolean;
        register: (handle: ReturnType<typeof toCardMessageHandle>, track: any) => Promise<void>;
        sync: (actionNote?: string | null) => Promise<void>;
      },
    ) => {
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
          await scope.sync(`Previous by ${interaction.user.tag}`);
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
