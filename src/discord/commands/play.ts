import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildPlayerControlsRow, buildPlayResultEmbed } from "../embeds.js";
import type { SlashCommand } from "./index.js";

export const playCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("play")
    .setDescription("Join your voice channel and play or queue a YouTube/Spotify link or search query")
    .addStringOption((option) =>
      option
        .setName("query")
        .setDescription("YouTube or Spotify link/playlist, or song title")
        .setRequired(true),
    ),

  async execute(interaction: ChatInputCommandInteraction, music: MusicService): Promise<void> {
    if (!interaction.guildId) {
      await interaction.reply({ content: "This command only works in a server.", ephemeral: true });
      return;
    }

    const member = interaction.member as GuildMember | null;
    const voiceChannelId = member?.voice?.channelId ?? null;
    const query = interaction.options.getString("query", true);

    await interaction.deferReply();

    const result = await music.play({
      guildId: interaction.guildId,
      voiceChannelId,
      textChannelId: interaction.channelId,
      query,
      requester: {
        id: interaction.user.id,
        tag: interaction.user.tag,
      },
    });

    const queue = music.getQueue(interaction.guildId);
    await interaction.editReply({
      embeds: [buildPlayResultEmbed(result)],
      components: result.startedPlayback ? [buildPlayerControlsRow(false, queue.loopMode)] : [],
    });
  },
};
