#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..", "..");
const IS_WIN = process.platform === "win32";

function parseArgs(argv) {
  let outDir = path.join(REPO_ROOT, "release-staging", "muzak");
  let versionOverride = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out" && argv[i + 1]) {
      outDir = path.resolve(argv[++i]);
    } else if (argv[i] === "--version" && argv[i + 1]) {
      versionOverride = argv[++i].replace(/^v/i, "");
    }
  }
  return { outDir, versionOverride };
}

function readVersionsEnv(filePath) {
  const out = {};
  for (const raw of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq > 0) {
      out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
    }
  }
  return out;
}

function run(cmd, args, opts = {}) {
  const needsShell = IS_WIN && (cmd === "npm" || cmd === "npx");
  console.log(`> ${cmd} ${args.join(" ")}`);
  execFileSync(cmd, args, {
    stdio: "inherit",
    shell: needsShell,
    ...opts,
  });
}

async function downloadFile(url, destPath) {
  console.log(`> downloading ${url} -> ${destPath}`);
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok || !res.body) {
    throw new Error(`Failed to download ${url}: HTTP ${res.status}`);
  }
  const tmpPath = `${destPath}.tmp`;
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmpPath));
  fs.renameSync(tmpPath, destPath);
}

function resolveJlink() {
  const exe = IS_WIN ? "jlink.exe" : "jlink";
  if (process.env.JAVA_HOME) {
    const candidate = path.join(process.env.JAVA_HOME, "bin", exe);
    if (fs.existsSync(candidate)) return candidate;
  }
  return exe;
}

async function main() {
  const { outDir, versionOverride } = parseArgs(process.argv.slice(2));
  const versions = readVersionsEnv(path.join(SCRIPT_DIR, "versions.env"));

  console.log(`Building Muzak standalone bundle into: ${outDir}`);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, "runtime"), { recursive: true });
  fs.mkdirSync(path.join(outDir, "bot"), { recursive: true });
  fs.mkdirSync(path.join(outDir, "lavalink", "plugins"), { recursive: true });
  fs.mkdirSync(path.join(outDir, "pot-provider"), { recursive: true });
  fs.mkdirSync(path.join(outDir, "assets"), { recursive: true });

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muzak-build-"));
  try {
    // 1. Build Muzak bot + standalone launcher
    console.log("\n=== [1/7] Building Muzak TypeScript sources ===");
    run("npm", ["run", "build"], { cwd: REPO_ROOT });

    fs.cpSync(path.join(REPO_ROOT, "dist"), path.join(outDir, "bot", "dist"), { recursive: true });
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
    fs.writeFileSync(
      path.join(outDir, "bot", "package.json"),
      JSON.stringify(pkg, null, 2) + "\n",
      "utf8",
    );
    const lockFile = path.join(REPO_ROOT, "package-lock.json");
    if (fs.existsSync(lockFile)) {
      fs.copyFileSync(lockFile, path.join(outDir, "bot", "package-lock.json"));
      run("npm", ["ci", "--omit=dev", "--no-audit", "--no-fund"], {
        cwd: path.join(outDir, "bot"),
      });
      fs.rmSync(path.join(outDir, "bot", "package-lock.json"), { force: true });
    } else {
      run("npm", ["install", "--omit=dev", "--no-audit", "--no-fund"], {
        cwd: path.join(outDir, "bot"),
      });
    }
    if (versionOverride) {
      pkg.version = versionOverride;
      fs.writeFileSync(
        path.join(outDir, "bot", "package.json"),
        JSON.stringify(pkg, null, 2) + "\n",
        "utf8",
      );
    }

    // 2. Bundle Node 22 binary
    console.log("\n=== [2/7] Bundling Node runtime ===");
    const nodeTarget = path.join(outDir, "runtime", IS_WIN ? "node.exe" : "node");
    fs.copyFileSync(process.execPath, nodeTarget);
    if (!IS_WIN) {
      fs.chmodSync(nodeTarget, 0o755);
    }

    // 3. Build minimal Java 21 JRE via jlink
    console.log("\n=== [3/7] Building minimal JRE with jlink ===");
    const jreOut = path.join(outDir, "runtime", "jre");
    run(resolveJlink(), [
      "--add-modules",
      versions.JLINK_MODULES,
      "--strip-java-debug-attributes",
      "--no-man-pages",
      "--no-header-files",
      "--compress=zip-6",
      "--output",
      jreOut,
    ]);

    // 4. Download Lavalink + pre-bundled plugins
    console.log("\n=== [4/7] Downloading Lavalink and plugins ===");
    const lavalinkUrl = `https://github.com/lavalink-devs/Lavalink/releases/download/${versions.LAVALINK_VERSION}/Lavalink.jar`;
    const ytRepo = versions.YOUTUBE_PLUGIN_SNAPSHOT === "true" ? "snapshots" : "releases";
    const ytPluginUrl = `https://maven.lavalink.dev/${ytRepo}/dev/lavalink/youtube/youtube-plugin/${versions.YOUTUBE_PLUGIN_VERSION}/youtube-plugin-${versions.YOUTUBE_PLUGIN_VERSION}.jar`;
    const lavaSrcUrl = `https://maven.lavalink.dev/releases/com/github/topi314/lavasrc/lavasrc-plugin/${versions.LAVASRC_PLUGIN_VERSION}/lavasrc-plugin-${versions.LAVASRC_PLUGIN_VERSION}.jar`;

    await Promise.all([
      downloadFile(lavalinkUrl, path.join(outDir, "lavalink", "Lavalink.jar")),
      downloadFile(
        ytPluginUrl,
        path.join(outDir, "lavalink", "plugins", `youtube-plugin-${versions.YOUTUBE_PLUGIN_VERSION}.jar`),
      ),
      downloadFile(
        lavaSrcUrl,
        path.join(outDir, "lavalink", "plugins", `lavasrc-plugin-${versions.LAVASRC_PLUGIN_VERSION}.jar`),
      ),
    ]);
    fs.copyFileSync(
      path.join(REPO_ROOT, "lavalink", "application.yml"),
      path.join(outDir, "lavalink", "application.yml"),
    );

    // 5. Build bgutil-ytdlp-pot-provider server
    console.log("\n=== [5/7] Building bgutil-ytdlp-pot-provider ===");
    const potClone = path.join(tmpRoot, "pot-provider");
    run("git", ["clone", "--depth", "1", "--branch", versions.POT_PROVIDER_REF, versions.POT_PROVIDER_REPO, potClone]);
    const potServerDir = path.join(potClone, "server");
    run("npm", ["ci", "--no-audit", "--no-fund"], { cwd: potServerDir });
    run("npx", ["tsc"], { cwd: potServerDir });

    fs.cpSync(path.join(potServerDir, "build"), path.join(outDir, "pot-provider", "build"), {
      recursive: true,
    });
    fs.copyFileSync(
      path.join(potServerDir, "package.json"),
      path.join(outDir, "pot-provider", "package.json"),
    );
    fs.copyFileSync(
      path.join(potServerDir, "package-lock.json"),
      path.join(outDir, "pot-provider", "package-lock.json"),
    );
    run("npm", ["ci", "--omit=dev", "--no-audit", "--no-fund"], {
      cwd: path.join(outDir, "pot-provider"),
    });
    fs.rmSync(path.join(outDir, "pot-provider", "package-lock.json"), { force: true });

    // 6. Compile kikkia/yt-cipher into native binary via deno compile
    console.log("\n=== [6/7] Compiling yt-cipher via deno compile ===");
    const cipherClone = path.join(tmpRoot, "yt-cipher");
    run("git", ["clone", "--depth", "1", "--branch", versions.YT_CIPHER_REF, versions.YT_CIPHER_REPO, cipherClone]);

    const cipherDockerfile = fs.readFileSync(path.join(cipherClone, "Dockerfile"), "utf8");
    const ejsMatch = cipherDockerfile.match(/ARG\s+EJS_COMMIT=([0-9a-f]{7,40})/i);
    if (!ejsMatch) {
      throw new Error("Could not parse EJS_COMMIT from yt-cipher Dockerfile");
    }
    const ejsCommit = ejsMatch[1];
    console.log(`Resolved yt-dlp/ejs commit from yt-cipher Dockerfile: ${ejsCommit}`);

    const ejsDir = path.join(cipherClone, "ejs");
    fs.mkdirSync(ejsDir, { recursive: true });
    run("git", ["init"], { cwd: ejsDir });
    run("git", ["remote", "add", "origin", "https://github.com/yt-dlp/ejs.git"], { cwd: ejsDir });
    run("git", ["fetch", "--depth", "1", "origin", ejsCommit], { cwd: ejsDir });
    run("git", ["checkout", "--detach", "FETCH_HEAD"], { cwd: ejsDir });

    run("deno", ["run", "--allow-read", "--allow-write", "./scripts/patch-ejs.ts"], {
      cwd: cipherClone,
    });
    fs.rmSync(path.join(ejsDir, ".git"), { recursive: true, force: true });

    const cipherTarget = path.join(outDir, "runtime", IS_WIN ? "yt-cipher.exe" : "yt-cipher");
    run(
      "deno",
      [
        "compile",
        "--no-check",
        "--output",
        cipherTarget,
        "--allow-net",
        "--allow-read",
        "--allow-write",
        "--allow-env",
        "--include",
        "worker.ts",
        "server.ts",
      ],
      { cwd: cipherClone },
    );
    if (!IS_WIN) {
      fs.chmodSync(cipherTarget, 0o755);
    }

    // 7. Copy icons and build platform entrypoint
    console.log("\n=== [7/7] Creating platform entrypoint ===");
    fs.copyFileSync(
      path.join(REPO_ROOT, "assets", "muzak-icon.png"),
      path.join(outDir, "assets", "muzak-icon.png"),
    );
    fs.copyFileSync(
      path.join(REPO_ROOT, "assets", "muzak-icon.ico"),
      path.join(outDir, "assets", "muzak-icon.ico"),
    );

    if (IS_WIN) {
      const resObj = path.join(tmpRoot, "win-launcher.res");
      run("windres", [path.join(SCRIPT_DIR, "win-launcher.rc"), "-O", "coff", "-o", resObj], {
        cwd: SCRIPT_DIR,
      });
      run("gcc", [
        "-O2",
        "-Wall",
        "-municode",
        "-static",
        path.join(SCRIPT_DIR, "win-launcher.c"),
        resObj,
        "-o",
        path.join(outDir, "Muzak.exe"),
      ]);
    } else {
      const entryScript = `#!/usr/bin/env sh
set -eu
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
export MUZAK_BUNDLE_DIR="$SCRIPT_DIR"
exec "$SCRIPT_DIR/runtime/node" "$SCRIPT_DIR/bot/dist/standalone/launcher.js" "$@"
`;
      const entryPath = path.join(outDir, "muzak");
      fs.writeFileSync(entryPath, entryScript, { encoding: "utf8", mode: 0o755 });
      fs.chmodSync(entryPath, 0o755);
    }

    console.log(`\nSuccessfully built standalone bundle at ${outDir}`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("Bundle build failed:", err);
  process.exit(1);
});
