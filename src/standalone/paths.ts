import net from "node:net";
import os from "node:os";
import path from "node:path";

export interface StandaloneCliOptions {
  dataDir: string | null;
  headless: boolean;
  noBrowser: boolean;
  forceSetup: boolean;
  dashboardPort: number | null;
  showHelp: boolean;
  showVersion: boolean;
}

export function parseCliArgs(argv: readonly string[]): StandaloneCliOptions {
  const opts: StandaloneCliOptions = {
    dataDir: null,
    headless: false,
    noBrowser: false,
    forceSetup: false,
    dashboardPort: null,
    showHelp: false,
    showVersion: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--help" || arg === "-h") {
      opts.showHelp = true;
    } else if (arg === "--version" || arg === "-v") {
      opts.showVersion = true;
    } else if (arg === "--headless") {
      opts.headless = true;
      opts.noBrowser = true;
    } else if (arg === "--no-browser") {
      opts.noBrowser = true;
    } else if (arg === "--setup") {
      opts.forceSetup = true;
    } else if (arg === "--data-dir") {
      const next = argv[i + 1];
      if (next && !next.startsWith("-")) {
        opts.dataDir = next;
        i += 1;
      }
    } else if (arg.startsWith("--data-dir=")) {
      const value = arg.slice("--data-dir=".length).trim();
      if (value) opts.dataDir = value;
    } else if (arg === "--port") {
      const next = argv[i + 1];
      if (next) {
        const parsed = Number.parseInt(next, 10);
        if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) {
          opts.dashboardPort = parsed;
        }
        i += 1;
      }
    } else if (arg.startsWith("--port=")) {
      const parsed = Number.parseInt(arg.slice("--port=".length), 10);
      if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) {
        opts.dashboardPort = parsed;
      }
    }
  }

  return opts;
}

export function resolveBundleRoot(
  standaloneModuleDir: string,
  env: Record<string, string | undefined> = process.env,
): string {
  const explicit = env.MUZAK_BUNDLE_DIR?.trim();
  if (explicit) {
    return path.resolve(explicit);
  }
  // In a packaged bundle, launcher lives at <bundleRoot>/bot/dist/standalone/launcher.js
  // In a repo checkout, it lives at <repoRoot>/dist/standalone/launcher.js or src/standalone
  const normalized = path.resolve(standaloneModuleDir);
  const parentTwo = path.resolve(normalized, "..", "..");
  if (path.basename(parentTwo) === "bot") {
    return path.resolve(parentTwo, "..");
  }
  return parentTwo;
}

export function resolveDataDir(options?: {
  cliDataDir?: string | null;
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  homeDir?: string;
}): string {
  const env = options?.env ?? process.env;
  const platform = options?.platform ?? process.platform;
  const homeDir = options?.homeDir ?? os.homedir();

  const cliDir = options?.cliDataDir?.trim();
  if (cliDir) return path.resolve(cliDir);

  const envDir = env.MUZAK_DATA_DIR?.trim();
  if (envDir) return path.resolve(envDir);

  if (platform === "win32") {
    const appData = env.APPDATA?.trim() || path.join(homeDir, "AppData", "Roaming");
    return path.join(appData, "Muzak");
  }

  if (platform === "darwin") {
    return path.join(homeDir, "Library", "Application Support", "Muzak");
  }

  const xdgDataHome = env.XDG_DATA_HOME?.trim() || path.join(homeDir, ".local", "share");
  return path.join(xdgDataHome, "muzak");
}

export function isHeadlessEnvironment(options?: {
  cliHeadless?: boolean;
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
}): boolean {
  if (options?.cliHeadless) return true;
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;

  if (platform === "linux") {
    const hasDisplay = Boolean(env.DISPLAY?.trim() || env.WAYLAND_DISPLAY?.trim());
    return !hasDisplay;
  }

  return false;
}

function tryBindPort(port: number, host: string): Promise<number | null> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();

    server.once("error", () => {
      resolve(null);
    });

    server.listen(port, host, () => {
      const address = server.address();
      const boundPort = typeof address === "object" && address ? address.port : port;
      server.close(() => resolve(boundPort));
    });
  });
}

export async function findAvailablePort(
  preferredPort: number,
  host = "127.0.0.1",
): Promise<number> {
  if (preferredPort > 0 && preferredPort <= 65535) {
    const preferred = await tryBindPort(preferredPort, host);
    if (preferred !== null) return preferred;
  }

  const fallback = await tryBindPort(0, host);
  if (fallback === null) {
    throw new Error(`Unable to allocate a free port on ${host}`);
  }
  return fallback;
}
