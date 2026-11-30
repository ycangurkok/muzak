import {
  REST,
  Routes,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
  type SlashCommandOptionsOnlyBuilder,
} from "discord.js";
import type { AppConfig } from "../../config.js";
import type { MusicService } from "../../music/musicService.js";
import type { Logger } from "../../utils/logger.js";
import type { PlayerCardManager } from "../playerCardManager.js";
import { autoplayCommand } from "./autoplay.js";
import { clearCommand } from "./clear.js";
import { historyCommand } from "./history.js";
import { jumpCommand } from "./jump.js";
import { leaveCommand } from "./leave.js";
import { loopCommand } from "./loop.js";
import { lyricsCommand } from "./lyrics.js";
import { moveCommand } from "./move.js";
import { nowplayingCommand } from "./nowplaying.js";
import { pauseCommand } from "./pause.js";
import { playCommand } from "./play.js";
import { playnextCommand } from "./playnext.js";
import { prevCommand } from "./prev.js";
import { queueCommand } from "./queue.js";
import { removeCommand } from "./remove.js";
import { restartCommand } from "./restart.js";
import { resumeCommand } from "./resume.js";
import { searchCommand } from "./search.js";
import { seekCommand } from "./seek.js";
import { shuffleCommand } from "./shuffle.js";
import { skipCommand } from "./skip.js";

export interface SlashCommand {
  data: SlashCommandOptionsOnlyBuilder;
  execute(
    interaction: ChatInputCommandInteraction,
    music: MusicService,
    cards?: PlayerCardManager,
  ): Promise<void>;
  autocomplete?(interaction: AutocompleteInteraction, music: MusicService): Promise<void>;
}

export const ALL_COMMANDS: SlashCommand[] = [
  playCommand,
  playnextCommand,
  searchCommand,
  pauseCommand,
  resumeCommand,
  skipCommand,
  prevCommand,
  jumpCommand,
  restartCommand,
  seekCommand,
  loopCommand,
  autoplayCommand,
  shuffleCommand,
  removeCommand,
  moveCommand,
  clearCommand,
  nowplayingCommand,
  queueCommand,
  historyCommand,
  lyricsCommand,
  leaveCommand,
];

export const COMMAND_MAP = new Map<string, SlashCommand>(
  ALL_COMMANDS.map((cmd) => [cmd.data.name, cmd]),
);

export async function registerSlashCommands(config: AppConfig, logger: Logger): Promise<void> {
  const rest = new REST({ version: "10" }).setToken(config.discordToken);
  const body = ALL_COMMANDS.map((cmd) => cmd.data.toJSON());

  if (config.discordGuildId) {
    await rest.put(
      Routes.applicationGuildCommands(config.discordClientId, config.discordGuildId),
      { body },
    );
    logger.info("Registered guild slash commands", {
      guildId: config.discordGuildId,
      count: body.length,
    });
  } else {
    await rest.put(Routes.applicationCommands(config.discordClientId), { body });
    logger.info("Registered global slash commands", { count: body.length });
  }
}
