import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  ensureInternalSecrets,
  hasRequiredCredentials,
  loadStandaloneEnv,
  parseEnvFile,
  renderStandaloneLavalinkConfig,
  saveStandaloneEnv,
  serializeEnvFile,
} from "../src/standalone/envStore.js";
import {
  checkExistingInstance,
  removeInstanceLock,
  writeInstanceLock,
} from "../src/standalone/instanceLock.js";
import {
  findAvailablePort,
  isHeadlessEnvironment,
  parseCliArgs,
  resolveBundleRoot,
  resolveDataDir,
} from "../src/standalone/paths.js";
import {
  ServiceSupervisor,
  type LogEntry,
  type ServiceName,
} from "../src/standalone/supervisor.js";
import { checkForUpdate, compareSemver } from "../src/standalone/updateChecker.js";
import { StandaloneWebServer } from "../src/standalone/webServer.js";

test("parseCliArgs parses flags and overrides cleanly", () => {
  const opts = parseCliArgs([
    "--data-dir",
    "/srv/muzak",
    "--headless",
    "--setup",
    "--port=9999",
  ]);
  assert.equal(opts.dataDir, "/srv/muzak");
  assert.equal(opts.headless, true);
  assert.equal(opts.noBrowser, true);
  assert.equal(opts.forceSetup, true);
  assert.equal(opts.dashboardPort, 9999);
  assert.equal(opts.showHelp, false);
  assert.equal(opts.showVersion, false);

  assert.equal(parseCliArgs(["--version"]).showVersion, true);
  assert.equal(parseCliArgs(["-h"]).showHelp, true);
});

test("resolveDataDir, resolveBundleRoot, and isHeadlessEnvironment honor platform conventions", () => {
  assert.equal(
    resolveDataDir({
      platform: "linux",
      homeDir: "/home/pi",
      env: {},
    }),
    "/home/pi/.local/share/muzak",
  );
  assert.equal(
    resolveDataDir({
      platform: "linux",
      homeDir: "/home/pi",
      env: { XDG_DATA_HOME: "/mnt/data" },
    }),
    "/mnt/data/muzak",
  );
  assert.equal(
    resolveDataDir({
      platform: "win32",
      homeDir: "C:\\Users\\Alice",
      env: { APPDATA: "C:\\Users\\Alice\\AppData\\Roaming" },
    }),
    path.join("C:\\Users\\Alice\\AppData\\Roaming", "Muzak"),
  );
  assert.equal(
    resolveDataDir({
      cliDataDir: "/custom/dir",
      platform: "linux",
      homeDir: "/home/pi",
      env: { MUZAK_DATA_DIR: "/ignored" },
    }),
    path.resolve("/custom/dir"),
  );

  assert.equal(
    resolveBundleRoot("/tmp/bundle/bot/dist/standalone", {}),
    path.resolve("/tmp/bundle"),
  );
  assert.equal(
    resolveBundleRoot("/ignored", { MUZAK_BUNDLE_DIR: "/opt/muzak" }),
    path.resolve("/opt/muzak"),
  );

  assert.equal(isHeadlessEnvironment({ platform: "linux", env: {} }), true);
  assert.equal(isHeadlessEnvironment({ platform: "linux", env: { DISPLAY: ":0" } }), false);
  assert.equal(
    isHeadlessEnvironment({ platform: "linux", env: { WAYLAND_DISPLAY: "wayland-0" } }),
    false,
  );
  assert.equal(isHeadlessEnvironment({ platform: "win32", env: {} }), false);
  assert.equal(isHeadlessEnvironment({ platform: "win32", cliHeadless: true, env: {} }), true);
});

test("findAvailablePort falls back to a free port when preferred port is occupied", async () => {
  const blocker = net.createServer();
  await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", () => resolve()));
  const addr = blocker.address();
  const occupiedPort = typeof addr === "object" && addr ? addr.port : 0;
  assert.ok(occupiedPort > 0);

  try {
    const picked = await findAvailablePort(occupiedPort, "127.0.0.1");
    assert.ok(picked > 0);
    assert.notEqual(picked, occupiedPort);
  } finally {
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
  }
});

test("envStore round-trips env files, enforces 0600 permissions, validates credentials, and renders offline Lavalink YAML", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "muzak-env-"));
  try {
    const envPath = path.join(tmpDir, ".env");
    assert.deepEqual(loadStandaloneEnv(envPath), {});
    assert.equal(hasRequiredCredentials({}), false);
    assert.equal(
      hasRequiredCredentials({
        DISCORD_TOKEN: "your_discord_bot_token_here",
        DISCORD_CLIENT_ID: "12345",
      }),
      false,
    );

    const { values: withSecrets, changed } = ensureInternalSecrets({
      DISCORD_TOKEN: "real-token-123",
      DISCORD_CLIENT_ID: "987654321",
      COMMAND_PREFIX: "! ",
    });
    assert.equal(changed, true);
    assert.ok(withSecrets.LAVALINK_PASSWORD && withSecrets.LAVALINK_PASSWORD.length >= 32);
    assert.ok(withSecrets.YT_CIPHER_TOKEN && withSecrets.YT_CIPHER_TOKEN.length >= 32);
    assert.equal(hasRequiredCredentials(withSecrets), true);

    saveStandaloneEnv(envPath, withSecrets);
    if (process.platform !== "win32") {
      const mode = fs.statSync(envPath).mode & 0o777;
      assert.equal(mode, 0o600);
    }

    const reloaded = loadStandaloneEnv(envPath);
    assert.deepEqual(reloaded, withSecrets);
    assert.deepEqual(parseEnvFile(serializeEnvFile({ A: "hello world", B: "plain" })), {
      A: "hello world",
      B: "plain",
    });

    const yml = renderStandaloneLavalinkConfig({
      lavalinkPort: 2444,
      lavalinkPassword: "pw-secret",
      ytCipherPort: 8111,
      ytCipherToken: "cipher-secret",
      pluginsDir: "/bundle/lavalink/plugins",
      logsDir: "/data/logs",
      spotifyLavaSrcEnabled: false,
      spotifyClientId: "",
      spotifyClientSecret: "",
    });
    assert.ok(yml.includes("port: 2444"));
    assert.ok(yml.includes('pluginsDir: "/bundle/lavalink/plugins"'));
    assert.ok(!yml.includes("dependency:"), "Offline standalone YAML must omit plugin download specs");
    assert.ok(yml.includes('url: "http://127.0.0.1:8111"'));
    assert.ok(yml.includes("resamplingQuality: HIGH"));
    assert.ok(yml.includes('path: "/data/logs"'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("instanceLock detects live instances via health probe and cleans up stale locks", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "muzak-lock-"));
  const lockPath = path.join(tmpDir, "instance.json");
  try {
    // Stale PID lock is removed automatically
    writeInstanceLock(lockPath, {
      pid: 999_999_999,
      port: 8787,
      token: "stale-tok",
      startedAt: new Date().toISOString(),
    });
    const stale = await checkExistingInstance(lockPath);
    assert.equal(stale.running, false);
    assert.equal(fs.existsSync(lockPath), false);

    // Live PID + healthy response returns running=true and tokenized URL
    writeInstanceLock(lockPath, {
      pid: process.pid,
      port: 8799,
      token: "live-tok",
      startedAt: new Date().toISOString(),
    });
    const live = await checkExistingInstance(lockPath, (async () =>
      new Response(JSON.stringify({ ok: true, app: "muzak-standalone" }), {
        status: 200,
      })) as typeof fetch);
    assert.equal(live.running, true);
    assert.equal(live.dashboardUrl, "http://127.0.0.1:8799/?token=live-tok");

    // removeInstanceLock only removes if PID matches
    removeInstanceLock(lockPath, process.pid + 1);
    assert.equal(fs.existsSync(lockPath), true);
    removeInstanceLock(lockPath, process.pid);
    assert.equal(fs.existsSync(lockPath), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("compareSemver and checkForUpdate handle newer releases and network errors safely", async () => {
  assert.equal(compareSemver("0.1.0", "v0.2.0"), true);
  assert.equal(compareSemver("0.2.0", "v0.2.0"), false);
  assert.equal(compareSemver("1.0.0", "v0.9.9"), false);
  assert.equal(compareSemver("0.1.0", "v0.1.1"), true);

  const newer = await checkForUpdate("0.1.0", (async () =>
    new Response(
      JSON.stringify({
        tag_name: "v0.3.0",
        html_url: "https://github.com/ycangurkok/muzak/releases/tag/v0.3.0",
      }),
      { status: 200 },
    )) as typeof fetch);
  assert.equal(newer.updateAvailable, true);
  assert.equal(newer.latestVersion, "v0.3.0");

  const offline = await checkForUpdate("0.1.0", (async () => {
    throw new Error("offline");
  }) as typeof fetch);
  assert.equal(offline.updateAvailable, false);
  assert.equal(offline.latestVersion, null);
});

test("StandaloneWebServer enforces session token auth, masks secrets, saves config, and streams logs", async () => {
  const token = "test-session-token-1234567890";
  const logs: LogEntry[] = [
    { ts: new Date().toISOString(), service: "launcher", level: "info", message: "Booted" },
  ];
  const listeners = new Set<(entry: LogEntry) => void>();
  let savedPayload: unknown = null;
  const controlActions: string[] = [];

  const web = new StandaloneWebServer({
    port: 0,
    sessionToken: token,
    version: "0.2.0",
    dataDir: "/tmp/muzak-data",
    getConfigured: () => Boolean(savedPayload),
    getRunning: () => false,
    getServices: () => [
      { name: "yt-cipher", state: "stopped", pid: null, port: null, restarts: 0, lastError: null },
    ],
    getPorts: () => null,
    getUpdateInfo: () => ({
      updateAvailable: false,
      currentVersion: "0.2.0",
      latestVersion: null,
      releaseUrl: null,
    }),
    getMaskedConfig: () => ({
      hasDiscordToken: true,
      discordClientId: "123456",
      discordGuildId: "",
      prefixCommandsEnabled: true,
      commandPrefix: "!",
      defaultVolume: 100,
      emptyChannelDisconnectSec: 60,
      idleDisconnectSec: 300,
      logLevel: "info",
      spotifyLavaSrcEnabled: false,
      spotifyClientId: "",
      hasSpotifyClientSecret: false,
    }),
    saveConfig: async (payload) => {
      savedPayload = payload;
    },
    handleControl: async (action) => {
      controlActions.push(action);
    },
    getRecentLogs: () => logs,
    subscribeLogs: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  });

  const port = await web.start();
  const base = `http://127.0.0.1:${port}`;
  try {
    // Public localhost health check succeeds without token
    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200);
    assert.equal(((await health.json()) as { app: string }).app, "muzak-standalone");

    // Protected endpoints reject unauthenticated requests
    const unauth = await fetch(`${base}/api/status`);
    assert.equal(unauth.status, 401);
    await unauth.body?.cancel();

    // Foreign Origin header is rejected with 403
    const csrf = await fetch(`${base}/api/status`, {
      headers: { "X-Muzak-Token": token, Origin: "https://evil.example" },
    });
    assert.equal(csrf.status, 403);
    await csrf.body?.cancel();

    // Token query param sets HttpOnly cookie and redirects to /
    const authRedirect = await fetch(`${base}/?token=${token}`, { redirect: "manual" });
    assert.equal(authRedirect.status, 302);
    const setCookie = authRedirect.headers.get("set-cookie") ?? "";
    assert.ok(setCookie.includes("muzak_session="));
    assert.ok(setCookie.includes("HttpOnly"));
    await authRedirect.body?.cancel();

    // Authenticated GET /api/config returns masked secrets (never raw DISCORD_TOKEN)
    const cfgRes = await fetch(`${base}/api/config`, {
      headers: { "X-Muzak-Token": token },
    });
    assert.equal(cfgRes.status, 200);
    const cfgJson = (await cfgRes.json()) as Record<string, unknown>;
    assert.equal(cfgJson.hasDiscordToken, true);
    assert.equal("discordToken" in cfgJson, false);
    assert.equal(cfgJson.emptyChannelDisconnectSec, 60);
    assert.equal(cfgJson.idleDisconnectSec, 300);

    // Authenticated POST /api/config saves settings (including 0 auto-leave disable values)
    const saveRes = await fetch(`${base}/api/config`, {
      method: "POST",
      headers: { "X-Muzak-Token": token, "Content-Type": "application/json" },
      body: JSON.stringify({
        discordToken: "tok",
        discordClientId: "cid",
        emptyChannelDisconnectSec: 0,
        idleDisconnectSec: 120,
      }),
    });
    assert.equal(saveRes.status, 200);
    await saveRes.body?.cancel();
    assert.deepEqual(savedPayload, {
      discordToken: "tok",
      discordClientId: "cid",
      emptyChannelDisconnectSec: 0,
      idleDisconnectSec: 120,
    });

    // Control action works
    const ctrlRes = await fetch(`${base}/api/control`, {
      method: "POST",
      headers: { "X-Muzak-Token": token, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "restart" }),
    });
    assert.equal(ctrlRes.status, 200);
    await ctrlRes.body?.cancel();
    assert.deepEqual(controlActions, ["restart"]);
  } finally {
    await web.stop();
  }
});

test("ServiceSupervisor starts services, captures logs, auto-restarts crashes, and shuts down cleanly", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "muzak-sup-"));
  const sleepScript = path.join(tmpDir, "stay.ts");
  const crashScript = path.join(tmpDir, "crash.ts");

  // Works under both Deno and Node 22 (--experimental-strip-types or plain JS)
  const stayJs = path.join(tmpDir, "stay.mjs");
  const crashJs = path.join(tmpDir, "crash.mjs");
  fs.writeFileSync(
    stayJs,
    'console.log("service-up"); setInterval(() => {}, 1000);\n',
    "utf8",
  );
  fs.writeFileSync(
    crashJs,
    'console.error("crash-once"); process.exit(1);\n',
    "utf8",
  );
  void sleepScript;
  void crashScript;

  const runtimeCmd = process.execPath;
  const runtimeArgsFor = (file: string) =>
    path.basename(runtimeCmd).toLowerCase().includes("deno")
      ? ["run", "--allow-env", file]
      : [file];

  const supervisor = new ServiceSupervisor({
    bundleRoot: tmpDir,
    dataDir: tmpDir,
    skipHealthProbes: true,
    gracefulTimeoutMs: 500,
    restartBackoffMs: [30, 30],
    maxRestartsInWindow: 2,
    restartWindowMs: 10_000,
    buildSpecsOverride: (): Record<ServiceName, { command: string; args: string[]; cwd: string; env: Record<string, string | undefined> }> => ({
      "yt-cipher": { command: runtimeCmd, args: runtimeArgsFor(stayJs), cwd: tmpDir, env: process.env },
      "pot-provider": { command: runtimeCmd, args: runtimeArgsFor(stayJs), cwd: tmpDir, env: process.env },
      lavalink: { command: runtimeCmd, args: runtimeArgsFor(stayJs), cwd: tmpDir, env: process.env },
      bot: { command: runtimeCmd, args: runtimeArgsFor(crashJs), cwd: tmpDir, env: process.env },
    }),
  });

  try {
    await supervisor.startAll({
      DISCORD_TOKEN: "tok",
      DISCORD_CLIENT_ID: "cid",
    });

    // Wait briefly for crash + backoff restarts -> degraded state
    await new Promise((resolve) => setTimeout(resolve, 600));

    const statuses = supervisor.getStatus();
    const lavalinkStatus = statuses.find((s) => s.name === "lavalink");
    const botStatus = statuses.find((s) => s.name === "bot");

    assert.equal(lavalinkStatus?.state, "running");
    assert.ok(lavalinkStatus?.pid && lavalinkStatus.pid > 0);
    assert.ok(
      botStatus?.restarts && botStatus.restarts >= 1,
      `Expected bot to attempt restart after crash, got ${JSON.stringify(botStatus)}`,
    );

    const recent = supervisor.getRecentLogs();
    assert.ok(recent.some((l) => l.message.includes("service-up")));
  } finally {
    await supervisor.stopAll();
    const afterStop = supervisor.getStatus();
    assert.ok(afterStop.every((s) => s.state === "stopped" && s.pid === null));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
