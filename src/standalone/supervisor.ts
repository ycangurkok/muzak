import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ensureInternalSecrets, renderStandaloneLavalinkConfig } from "./envStore.js";
import { findAvailablePort } from "./paths.js";

export type ServiceName = "yt-cipher" | "pot-provider" | "lavalink" | "bot";

export type ServiceState =
  | "stopped"
  | "starting"
  | "running"
  | "restarting"
  | "degraded"
  | "error";

export interface ServiceStatusSnapshot {
  name: ServiceName;
  state: ServiceState;
  pid: number | null;
  port: number | null;
  restarts: number;
  lastError: string | null;
}

export interface LogEntry {
  ts: string;
  service: ServiceName | "launcher";
  level: "info" | "warn" | "error";
  message: string;
}

export interface AllocatedPorts {
  ytCipher: number;
  potProvider: number;
  lavalink: number;
}

export interface ServiceLaunchSpec {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
}

export interface ServiceSupervisorOptions {
  bundleRoot: string;
  dataDir: string;
  maxLogLines?: number;
  gracefulTimeoutMs?: number;
  lavalinkReadyTimeoutMs?: number;
  ytCipherReadyTimeoutMs?: number;
  restartBackoffMs?: readonly number[];
  maxRestartsInWindow?: number;
  restartWindowMs?: number;
  fetchFn?: typeof fetch;
  /** Optional hook for tests to customize spawned specs */
  buildSpecsOverride?: (
    ports: AllocatedPorts,
    envValues: Record<string, string>,
  ) => Record<ServiceName, ServiceLaunchSpec>;
  /** Skip HTTP readiness probes (useful for unit tests with fake scripts) */
  skipHealthProbes?: boolean;
}

const DEFAULT_BACKOFF_MS = [2_000, 4_000, 8_000, 16_000, 30_000] as const;
const DEFAULT_MAX_LOG_LINES = 300;
const DEFAULT_GRACEFUL_TIMEOUT_MS = 5_000;
const DEFAULT_LAVALINK_READY_TIMEOUT_MS = 45_000;
const DEFAULT_YT_CIPHER_READY_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RESTARTS = 5;
const DEFAULT_RESTART_WINDOW_MS = 120_000;

interface ManagedService {
  name: ServiceName;
  state: ServiceState;
  process: ChildProcess | null;
  spec: ServiceLaunchSpec | null;
  port: number | null;
  restarts: number;
  crashTimestamps: number[];
  restartTimer: ReturnType<typeof setTimeout> | null;
  lastError: string | null;
}

export function resolveBundleExecutables(bundleRoot: string): {
  nodeBin: string;
  javaBin: string;
  ytCipherBin: string;
  lavalinkJar: string;
  lavalinkPluginsDir: string;
  potProviderEntry: string;
  botEntry: string;
} {
  const isWin = process.platform === "win32";
  const bundledNode = path.join(bundleRoot, "runtime", isWin ? "node.exe" : "node");
  const bundledBotEntry = path.join(bundleRoot, "bot", "dist", "index.js");
  const repoBotEntry = path.join(bundleRoot, "dist", "index.js");

  return {
    nodeBin: fs.existsSync(bundledNode) ? bundledNode : process.execPath,
    javaBin: path.join(bundleRoot, "runtime", "jre", "bin", isWin ? "java.exe" : "java"),
    ytCipherBin: path.join(bundleRoot, "runtime", isWin ? "yt-cipher.exe" : "yt-cipher"),
    lavalinkJar: path.join(bundleRoot, "lavalink", "Lavalink.jar"),
    lavalinkPluginsDir: path.join(bundleRoot, "lavalink", "plugins"),
    potProviderEntry: path.join(bundleRoot, "pot-provider", "build", "main.js"),
    botEntry: fs.existsSync(bundledBotEntry) ? bundledBotEntry : repoBotEntry,
  };
}

export class ServiceSupervisor {
  private readonly opts: ServiceSupervisorOptions;
  private readonly fetchFn: typeof fetch;
  private readonly maxLogLines: number;
  private readonly gracefulTimeoutMs: number;
  private readonly lavalinkReadyTimeoutMs: number;
  private readonly ytCipherReadyTimeoutMs: number;
  private readonly restartBackoffMs: readonly number[];
  private readonly maxRestartsInWindow: number;
  private readonly restartWindowMs: number;

  private readonly services = new Map<ServiceName, ManagedService>();
  private readonly logs: LogEntry[] = [];
  private readonly logListeners = new Set<(entry: LogEntry) => void>();
  private ports: AllocatedPorts | null = null;
  private stopping = false;
  private running = false;

  constructor(opts: ServiceSupervisorOptions) {
    this.opts = opts;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.maxLogLines = opts.maxLogLines ?? DEFAULT_MAX_LOG_LINES;
    this.gracefulTimeoutMs = opts.gracefulTimeoutMs ?? DEFAULT_GRACEFUL_TIMEOUT_MS;
    this.lavalinkReadyTimeoutMs = opts.lavalinkReadyTimeoutMs ?? DEFAULT_LAVALINK_READY_TIMEOUT_MS;
    this.ytCipherReadyTimeoutMs = opts.ytCipherReadyTimeoutMs ?? DEFAULT_YT_CIPHER_READY_TIMEOUT_MS;
    this.restartBackoffMs = opts.restartBackoffMs ?? DEFAULT_BACKOFF_MS;
    this.maxRestartsInWindow = opts.maxRestartsInWindow ?? DEFAULT_MAX_RESTARTS;
    this.restartWindowMs = opts.restartWindowMs ?? DEFAULT_RESTART_WINDOW_MS;

    for (const name of ["yt-cipher", "pot-provider", "lavalink", "bot"] as const) {
      this.services.set(name, {
        name,
        state: "stopped",
        process: null,
        spec: null,
        port: null,
        restarts: 0,
        crashTimestamps: [],
        restartTimer: null,
        lastError: null,
      });
    }
  }

  isRunning(): boolean {
    return this.running;
  }

  getPorts(): AllocatedPorts | null {
    return this.ports ? { ...this.ports } : null;
  }

  getStatus(): ServiceStatusSnapshot[] {
    return Array.from(this.services.values()).map((svc) => ({
      name: svc.name,
      state: svc.state,
      pid: svc.process?.pid ?? null,
      port: svc.port,
      restarts: svc.restarts,
      lastError: svc.lastError,
    }));
  }

  getRecentLogs(): LogEntry[] {
    return [...this.logs];
  }

  subscribeLogs(listener: (entry: LogEntry) => void): () => void {
    this.logListeners.add(listener);
    return () => {
      this.logListeners.delete(listener);
    };
  }

  emitLog(service: ServiceName | "launcher", level: "info" | "warn" | "error", message: string): void {
    const cleaned = message.trimEnd();
    if (!cleaned) return;
    const entry: LogEntry = {
      ts: new Date().toISOString(),
      service,
      level,
      message: cleaned,
    };
    this.logs.push(entry);
    if (this.logs.length > this.maxLogLines) {
      this.logs.splice(0, this.logs.length - this.maxLogLines);
    }
    for (const listener of this.logListeners) {
      try {
        listener(entry);
      } catch {
        // Ignore subscriber error
      }
    }
  }

  async startAll(rawEnvValues: Record<string, string>): Promise<void> {
    if (this.running) {
      await this.stopAll();
    }

    this.stopping = false;
    this.running = true;

    const { values: envValues } = ensureInternalSecrets(rawEnvValues);
    const logsDir = path.join(this.opts.dataDir, "logs");
    const cacheDir = path.join(this.opts.dataDir, "cache");
    const lavalinkWorkDir = path.join(this.opts.dataDir, "lavalink-work");

    fs.mkdirSync(logsDir, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.mkdirSync(lavalinkWorkDir, { recursive: true });

    const ytCipherPort = await findAvailablePort(8001);
    const potProviderPort = await findAvailablePort(4416);
    const lavalinkPort = await findAvailablePort(2333);
    this.ports = { ytCipher: ytCipherPort, potProvider: potProviderPort, lavalink: lavalinkPort };

    this.emitLog(
      "launcher",
      "info",
      `Allocated local ports — yt-cipher:${ytCipherPort}, pot-provider:${potProviderPort}, lavalink:${lavalinkPort}`,
    );

    const specs = this.opts.buildSpecsOverride
      ? this.opts.buildSpecsOverride(this.ports, envValues)
      : this.buildDefaultSpecs(this.ports, envValues, logsDir, cacheDir, lavalinkWorkDir);

    this.services.get("yt-cipher")!.port = ytCipherPort;
    this.services.get("pot-provider")!.port = potProviderPort;
    this.services.get("lavalink")!.port = lavalinkPort;
    this.services.get("bot")!.port = null;

    try {
      this.startService("yt-cipher", specs["yt-cipher"]);
      this.startService("pot-provider", specs["pot-provider"]);

      if (!this.opts.skipHealthProbes) {
        const cipherReady = await this.waitForHttpOk(
          `http://127.0.0.1:${ytCipherPort}/metrics`,
          this.ytCipherReadyTimeoutMs,
        );
        if (!cipherReady && !this.stopping) {
          this.emitLog("launcher", "warn", "yt-cipher readiness probe timed out; continuing startup");
        }
      }

      if (this.stopping) return;

      this.startService("lavalink", specs["lavalink"]);

      if (!this.opts.skipHealthProbes) {
        const lavalinkReady = await this.waitForHttpOk(
          `http://127.0.0.1:${lavalinkPort}/version`,
          this.lavalinkReadyTimeoutMs,
          { Authorization: envValues.LAVALINK_PASSWORD! },
        );
        if (!lavalinkReady) {
          if (this.stopping) return;
          const lavalinkSvc = this.services.get("lavalink")!;
          lavalinkSvc.state = "error";
          lavalinkSvc.lastError = "Lavalink failed to become healthy within timeout";
          this.emitLog("launcher", "error", lavalinkSvc.lastError);
          throw new Error(lavalinkSvc.lastError);
        }
      }

      if (this.stopping) return;

      this.startService("bot", specs["bot"]);
    } catch (error) {
      if (!this.stopping) {
        await this.stopAll();
      }
      throw error;
    }
  }

  async stopAll(): Promise<void> {
    this.stopping = true;
    this.running = false;

    for (const svc of this.services.values()) {
      if (svc.restartTimer) {
        clearTimeout(svc.restartTimer);
        svc.restartTimer = null;
      }
    }

    // Stop in reverse dependency order
    for (const name of ["bot", "lavalink", "pot-provider", "yt-cipher"] as const) {
      const svc = this.services.get(name)!;
      const child = svc.process;
      svc.process = null;
      svc.spec = null;
      if (child) {
        await this.terminateChild(child, name);
      }
      svc.state = "stopped";
    }

    this.emitLog("launcher", "info", "All Muzak services stopped.");
  }

  private buildDefaultSpecs(
    ports: AllocatedPorts,
    envValues: Record<string, string>,
    logsDir: string,
    cacheDir: string,
    lavalinkWorkDir: string,
  ): Record<ServiceName, ServiceLaunchSpec> {
    const bins = resolveBundleExecutables(this.opts.bundleRoot);
    const runtimeYmlPath = path.join(this.opts.dataDir, "lavalink-runtime.yml");

    const yml = renderStandaloneLavalinkConfig({
      lavalinkPort: ports.lavalink,
      lavalinkPassword: envValues.LAVALINK_PASSWORD!,
      ytCipherPort: ports.ytCipher,
      ytCipherToken: envValues.YT_CIPHER_TOKEN!,
      pluginsDir: bins.lavalinkPluginsDir,
      logsDir,
      spotifyLavaSrcEnabled:
        (envValues.SPOTIFY_LAVASRC_ENABLED ?? "false").toLowerCase() === "true",
      spotifyClientId: envValues.SPOTIFY_CLIENT_ID ?? "",
      spotifyClientSecret: envValues.SPOTIFY_CLIENT_SECRET ?? "",
    });
    fs.writeFileSync(runtimeYmlPath, yml, { encoding: "utf8", mode: 0o600 });

    return {
      "yt-cipher": {
        command: bins.ytCipherBin,
        args: [],
        cwd: cacheDir,
        env: {
          ...process.env,
          HOST: "127.0.0.1",
          PORT: String(ports.ytCipher),
          API_TOKEN: envValues.YT_CIPHER_TOKEN,
          OVERRIDE_SCRIPT_VARIANT: "IAS",
          XDG_CACHE_HOME: cacheDir,
        },
      },
      "pot-provider": {
        command: bins.nodeBin,
        args: [bins.potProviderEntry, "--host", "127.0.0.1", "--port", String(ports.potProvider)],
        cwd: path.dirname(path.dirname(bins.potProviderEntry)),
        env: {
          ...process.env,
          NODE_ENV: "production",
        },
      },
      lavalink: {
        command: bins.javaBin,
        args: [
          "-Xmx512M",
          "-jar",
          bins.lavalinkJar,
          `--spring.config.additional-location=file:${runtimeYmlPath.replace(/\\/g, "/")}`,
        ],
        cwd: lavalinkWorkDir,
        env: {
          ...process.env,
        },
      },
      bot: {
        command: bins.nodeBin,
        args: [bins.botEntry],
        cwd: this.opts.dataDir,
        env: {
          ...process.env,
          ...envValues,
          NODE_ENV: "production",
          LAVALINK_HOST: "127.0.0.1",
          LAVALINK_PORT: String(ports.lavalink),
          LAVALINK_SECURE: "false",
          DATABASE_PATH: path.join(this.opts.dataDir, "muzak.db"),
          POT_PROVIDER_URL: `http://127.0.0.1:${ports.potProvider}`,
        },
      },
    };
  }

  private startService(name: ServiceName, spec: ServiceLaunchSpec): void {
    const svc = this.services.get(name)!;
    svc.spec = spec;
    svc.state = "starting";
    svc.lastError = null;

    this.emitLog(name, "info", `Starting ${name}...`);

    const child = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      env: spec.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    svc.process = child;
    svc.state = "running";

    const attachLineReader = (stream: NodeJS.ReadableStream | null, level: "info" | "warn") => {
      if (!stream) return;
      let buffer = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk: string) => {
        buffer += chunk;
        let nlIndex = buffer.indexOf("\n");
        while (nlIndex !== -1) {
          const line = buffer.slice(0, nlIndex).replace(/\r$/, "");
          buffer = buffer.slice(nlIndex + 1);
          if (line.trim()) {
            const inferredLevel = /\b(ERROR|FATAL)\b/i.test(line)
              ? "error"
              : /\bWARN\b/i.test(line)
                ? "warn"
                : level;
            this.emitLog(name, inferredLevel, line);
          }
          nlIndex = buffer.indexOf("\n");
        }
      });
    };

    attachLineReader(child.stdout, "info");
    attachLineReader(child.stderr, "warn");

    child.once("error", (err) => {
      if (svc.process !== child) return;
      svc.lastError = err.message;
      svc.state = "error";
      this.emitLog(name, "error", `Failed to spawn ${name}: ${err.message}`);
    });

    child.once("exit", (code, signal) => {
      if (svc.process !== child) return;
      svc.process = null;

      if (this.stopping || !this.running) {
        svc.state = "stopped";
        return;
      }

      const reason = signal ? `signal ${signal}` : `exit code ${code ?? "unknown"}`;
      svc.lastError = `Exited unexpectedly (${reason})`;
      this.emitLog(name, "error", `${name} crashed (${reason})`);

      const now = Date.now();
      svc.crashTimestamps = svc.crashTimestamps.filter((ts) => now - ts < this.restartWindowMs);
      svc.crashTimestamps.push(now);

      if (svc.crashTimestamps.length > this.maxRestartsInWindow) {
        svc.state = "degraded";
        this.emitLog(
          name,
          "error",
          `${name} crashed too many times in ${Math.round(this.restartWindowMs / 1000)}s; pausing automatic restarts.`,
        );
        return;
      }

      const backoffIndex = Math.min(svc.crashTimestamps.length - 1, this.restartBackoffMs.length - 1);
      const delayMs = this.restartBackoffMs[backoffIndex] ?? 5_000;
      svc.restarts += 1;
      svc.state = "restarting";
      this.emitLog(name, "warn", `Restarting ${name} in ${delayMs}ms (attempt ${svc.restarts})...`);

      svc.restartTimer = setTimeout(() => {
        svc.restartTimer = null;
        if (!this.stopping && this.running && svc.spec) {
          this.startService(name, svc.spec);
        }
      }, delayMs);
    });
  }

  private async waitForHttpOk(
    url: string,
    timeoutMs: number,
    headers?: Record<string, string>,
  ): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;

    while (!this.stopping && Date.now() < deadline) {
      const controller = new AbortController();
      const reqTimeout = setTimeout(() => controller.abort(), 2_000);
      try {
        const res = await this.fetchFn(url, { headers, signal: controller.signal });
        if (res.ok) {
          return true;
        }
      } catch {
        // Service still starting
      } finally {
        clearTimeout(reqTimeout);
      }

      await new Promise((resolve) => setTimeout(resolve, 400));
    }

    return false;
  }

  private terminateChild(child: ChildProcess, name: ServiceName): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) {
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        resolve();
      };

      child.once("exit", done);

      const killTimer = setTimeout(() => {
        this.emitLog(name, "warn", `Force-killing ${name} after graceful timeout`);
        if (process.platform === "win32" && child.pid) {
          const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
            stdio: "ignore",
            windowsHide: true,
          });
          killer.once("exit", () => {
            try {
              child.kill("SIGKILL");
            } catch {
              // ignore
            }
            done();
          });
          killer.once("error", () => {
            try {
              child.kill("SIGKILL");
            } catch {
              // ignore
            }
            done();
          });
        } else {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
          done();
        }
      }, this.gracefulTimeoutMs);

      try {
        child.kill("SIGTERM");
      } catch {
        done();
      }
    });
  }
}
