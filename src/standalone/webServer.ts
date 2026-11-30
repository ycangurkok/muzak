import crypto from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AllocatedPorts, LogEntry, ServiceStatusSnapshot } from "./supervisor.js";
import type { UpdateCheckResult } from "./updateChecker.js";

export interface MaskedStandaloneConfig {
  hasDiscordToken: boolean;
  discordClientId: string;
  discordGuildId: string;
  prefixCommandsEnabled: boolean;
  commandPrefix: string;
  defaultVolume: number;
  emptyChannelDisconnectSec: number;
  idleDisconnectSec: number;
  logLevel: string;
  spotifyLavaSrcEnabled: boolean;
  spotifyClientId: string;
  hasSpotifyClientSecret: boolean;
}

export interface ConfigUpdatePayload {
  discordToken?: string;
  discordClientId?: string;
  discordGuildId?: string;
  prefixCommandsEnabled?: boolean;
  commandPrefix?: string;
  defaultVolume?: number;
  emptyChannelDisconnectSec?: number;
  idleDisconnectSec?: number;
  logLevel?: string;
  spotifyLavaSrcEnabled?: boolean;
  spotifyClientId?: string;
  spotifyClientSecret?: string;
  restartAfterSave?: boolean;
}

export type ControlAction = "start" | "stop" | "restart" | "quit";

export interface StandaloneWebServerDeps {
  port: number;
  sessionToken: string;
  version: string;
  dataDir: string;
  getConfigured: () => boolean;
  getRunning: () => boolean;
  getServices: () => ServiceStatusSnapshot[];
  getPorts: () => AllocatedPorts | null;
  getUpdateInfo: () => UpdateCheckResult;
  getMaskedConfig: () => MaskedStandaloneConfig;
  saveConfig: (payload: ConfigUpdatePayload) => Promise<void>;
  handleControl: (action: ControlAction) => Promise<void>;
  getRecentLogs: () => LogEntry[];
  subscribeLogs: (listener: (entry: LogEntry) => void) => () => void;
}

function timingSafeMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

function readJsonBody(req: IncomingMessage, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;

    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          resolve(parsed as Record<string, unknown>);
        } else {
          reject(new Error("Expected JSON object"));
        }
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });

    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function renderDashboardHtml(version: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Muzak — Control Panel</title>
<style>
  :root {
    --bg: #0b0d12;
    --card: #131722;
    --card-border: #23293a;
    --text: #e6eaf2;
    --muted: #8b95ab;
    --accent: #22d3ee;
    --accent-dim: rgba(34, 211, 238, 0.14);
    --green: #22c55e;
    --yellow: #f59e0b;
    --red: #ef4444;
    --input: #0e1119;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: radial-gradient(circle at top, #131926 0%, var(--bg) 55%);
    color: var(--text);
    font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    min-height: 100vh;
  }
  .wrap { max-width: 960px; margin: 0 auto; padding: 28px 20px 48px; }
  header {
    display: flex; align-items: center; justify-content: space-between;
    gap: 16px; flex-wrap: wrap; margin-bottom: 22px;
  }
  .brand { display: flex; align-items: center; gap: 14px; }
  .logo {
    width: 44px; height: 44px; border-radius: 12px;
    background: linear-gradient(135deg, #1b2233, #0e121c);
    border: 1px solid var(--card-border);
    display: grid; place-items: center; font-weight: 800; letter-spacing: -1px;
    color: #fff; box-shadow: 0 0 22px rgba(34, 211, 238, 0.15);
  }
  .logo span { color: var(--accent); }
  h1 { margin: 0; font-size: 22px; }
  .sub { color: var(--muted); font-size: 13px; margin-top: 2px; }
  .banner {
    display: none; align-items: center; justify-content: space-between; gap: 12px;
    padding: 12px 16px; border-radius: 10px; margin-bottom: 18px;
    background: var(--accent-dim); border: 1px solid rgba(34, 211, 238, 0.35);
    font-size: 14px;
  }
  .banner a { color: var(--accent); font-weight: 600; text-decoration: none; }
  .grid {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(195px, 1fr));
    gap: 12px; margin-bottom: 18px;
  }
  .card {
    background: var(--card); border: 1px solid var(--card-border);
    border-radius: 12px; padding: 16px;
  }
  .svc-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
  .svc-name { font-weight: 600; font-size: 14px; }
  .dot { width: 10px; height: 10px; border-radius: 999px; background: var(--muted); }
  .dot.running { background: var(--green); box-shadow: 0 0 10px var(--green); }
  .dot.starting, .dot.restarting { background: var(--yellow); }
  .dot.error, .dot.degraded { background: var(--red); }
  .svc-meta { font-size: 12px; color: var(--muted); }
  .controls { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 18px; }
  button {
    cursor: pointer; border-radius: 9px; padding: 9px 15px; font-weight: 600;
    font-size: 13px; border: 1px solid var(--card-border);
    background: #1b2131; color: var(--text); transition: 0.15s ease;
  }
  button:hover { border-color: #3a4562; background: #222a3e; }
  button.primary { background: var(--accent); color: #041318; border-color: var(--accent); }
  button.primary:hover { filter: brightness(1.08); }
  button.danger { background: rgba(239, 68, 68, 0.14); color: #fca5a5; border-color: rgba(239, 68, 68, 0.35); }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  .section-title {
    display: flex; align-items: center; justify-content: space-between;
    margin: 0 0 14px; font-size: 16px;
  }
  form .row { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 14px; margin-bottom: 14px; }
  label { display: block; font-size: 12px; color: var(--muted); margin-bottom: 6px; font-weight: 600; }
  input[type="text"], input[type="password"], input[type="number"], select {
    width: 100%; padding: 10px 12px; border-radius: 8px;
    border: 1px solid var(--card-border); background: var(--input); color: var(--text);
    font-size: 13px; outline: none;
  }
  input:focus, select:focus { border-color: var(--accent); }
  .check { display: flex; align-items: center; gap: 8px; margin-top: 24px; font-size: 13px; color: var(--text); }
  .hint { font-size: 12px; color: var(--muted); margin: 4px 0 0; }
  details { margin: 12px 0 16px; }
  summary { cursor: pointer; color: var(--muted); font-size: 13px; user-select: none; }
  .msg { font-size: 13px; margin-left: 10px; }
  .msg.ok { color: var(--green); }
  .msg.err { color: var(--red); }
  .logs {
    background: #080a0f; border: 1px solid var(--card-border); border-radius: 10px;
    padding: 12px; height: 280px; overflow-y: auto;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12px; line-height: 1.5; white-space: pre-wrap; word-break: break-word;
  }
  .log-line { margin: 0 0 2px; }
  .log-ts { color: #5b657c; }
  .log-svc { color: var(--accent); font-weight: 600; }
  .log-warn { color: #fbbf24; }
  .log-error { color: #f87171; }
  .hidden { display: none; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div class="brand">
      <div class="logo">M<span>Z</span></div>
      <div>
        <h1>Muzak Standalone</h1>
        <div class="sub" id="meta-line">v${version} • Local control panel</div>
      </div>
    </div>
    <div class="controls" style="margin:0;">
      <button id="btn-toggle-settings">Settings</button>
      <button id="btn-start" class="primary">Start</button>
      <button id="btn-restart">Restart</button>
      <button id="btn-stop">Stop</button>
      <button id="btn-quit" class="danger">Quit Muzak</button>
    </div>
  </header>

  <div id="update-banner" class="banner">
    <span id="update-text"></span>
    <a id="update-link" href="#" target="_blank" rel="noreferrer">Download Release →</a>
  </div>

  <div id="setup-card" class="card" style="margin-bottom: 18px;">
    <h2 class="section-title">
      <span id="setup-heading">Discord Bot Setup</span>
      <a href="https://discord.com/developers/applications" target="_blank" rel="noreferrer" style="color:var(--accent);font-size:12px;text-decoration:none;">Open Discord Developer Portal →</a>
    </h2>
    <form id="config-form">
      <div class="row">
        <div>
          <label for="discordToken">Discord Bot Token *</label>
          <input id="discordToken" type="password" autocomplete="off" placeholder="Paste bot token from Developer Portal → Bot" />
          <div class="hint" id="token-hint">Stored locally in your user data directory (never shared).</div>
        </div>
        <div>
          <label for="discordClientId">Application (Client) ID *</label>
          <input id="discordClientId" type="text" autocomplete="off" placeholder="e.g. 123456789012345678" />
          <div class="hint">Found under General Information → Application ID.</div>
        </div>
      </div>
      <div class="row">
        <div>
          <label for="discordGuildId">Server (Guild) ID (Optional)</label>
          <input id="discordGuildId" type="text" autocomplete="off" placeholder="Leave blank for global slash commands" />
          <div class="hint">Optional: registers slash commands instantly in one server.</div>
        </div>
        <div>
          <label class="check">
            <input id="prefixCommandsEnabled" type="checkbox" />
            Enable prefix commands (e.g. <code>!play</code>, <code>!search</code>)
          </label>
          <div class="hint">Requires enabling <strong>Message Content Intent</strong> in Developer Portal → Bot.</div>
        </div>
      </div>
      <details>
        <summary>Advanced Settings (prefix, volume, auto-leave, log level, optional Spotify API)</summary>
        <div class="row" style="margin-top:12px;">
          <div>
            <label for="commandPrefix">Command Prefix</label>
            <input id="commandPrefix" type="text" value="!" maxlength="4" />
          </div>
          <div>
            <label for="defaultVolume">Default Volume (1–200)</label>
            <input id="defaultVolume" type="number" min="1" max="200" value="100" />
          </div>
          <div>
            <label for="logLevel">Log Level</label>
            <select id="logLevel">
              <option value="info">info</option>
              <option value="debug">debug</option>
              <option value="warn">warn</option>
              <option value="error">error</option>
            </select>
          </div>
        </div>
        <div class="row">
          <div>
            <label for="emptyChannelDisconnectSec">Empty Voice Channel Auto-Leave (seconds)</label>
            <input id="emptyChannelDisconnectSec" type="number" min="0" max="86400" value="60" />
            <div class="hint">Disconnect after everyone leaves voice (default: 60s; 0 = disabled).</div>
          </div>
          <div>
            <label for="idleDisconnectSec">Idle Queue Auto-Leave (seconds)</label>
            <input id="idleDisconnectSec" type="number" min="0" max="86400" value="300" />
            <div class="hint">Disconnect after queue finishes with nothing playing (default: 300s; 0 = disabled).</div>
          </div>
        </div>
        <div class="row">
          <div>
            <label class="check" style="margin-top:8px;">
              <input id="spotifyLavaSrcEnabled" type="checkbox" />
              Use native LavaSrc Spotify API (optional; Spotify works without this)
            </label>
          </div>
          <div>
            <label for="spotifyClientId">Spotify Client ID</label>
            <input id="spotifyClientId" type="text" autocomplete="off" />
          </div>
          <div>
            <label for="spotifyClientSecret">Spotify Client Secret</label>
            <input id="spotifyClientSecret" type="password" autocomplete="off" />
          </div>
        </div>
      </details>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
        <button type="submit" class="primary" id="btn-save">Save &amp; Start Bot</button>
        <span id="form-msg" class="msg"></span>
      </div>
    </form>
  </div>

  <div class="grid" id="services-grid"></div>

  <div class="card">
    <div class="section-title">
      <span>Live Logs</span>
      <div style="display:flex;gap:8px;">
        <button id="btn-clear-logs" type="button" style="padding:5px 10px;font-size:12px;">Clear</button>
      </div>
    </div>
    <div id="logs" class="logs"></div>
  </div>
</div>

<script>
const $ = (id) => document.getElementById(id);
let configured = false;
let settingsManuallyToggled = false;

async function api(path, opts = {}) {
  const res = await fetch(path, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || ("HTTP " + res.status));
  return data;
}

function renderServices(services) {
  const grid = $("services-grid");
  grid.innerHTML = "";
  for (const svc of services) {
    const el = document.createElement("div");
    el.className = "card";
    const meta = [
      "State: " + svc.state,
      svc.port ? "Port: " + svc.port : null,
      svc.pid ? "PID: " + svc.pid : null,
      svc.restarts > 0 ? "Restarts: " + svc.restarts : null,
    ].filter(Boolean).join(" • ");
    el.innerHTML =
      '<div class="svc-head"><span class="svc-name"></span><span class="dot"></span></div>' +
      '<div class="svc-meta"></div>' +
      (svc.lastError ? '<div class="svc-meta" style="color:#f87171;margin-top:6px;"></div>' : '');
    el.querySelector(".svc-name").textContent = svc.name;
    el.querySelector(".dot").classList.add(svc.state);
    const metas = el.querySelectorAll(".svc-meta");
    metas[0].textContent = meta;
    if (svc.lastError && metas[1]) metas[1].textContent = svc.lastError;
    grid.appendChild(el);
  }
}

async function refreshStatus() {
  try {
    const st = await api("/api/status");
    configured = st.configured;
    $("meta-line").textContent = "v" + st.version + " • Data: " + st.dataDir;
    renderServices(st.services);
    $("btn-start").disabled = !st.configured || st.running;
    $("btn-restart").disabled = !st.configured;
    $("btn-stop").disabled = !st.running;
    $("btn-save").textContent = st.running ? "Save & Restart Bot" : "Save & Start Bot";

    if (!settingsManuallyToggled) {
      $("setup-card").classList.toggle("hidden", st.configured);
    }
    if (st.update && st.update.updateAvailable) {
      $("update-banner").style.display = "flex";
      $("update-text").textContent = "A newer Muzak release is available: " + st.update.latestVersion + " (current: v" + st.update.currentVersion + ")";
      $("update-link").href = st.update.releaseUrl || "https://github.com/ycangurkok/muzak/releases";
    }
  } catch (err) {
    // Ignore transient poll errors while quitting
  }
}

async function loadConfigForm() {
  const cfg = await api("/api/config");
  $("discordToken").value = "";
  $("discordToken").placeholder = cfg.hasDiscordToken
    ? "Saved (leave blank to keep existing token)"
    : "Paste bot token from Developer Portal → Bot";
  $("discordClientId").value = cfg.discordClientId || "";
  $("discordGuildId").value = cfg.discordGuildId || "";
  $("prefixCommandsEnabled").checked = Boolean(cfg.prefixCommandsEnabled);
  $("commandPrefix").value = cfg.commandPrefix || "!";
  $("defaultVolume").value = cfg.defaultVolume || 100;
  $("emptyChannelDisconnectSec").value = cfg.emptyChannelDisconnectSec ?? 60;
  $("idleDisconnectSec").value = cfg.idleDisconnectSec ?? 300;
  $("logLevel").value = cfg.logLevel || "info";
  $("spotifyLavaSrcEnabled").checked = Boolean(cfg.spotifyLavaSrcEnabled);
  $("spotifyClientId").value = cfg.spotifyClientId || "";
  $("spotifyClientSecret").value = "";
  $("spotifyClientSecret").placeholder = cfg.hasSpotifyClientSecret ? "Saved (leave blank to keep)" : "";
}

function appendLog(entry) {
  const box = $("logs");
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  const line = document.createElement("div");
  line.className = "log-line " + (entry.level === "error" ? "log-error" : entry.level === "warn" ? "log-warn" : "");
  const ts = document.createElement("span");
  ts.className = "log-ts";
  ts.textContent = "[" + entry.ts.slice(11, 19) + "] ";
  const svc = document.createElement("span");
  svc.className = "log-svc";
  svc.textContent = "[" + entry.service + "] ";
  line.appendChild(ts);
  line.appendChild(svc);
  line.appendChild(document.createTextNode(entry.message));
  box.appendChild(line);
  while (box.childNodes.length > 400) box.removeChild(box.firstChild);
  if (atBottom) box.scrollTop = box.scrollHeight;
}

$("btn-toggle-settings").addEventListener("click", () => {
  settingsManuallyToggled = true;
  $("setup-card").classList.toggle("hidden");
  if (!$("setup-card").classList.contains("hidden")) {
    loadConfigForm().catch(() => {});
  }
});

$("btn-clear-logs").addEventListener("click", () => { $("logs").innerHTML = ""; });

for (const [id, action] of [["btn-start","start"],["btn-restart","restart"],["btn-stop","stop"],["btn-quit","quit"]]) {
  $(id).addEventListener("click", async () => {
    if (action === "quit" && !confirm("Stop Muzak and shut down all services?")) return;
    try {
      await api("/api/control", { method: "POST", body: JSON.stringify({ action }) });
      if (action === "quit") {
        $("meta-line").textContent = "Shutting down... You can close this tab.";
      } else {
        await refreshStatus();
      }
    } catch (err) {
      alert(err.message);
    }
  });
}

$("config-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const msg = $("form-msg");
  msg.className = "msg";
  msg.textContent = "Saving...";
  try {
    const emptySec = Number.parseInt($("emptyChannelDisconnectSec").value, 10);
    const idleSec = Number.parseInt($("idleDisconnectSec").value, 10);
    await api("/api/config", {
      method: "POST",
      body: JSON.stringify({
        discordToken: $("discordToken").value.trim() || undefined,
        discordClientId: $("discordClientId").value.trim(),
        discordGuildId: $("discordGuildId").value.trim(),
        prefixCommandsEnabled: $("prefixCommandsEnabled").checked,
        commandPrefix: $("commandPrefix").value.trim() || "!",
        defaultVolume: Number.parseInt($("defaultVolume").value, 10) || 100,
        emptyChannelDisconnectSec: Number.isFinite(emptySec) && emptySec >= 0 ? emptySec : 60,
        idleDisconnectSec: Number.isFinite(idleSec) && idleSec >= 0 ? idleSec : 300,
        logLevel: $("logLevel").value,
        spotifyLavaSrcEnabled: $("spotifyLavaSrcEnabled").checked,
        spotifyClientId: $("spotifyClientId").value.trim(),
        spotifyClientSecret: $("spotifyClientSecret").value.trim() || undefined,
        restartAfterSave: true,
      }),
    });
    msg.className = "msg ok";
    msg.textContent = "Saved! Starting Muzak...";
    settingsManuallyToggled = false;
    await loadConfigForm();
    await refreshStatus();
  } catch (err) {
    msg.className = "msg err";
    msg.textContent = err.message;
  }
});

const ev = new EventSource("/api/logs/stream");
ev.onmessage = (e) => {
  try { appendLog(JSON.parse(e.data)); } catch {}
};

loadConfigForm().catch(() => {});
refreshStatus();
setInterval(refreshStatus, 2500);
</script>
</body>
</html>`;
}

export class StandaloneWebServer {
  private readonly deps: StandaloneWebServerDeps;
  private server: http.Server | null = null;
  private boundPort: number;
  private readonly sseClients = new Set<ServerResponse>();
  private unsubscribeLogs: (() => void) | null = null;

  constructor(deps: StandaloneWebServerDeps) {
    this.deps = deps;
    this.boundPort = deps.port;
  }

  getPort(): number {
    return this.boundPort;
  }

  getAuthUrl(): string {
    return `http://127.0.0.1:${this.boundPort}/?token=${encodeURIComponent(this.deps.sessionToken)}`;
  }

  async start(): Promise<number> {
    if (this.server) return this.boundPort;

    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });

    this.unsubscribeLogs = this.deps.subscribeLogs((entry) => {
      const payload = `data: ${JSON.stringify(entry)}\n\n`;
      for (const client of this.sseClients) {
        try {
          client.write(payload);
        } catch {
          this.sseClients.delete(client);
        }
      }
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(this.deps.port, "127.0.0.1", () => {
        const addr = this.server!.address();
        if (addr && typeof addr === "object") {
          this.boundPort = addr.port;
        }
        resolve();
      });
    });

    return this.boundPort;
  }

  async stop(): Promise<void> {
    this.unsubscribeLogs?.();
    this.unsubscribeLogs = null;

    for (const client of this.sseClients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    this.sseClients.clear();

    const srv = this.server;
    this.server = null;
    if (!srv) return;

    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
    });
  }

  private isAuthorized(req: IncomingMessage): boolean {
    const headerToken = req.headers["x-muzak-token"];
    if (typeof headerToken === "string" && timingSafeMatch(headerToken, this.deps.sessionToken)) {
      return true;
    }

    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies.muzak_session;
    if (cookieToken && timingSafeMatch(cookieToken, this.deps.sessionToken)) {
      return true;
    }

    return false;
  }

  private hasForeignOrigin(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    if (!origin) return false;
    const allowed = `http://127.0.0.1:${this.boundPort}`;
    const allowedLocalhost = `http://localhost:${this.boundPort}`;
    return origin !== allowed && origin !== allowedLocalhost;
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${this.boundPort}`);
    const method = req.method ?? "GET";

    if (method === "GET" && url.pathname === "/api/health") {
      sendJson(res, 200, { ok: true, app: "muzak-standalone", version: this.deps.version });
      return;
    }

    if (this.hasForeignOrigin(req)) {
      sendJson(res, 403, { error: "Cross-origin requests are not allowed." });
      return;
    }

    if (method === "GET" && url.pathname === "/") {
      const queryToken = url.searchParams.get("token");
      if (queryToken && timingSafeMatch(queryToken, this.deps.sessionToken)) {
        res.writeHead(302, {
          Location: "/",
          "Set-Cookie": `muzak_session=${encodeURIComponent(this.deps.sessionToken)}; HttpOnly; SameSite=Strict; Path=/`,
          "Cache-Control": "no-store",
        });
        res.end();
        return;
      }

      if (!this.isAuthorized(req)) {
        res.writeHead(401, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Unauthorized. Open Muzak using the tokenized localhost URL shown in your terminal.");
        return;
      }

      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Frame-Options": "DENY",
      });
      res.end(renderDashboardHtml(this.deps.version));
      return;
    }

    if (!this.isAuthorized(req)) {
      sendJson(res, 401, { error: "Unauthorized" });
      return;
    }

    if (method === "GET" && url.pathname === "/api/status") {
      sendJson(res, 200, {
        version: this.deps.version,
        dataDir: this.deps.dataDir,
        configured: this.deps.getConfigured(),
        running: this.deps.getRunning(),
        services: this.deps.getServices(),
        ports: this.deps.getPorts(),
        update: this.deps.getUpdateInfo(),
      });
      return;
    }

    if (method === "GET" && url.pathname === "/api/config") {
      sendJson(res, 200, this.deps.getMaskedConfig());
      return;
    }

    if (method === "POST" && url.pathname === "/api/config") {
      try {
        const body = await readJsonBody(req);
        await this.deps.saveConfig(body as ConfigUpdatePayload);
        sendJson(res, 200, { ok: true });
      } catch (error) {
        sendJson(res, 400, {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }

    if (method === "POST" && url.pathname === "/api/control") {
      try {
        const body = await readJsonBody(req);
        const action = body.action;
        if (action !== "start" && action !== "stop" && action !== "restart" && action !== "quit") {
          sendJson(res, 400, { error: "Invalid action" });
          return;
        }
        sendJson(res, 200, { ok: true, action });
        void this.deps.handleControl(action);
      } catch (error) {
        sendJson(res, 400, {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }

    if (method === "GET" && url.pathname === "/api/logs/stream") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      for (const entry of this.deps.getRecentLogs()) {
        res.write(`data: ${JSON.stringify(entry)}\n\n`);
      }
      this.sseClients.add(res);
      req.on("close", () => {
        this.sseClients.delete(res);
      });
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  }
}
