import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildJumpEmbed, buildPlayerControlsRow } from "../embeds.js";
import {
  toCardMessageHandle,
  type PlayerCardCommandScope,
  type PlayerCardManager,
} from "../playerCardManager.js";
import type { SlashCommand } from "./index.js";

export const jumpCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("jump")
    .setDescription("Jump directly to a track in the queue (skipping earlier queued tracks)")
    .addIntegerOption((option) =>
      option
        .setName("position")
        .setDescription("Queue position to jump to (1-based, see /queue)")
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

    await interaction.deferReply();

    const runJump = async (scope?: PlayerCardCommandScope) => {
      const result = await music.jump({
        guildId,
        voiceChannelId,
        position,
      });

      const queue = music.getQueue(guildId);
      const hasCard = scope?.hasActiveCard() ?? false;
      const replyMsg = await interaction.editReply({
        embeds: [buildJumpEmbed(result)],
        components: hasCard ? [] : [buildPlayerControlsRow(false, queue.loopMode)],
      });

      if (scope) {
        if (hasCard) {
          await scope.sync({
            actionNote: `Jumped to #${result.position} by ${interaction.user.tag}`,
            positionMsOverride: 0,
            floatIfBuried: true,
            forceFloat: true,
            channelId: interaction.channelId,
          });
        } else {
          await scope.register(toCardMessageHandle(replyMsg), result.targetTrack);
        }
      }
    };

    if (cards) {
      await cards.runCommand(guildId, (scope) => runJump(scope));
    } else {
      await runJump();
    }
  },
};
