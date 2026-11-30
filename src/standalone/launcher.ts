import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCliSetupWizard } from "./cliWizard.js";
import {
  ensureInternalSecrets,
  hasRequiredCredentials,
  loadStandaloneEnv,
  saveStandaloneEnv,
} from "./envStore.js";
import {
  checkExistingInstance,
  removeInstanceLock,
  writeInstanceLock,
} from "./instanceLock.js";
import {
  findAvailablePort,
  isHeadlessEnvironment,
  parseCliArgs,
  resolveBundleRoot,
  resolveDataDir,
} from "./paths.js";
import { ServiceSupervisor } from "./supervisor.js";
import { checkForUpdate, type UpdateCheckResult } from "./updateChecker.js";
import {
  StandaloneWebServer,
  type ConfigUpdatePayload,
  type MaskedStandaloneConfig,
} from "./webServer.js";

function readAppVersion(bundleRoot: string): string {
  const candidates = [
    path.join(bundleRoot, "bot", "package.json"),
    path.join(bundleRoot, "package.json"),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        const pkg = JSON.parse(fs.readFileSync(candidate, "utf8")) as { version?: unknown };
        if (typeof pkg.version === "string" && pkg.version.trim()) {
          return pkg.version.trim();
        }
      }
    } catch {
      // ignore
    }
  }
  return "0.1.0";
}

function openBrowser(url: string): void {
  try {
    if (process.platform === "win32") {
      const child = spawn("cmd", ["/c", "start", "", url], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      child.unref();
      return;
    }

    if (process.platform === "darwin") {
      const child = spawn("open", [url], { detached: true, stdio: "ignore" });
      child.unref();
      return;
    }

    const child = spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
    child.unref();
  } catch {
    // Non-fatal: URL is always printed in stdout as well
  }
}

function printHelp(version: string): void {
  console.log(`Muzak Standalone v${version}

Usage: muzak [options]

Options:
  --data-dir <path>   Override config, database, and logs directory
  --headless          Do not auto-open browser; use CLI setup wizard if needed
  --no-browser        Start local web dashboard without auto-opening browser
  --setup             Force interactive setup wizard before starting
  --port <port>       Preferred port for the local web dashboard (default: 8787)
  -v, --version       Print version and exit
  -h, --help          Show this help text
`);
}

function parseMsToSeconds(raw: string | undefined, defaultMs: number): number {
  const parsed = raw?.trim() ? Number.parseInt(raw.trim(), 10) : Number.NaN;
  const ms = Number.isFinite(parsed) && parsed >= 0 ? parsed : defaultMs;
  return Math.round(ms / 1000);
}

function buildMaskedConfig(envValues: Record<string, string>): MaskedStandaloneConfig {
  return {
    hasDiscordToken: hasRequiredCredentials({
      DISCORD_TOKEN: envValues.DISCORD_TOKEN,
      DISCORD_CLIENT_ID: "placeholder-check",
    }),
    discordClientId: envValues.DISCORD_CLIENT_ID ?? "",
    discordGuildId: envValues.DISCORD_GUILD_ID ?? "",
    prefixCommandsEnabled: (envValues.PREFIX_COMMANDS_ENABLED ?? "false").toLowerCase() === "true",
    commandPrefix: envValues.COMMAND_PREFIX || "!",
    defaultVolume: Number.parseInt(envValues.DEFAULT_VOLUME || "100", 10) || 100,
    emptyChannelDisconnectSec: parseMsToSeconds(envValues.EMPTY_CHANNEL_DISCONNECT_MS, 60_000),
    idleDisconnectSec: parseMsToSeconds(envValues.IDLE_DISCONNECT_MS, 300_000),
    logLevel: envValues.LOG_LEVEL || "info",
    spotifyLavaSrcEnabled: (envValues.SPOTIFY_LAVASRC_ENABLED ?? "false").toLowerCase() === "true",
    spotifyClientId: envValues.SPOTIFY_CLIENT_ID ?? "",
    hasSpotifyClientSecret: Boolean(envValues.SPOTIFY_CLIENT_SECRET?.trim()),
  };
}

async function main(): Promise<void> {
  const cli = parseCliArgs(process.argv.slice(2));
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const bundleRoot = resolveBundleRoot(moduleDir);
  const version = readAppVersion(bundleRoot);

  if (cli.showHelp) {
    printHelp(version);
    return;
  }

  if (cli.showVersion) {
    console.log(version);
    return;
  }

  const dataDir = resolveDataDir({ cliDataDir: cli.dataDir });
  fs.mkdirSync(dataDir, { recursive: true });

  const envPath = path.join(dataDir, ".env");
  const lockPath = path.join(dataDir, "instance.json");
  const headless = isHeadlessEnvironment({ cliHeadless: cli.headless });

  // Single-instance guard
  const existing = await checkExistingInstance(lockPath);
  if (existing.running && existing.dashboardUrl) {
    console.log(`Muzak is already running (PID ${existing.info?.pid}).`);
    console.log(`Control panel: ${existing.dashboardUrl}`);
    if (!headless && !cli.noBrowser) {
      openBrowser(existing.dashboardUrl);
    }
    return;
  }

  let envValues = loadStandaloneEnv(envPath);
  const secretResult = ensureInternalSecrets(envValues);
  envValues = secretResult.values;
  if (secretResult.changed && fs.existsSync(envPath)) {
    saveStandaloneEnv(envPath, envValues);
  }

  // Headless TTY setup wizard if needed
  if ((cli.forceSetup || !hasRequiredCredentials(envValues)) && headless && process.stdin.isTTY) {
    envValues = await runCliSetupWizard(envValues);
    const ensured = ensureInternalSecrets(envValues);
    envValues = ensured.values;
    saveStandaloneEnv(envPath, envValues);
  }

  const supervisor = new ServiceSupervisor({
    bundleRoot,
    dataDir,
  });

  supervisor.subscribeLogs((entry) => {
    const line = `[${entry.ts}] [${entry.service}] [${entry.level.toUpperCase()}] ${entry.message}`;
    if (entry.level === "error") {
      console.error(line);
    } else if (entry.level === "warn") {
      console.warn(line);
    } else {
      console.log(line);
    }
  });

  let updateInfo: UpdateCheckResult = {
    updateAvailable: false,
    currentVersion: version,
    latestVersion: null,
    releaseUrl: null,
  };

  void checkForUpdate(version).then((result) => {
    updateInfo = result;
    if (result.updateAvailable && result.latestVersion) {
      supervisor.emitLog(
        "launcher",
        "info",
        `Update available: ${result.latestVersion} (current: v${version}) — ${result.releaseUrl ?? "https://github.com/ycangurkok/muzak/releases"}`,
      );
    }
  });

  const dashboardPort = await findAvailablePort(cli.dashboardPort ?? 8787);
  const sessionToken = crypto.randomBytes(32).toString("hex");

  let shuttingDown = false;
  let webServer!: StandaloneWebServer;

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    supervisor.emitLog("launcher", "info", `Shutting down Muzak (${signal})...`);
    try {
      await supervisor.stopAll();
      await webServer.stop();
    } finally {
      removeInstanceLock(lockPath, process.pid);
      process.exit(0);
    }
  };

  webServer = new StandaloneWebServer({
    port: dashboardPort,
    sessionToken,
    version,
    dataDir,
    getConfigured: () => hasRequiredCredentials(envValues),
    getRunning: () => supervisor.isRunning(),
    getServices: () => supervisor.getStatus(),
    getPorts: () => supervisor.getPorts(),
    getUpdateInfo: () => updateInfo,
    getMaskedConfig: () => buildMaskedConfig(envValues),
    saveConfig: async (payload: ConfigUpdatePayload) => {
      const next: Record<string, string> = { ...envValues };
      if (payload.discordToken?.trim()) {
        next.DISCORD_TOKEN = payload.discordToken.trim();
      }
      if (payload.discordClientId !== undefined) {
        next.DISCORD_CLIENT_ID = payload.discordClientId.trim();
      }
      if (payload.discordGuildId !== undefined) {
        next.DISCORD_GUILD_ID = payload.discordGuildId.trim();
      }
      if (payload.prefixCommandsEnabled !== undefined) {
        next.PREFIX_COMMANDS_ENABLED = payload.prefixCommandsEnabled ? "true" : "false";
      }
      if (payload.commandPrefix !== undefined && payload.commandPrefix.trim()) {
        next.COMMAND_PREFIX = payload.commandPrefix.trim();
      }
      if (payload.defaultVolume !== undefined && Number.isFinite(payload.defaultVolume)) {
        const vol = Math.max(1, Math.min(200, Math.floor(payload.defaultVolume)));
        next.DEFAULT_VOLUME = String(vol);
      }
      if (
        payload.emptyChannelDisconnectSec !== undefined &&
        Number.isFinite(payload.emptyChannelDisconnectSec)
      ) {
        const sec = Math.max(0, Math.min(86_400, Math.floor(payload.emptyChannelDisconnectSec)));
        next.EMPTY_CHANNEL_DISCONNECT_MS = String(sec * 1000);
      }
      if (payload.idleDisconnectSec !== undefined && Number.isFinite(payload.idleDisconnectSec)) {
        const sec = Math.max(0, Math.min(86_400, Math.floor(payload.idleDisconnectSec)));
        next.IDLE_DISCONNECT_MS = String(sec * 1000);
      }
      if (
        payload.logLevel === "debug" ||
        payload.logLevel === "info" ||
        payload.logLevel === "warn" ||
        payload.logLevel === "error"
      ) {
        next.LOG_LEVEL = payload.logLevel;
      }
      if (payload.spotifyLavaSrcEnabled !== undefined) {
        next.SPOTIFY_LAVASRC_ENABLED = payload.spotifyLavaSrcEnabled ? "true" : "false";
      }
      if (payload.spotifyClientId !== undefined) {
        next.SPOTIFY_CLIENT_ID = payload.spotifyClientId.trim();
      }
      if (payload.spotifyClientSecret?.trim()) {
        next.SPOTIFY_CLIENT_SECRET = payload.spotifyClientSecret.trim();
      }

      if (!hasRequiredCredentials(next)) {
        throw new Error("Discord Bot Token and Application (Client) ID are required.");
      }

      const ensured = ensureInternalSecrets(next);
      envValues = ensured.values;
      saveStandaloneEnv(envPath, envValues);
      supervisor.emitLog("launcher", "info", `Saved configuration to ${envPath}`);

      if (payload.restartAfterSave !== false) {
        void supervisor.startAll(envValues).catch((err) => {
          supervisor.emitLog(
            "launcher",
            "error",
            `Startup failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      }
    },
    handleControl: async (action) => {
      if (action === "quit") {
        await shutdown("UI quit");
        return;
      }
      if (action === "stop") {
        await supervisor.stopAll();
        return;
      }
      if (action === "start" || action === "restart") {
        if (!hasRequiredCredentials(envValues)) {
          supervisor.emitLog("launcher", "warn", "Cannot start: configure Discord credentials first.");
          return;
        }
        await supervisor.startAll(envValues).catch((err) => {
          supervisor.emitLog(
            "launcher",
            "error",
            `Failed to start services: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      }
    },
    getRecentLogs: () => supervisor.getRecentLogs(),
    subscribeLogs: (listener) => supervisor.subscribeLogs(listener),
  });

  const actualPort = await webServer.start();
  writeInstanceLock(lockPath, {
    pid: process.pid,
    port: actualPort,
    token: sessionToken,
    startedAt: new Date().toISOString(),
  });

  const dashboardUrl = webServer.getAuthUrl();
  supervisor.emitLog("launcher", "info", `Muzak v${version} ready. Data dir: ${dataDir}`);
  supervisor.emitLog("launcher", "info", `Control panel: ${dashboardUrl}`);

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  if (!headless && !cli.noBrowser) {
    openBrowser(dashboardUrl);
  }

  if (hasRequiredCredentials(envValues) && !cli.forceSetup) {
    await supervisor.startAll(envValues).catch((err) => {
      supervisor.emitLog(
        "launcher",
        "error",
        `Initial startup error: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  } else {
    supervisor.emitLog(
      "launcher",
      "info",
      "Waiting for initial Discord credentials in the Setup Wizard...",
    );
  }
}

main().catch((error) => {
  console.error("Fatal Muzak launcher error:", error);
  process.exit(1);
});
