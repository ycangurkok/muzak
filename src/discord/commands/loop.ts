import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import type { LoopMode } from "../../types/music.js";
import { buildLoopEmbed, buildPlayerControlsRow } from "../embeds.js";
import type { SlashCommand } from "./index.js";

export const loopCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("loop")
    .setDescription("Loop the current song, loop the entire queue/playlist, or turn looping off")
    .addStringOption((option) =>
      option
        .setName("mode")
        .setDescription("Loop mode (omit to cycle: Off -> Single -> Playlist)")
        .setRequired(false)
        .addChoices(
          { name: "Single (loop current song)", value: "single" },
          { name: "Playlist (loop entire queue)", value: "playlist" },
          { name: "Off (disable loop)", value: "off" },
        ),
    ),

  async execute(interaction: ChatInputCommandInteraction, music: MusicService): Promise<void> {
    if (!interaction.guildId) {
      await interaction.reply({ content: "This command only works in a server.", ephemeral: true });
      return;
    }

    const member = interaction.member as GuildMember | null;
    const voiceChannelId = member?.voice?.channelId ?? null;
    const mode = interaction.options.getString("mode", false) as LoopMode | null;

    await interaction.deferReply();

    const result = await music.setLoop({
      guildId: interaction.guildId,
      voiceChannelId,
      mode: mode ?? undefined,
    });

    const queue = music.getQueue(interaction.guildId);
    await interaction.editReply({
      embeds: [buildLoopEmbed(result)],
      components: [buildPlayerControlsRow(queue.paused, result.mode)],
    });
  },
};
