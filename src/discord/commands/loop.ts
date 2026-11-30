import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import type { LoopMode } from "../../types/music.js";
import { buildLoopEmbed } from "../embeds.js";
import { replyWithPlayerCardSync, type PlayerCardManager } from "../playerCardManager.js";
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
    const mode = interaction.options.getString("mode", false) as LoopMode | null;

    await interaction.deferReply();

    const result = await music.setLoop({
      guildId,
      voiceChannelId,
      mode: mode ?? undefined,
    });

    const queue = music.getQueue(guildId);
    const loopLabel =
      result.mode === "single" ? "Single" : result.mode === "playlist" ? "Playlist" : "Off";
    await replyWithPlayerCardSync({
      cards,
      guildId,
      track: queue.current ?? result.currentTrack,
      paused: queue.paused,
      loopMode: result.mode,
      actionNote: `Loop: ${loopLabel} (by ${interaction.user.tag})`,
      sendReply: (components) =>
        interaction.editReply({
          embeds: [buildLoopEmbed(result)],
          components,
        }),
    });
  },
};
