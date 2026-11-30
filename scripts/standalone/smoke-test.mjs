#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const IS_WIN = process.platform === "win32";
const bundleDir = path.resolve(process.argv[2] ?? path.join("release-staging", "muzak"));

function terminate(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (IS_WIN && child.pid) {
        const k = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
        k.once("exit", () => resolve());
        k.once("error", () => resolve());
      } else {
        try {
          child.kill("SIGKILL");
        } catch {}
        resolve();
      }
    }, 4_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      child.kill("SIGTERM");
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

async function waitForHttp(url, timeoutMs, opts = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, opts);
      if (res.ok) return res;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
  console.log(`Running standalone bundle smoke test on: ${bundleDir}`);

  const envStoreMod = await import(
    pathToFileURL(path.join(bundleDir, "bot", "dist", "standalone", "envStore.js")).href
  );
  const pathsMod = await import(
    pathToFileURL(path.join(bundleDir, "bot", "dist", "standalone", "paths.js")).href
  );

  const nodeBin = path.join(bundleDir, "runtime", IS_WIN ? "node.exe" : "node");
  const javaBin = path.join(bundleDir, "runtime", "jre", "bin", IS_WIN ? "java.exe" : "java");
  const cipherBin = path.join(bundleDir, "runtime", IS_WIN ? "yt-cipher.exe" : "yt-cipher");
  const lavalinkJar = path.join(bundleDir, "lavalink", "Lavalink.jar");
  const pluginsDir = path.join(bundleDir, "lavalink", "plugins");
  const potEntry = path.join(bundleDir, "pot-provider", "build", "main.js");
  const launcherEntry = path.join(bundleDir, "bot", "dist", "standalone", "launcher.js");

  for (const required of [nodeBin, javaBin, cipherBin, lavalinkJar, potEntry, launcherEntry]) {
    if (!fs.existsSync(required)) {
      throw new Error(`Missing required bundle artifact: ${required}`);
    }
  }

  // Verify launcher --version works using the bundled node binary
  await new Promise((resolve, reject) => {
    const p = spawn(nodeBin, [launcherEntry, "--version"], {
      env: { ...process.env, MUZAK_BUNDLE_DIR: bundleDir },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    p.stdout.on("data", (d) => (out += d.toString()));
    p.once("exit", (code) => {
      if (code === 0 && out.trim()) {
        console.log(`Bundled launcher --version OK: ${out.trim()}`);
        resolve();
      } else {
        reject(new Error(`launcher --version failed with code ${code}: ${out}`));
      }
    });
    p.once("error", reject);
  });

  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "muzak-smoke-"));
  const logsDir = path.join(tmpData, "logs");
  const cacheDir = path.join(tmpData, "cache");
  const workDir = path.join(tmpData, "lavalink-work");
  fs.mkdirSync(logsDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });

  const ytCipherPort = await pathsMod.findAvailablePort(18001);
  const potPort = await pathsMod.findAvailablePort(14416);
  const lavalinkPort = await pathsMod.findAvailablePort(12333);
  const password = "smoke-test-password";
  const cipherToken = "smoke-test-cipher-token";

  const runtimeYml = path.join(tmpData, "lavalink-runtime.yml");
  fs.writeFileSync(
    runtimeYml,
    envStoreMod.renderStandaloneLavalinkConfig({
      lavalinkPort,
      lavalinkPassword: password,
      ytCipherPort,
      ytCipherToken: cipherToken,
      pluginsDir,
      logsDir,
      spotifyLavaSrcEnabled: false,
      spotifyClientId: "",
      spotifyClientSecret: "",
    }),
    "utf8",
  );

  const children = [];
  try {
    // 1. yt-cipher
    const cipherProc = spawn(cipherBin, [], {
      cwd: cacheDir,
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: String(ytCipherPort),
        API_TOKEN: cipherToken,
        OVERRIDE_SCRIPT_VARIANT: "IAS",
        XDG_CACHE_HOME: cacheDir,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(cipherProc);
    cipherProc.stderr.on("data", (d) => process.stderr.write(`[yt-cipher] ${d}`));

    // 2. pot-provider
    const potProc = spawn(
      nodeBin,
      [potEntry, "--host", "127.0.0.1", "--port", String(potPort)],
      {
        cwd: path.join(bundleDir, "pot-provider"),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    children.push(potProc);
    potProc.stderr.on("data", (d) => process.stderr.write(`[pot-provider] ${d}`));

    await waitForHttp(`http://127.0.0.1:${ytCipherPort}/metrics`, 15_000);
    console.log(`yt-cipher healthy on 127.0.0.1:${ytCipherPort}`);

    // Wait for pot-provider HTTP listener to accept connections (GET /ping or POST /get_pot)
    const potDeadline = Date.now() + 15_000;
    let potListening = false;
    while (Date.now() < potDeadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${potPort}/ping`);
        if (res.status > 0) {
          potListening = true;
          break;
        }
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    if (!potListening) {
      throw new Error(`pot-provider failed to listen on 127.0.0.1:${potPort}`);
    }
    console.log(`pot-provider listening on 127.0.0.1:${potPort}`);

    // 3. Lavalink on minimal jlink JRE with offline pre-bundled plugins
    const lavalinkProc = spawn(
      javaBin,
      [
        "-Xmx512M",
        "-jar",
        lavalinkJar,
        `--spring.config.additional-location=file:${runtimeYml.replace(/\\/g, "/")}`,
      ],
      {
        cwd: workDir,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    children.push(lavalinkProc);
    lavalinkProc.stdout.on("data", (d) => process.stdout.write(`[lavalink] ${d}`));
    lavalinkProc.stderr.on("data", (d) => process.stderr.write(`[lavalink] ${d}`));

    const versionRes = await waitForHttp(`http://127.0.0.1:${lavalinkPort}/version`, 45_000, {
      headers: { Authorization: password },
    });
    const lavalinkVersion = (await versionRes.text()).trim();
    console.log(`Lavalink healthy on 127.0.0.1:${lavalinkPort} (version: ${lavalinkVersion})`);

    const infoRes = await fetch(`http://127.0.0.1:${lavalinkPort}/v4/info`, {
      headers: { Authorization: password },
    });
    if (!infoRes.ok) {
      throw new Error(`Lavalink /v4/info returned HTTP ${infoRes.status}`);
    }
    const info = await infoRes.json();
    const pluginNames = (info.plugins ?? []).map((p) => p.name);
    console.log("Loaded Lavalink plugins:", pluginNames);
    if (!pluginNames.some((n) => /youtube/i.test(n))) {
      throw new Error(`Expected youtube plugin to be loaded, got: ${JSON.stringify(pluginNames)}`);
    }
    if (!pluginNames.some((n) => /lavasrc/i.test(n))) {
      throw new Error(`Expected lavasrc plugin to be loaded, got: ${JSON.stringify(pluginNames)}`);
    }

    console.log("Smoke test PASSED!");
  } finally {
    for (const child of children.reverse()) {
      await terminate(child);
    }
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("Smoke test FAILED:", err);
  process.exit(1);
});
