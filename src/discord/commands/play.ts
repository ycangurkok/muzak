import {
  SlashCommandBuilder,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import type { MusicService } from "../../music/musicService.js";
import { buildPlayerControlsRow, buildPlayResultEmbed } from "../embeds.js";
import {
  toCardMessageHandle,
  type PlayerCardCommandScope,
  type PlayerCardManager,
} from "../playerCardManager.js";
import type { SlashCommand } from "./index.js";

export async function handleQueryAutocomplete(
  interaction: AutocompleteInteraction,
  music: MusicService,
): Promise<void> {
  if (!interaction.guildId) {
    await interaction.respond([]);
    return;
  }

  const focused = interaction.options.getFocused(true);
  if (focused.name !== "query") {
    await interaction.respond([]);
    return;
  }

  const choices = await music.getPlayAutocompleteSuggestions(interaction.guildId, focused.value);
  await interaction.respond(choices);
}

export const playCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("play")
    .setDescription("Join your voice channel and play or queue a YouTube/Spotify link or search query")
    .addStringOption((option) =>
      option
        .setName("query")
        .setDescription("YouTube or Spotify link/playlist, or song title")
        .setRequired(true)
        .setAutocomplete(true),
    ),

  autocomplete: handleQueryAutocomplete,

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
    const query = interaction.options.getString("query", true);

    await interaction.deferReply();

    const runPlay = async (scope?: PlayerCardCommandScope) => {
      const result = await music.play({
        guildId,
        voiceChannelId,
        textChannelId: interaction.channelId,
        query,
        requester: {
          id: interaction.user.id,
          tag: interaction.user.tag,
        },
      });

      const queue = music.getQueue(guildId);
      const replyMsg = await interaction.editReply({
        embeds: [buildPlayResultEmbed(result)],
        components: result.startedPlayback ? [buildPlayerControlsRow(false, queue.loopMode)] : [],
      });

      if (scope) {
        if (result.startedPlayback) {
          await scope.register(toCardMessageHandle(replyMsg), result.track);
        } else {
          await scope.sync({
            floatIfBuried: true,
            forceFloat: true,
            channelId: interaction.channelId,
          });
        }
      }
    };

    if (cards) {
      await cards.runCommand(guildId, (scope) => runPlay(scope));
    } else {
      await runPlay();
    }
  },
};
