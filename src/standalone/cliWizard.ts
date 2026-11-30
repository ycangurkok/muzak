import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

export async function runCliSetupWizard(
  existing: Record<string, string>,
): Promise<Record<string, string>> {
  const rl = readline.createInterface({ input, output });
  try {
    console.log("\n=== Muzak First-Run Setup (Headless CLI) ===");
    console.log("Get credentials from https://discord.com/developers/applications\n");

    const currentTokenHint = existing.DISCORD_TOKEN ? " (leave blank to keep existing)" : "";
    const tokenInput = (await rl.question(`Discord Bot Token${currentTokenHint}: `)).trim();
    const discordToken = tokenInput || existing.DISCORD_TOKEN || "";

    const currentClientHint = existing.DISCORD_CLIENT_ID ? ` [${existing.DISCORD_CLIENT_ID}]` : "";
    const clientInput = (await rl.question(`Discord Application (Client) ID${currentClientHint}: `)).trim();
    const discordClientId = clientInput || existing.DISCORD_CLIENT_ID || "";

    if (!discordToken || !discordClientId) {
      throw new Error("Both Discord Bot Token and Application (Client) ID are required.");
    }

    const currentGuildHint = existing.DISCORD_GUILD_ID ? ` [${existing.DISCORD_GUILD_ID}]` : "";
    const guildInput = (
      await rl.question(`Optional Guild ID for instant slash commands${currentGuildHint}: `)
    ).trim();
    const discordGuildId = guildInput || existing.DISCORD_GUILD_ID || "";

    const prefixDefault = (existing.PREFIX_COMMANDS_ENABLED ?? "false").toLowerCase() === "true";
    const prefixAnswer = (
      await rl.question(
        `Enable ! prefix commands (requires Message Content Intent)? [${prefixDefault ? "Y/n" : "y/N"}]: `,
      )
    )
      .trim()
      .toLowerCase();

    let prefixEnabled = prefixDefault;
    if (prefixAnswer === "y" || prefixAnswer === "yes") prefixEnabled = true;
    if (prefixAnswer === "n" || prefixAnswer === "no") prefixEnabled = false;

    let commandPrefix = existing.COMMAND_PREFIX || "!";
    if (prefixEnabled) {
      const pInput = (await rl.question(`Command prefix [${commandPrefix}]: `)).trim();
      if (pInput) commandPrefix = pInput;
    }

    console.log("\nConfiguration saved. Starting Muzak...\n");

    return {
      ...existing,
      DISCORD_TOKEN: discordToken,
      DISCORD_CLIENT_ID: discordClientId,
      DISCORD_GUILD_ID: discordGuildId,
      PREFIX_COMMANDS_ENABLED: prefixEnabled ? "true" : "false",
      COMMAND_PREFIX: commandPrefix,
    };
  } finally {
    rl.close();
  }
}
