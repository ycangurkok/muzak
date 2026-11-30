import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildPlayerControlsRow, buildSkipEmbed } from "../embeds.js";
import { toCardMessageHandle, type PlayerCardManager } from "../playerCardManager.js";
import type { SlashCommand } from "./index.js";

export const skipCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("skip")
    .setDescription("Skip the current song and start the next one in the queue"),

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

    const runSkip = async (
      scope?: {
        hasActiveCard: () => boolean;
        register: (handle: ReturnType<typeof toCardMessageHandle>, track: any) => Promise<void>;
        sync: (actionNote?: string | null) => Promise<void>;
        finalize: (title: string, description: string, lastTrack?: any) => Promise<void>;
      },
    ) => {
      const result = await music.skip({
        guildId,
        voiceChannelId,
      });

      const queue = music.getQueue(guildId);
      if (result.nextTrack) {
        const hasCard = scope?.hasActiveCard() ?? false;
        const replyMsg = await interaction.editReply({
          embeds: [buildSkipEmbed(result)],
          components: hasCard ? [] : [buildPlayerControlsRow(false, queue.loopMode)],
        });
        if (scope) {
          if (hasCard) {
            await scope.sync(`Skipped by ${interaction.user.tag}`);
          } else {
            await scope.register(toCardMessageHandle(replyMsg), result.nextTrack);
          }
        }
      } else {
        await interaction.editReply({
          embeds: [buildSkipEmbed(result)],
          components: [],
        });
        await scope?.finalize("Playback Finished", "Queue is now empty.", result.skippedTrack);
      }
    };

    if (cards) {
      await cards.runCommand(guildId, (scope) => runSkip(scope));
    } else {
      await runSkip();
    }
  },
};
