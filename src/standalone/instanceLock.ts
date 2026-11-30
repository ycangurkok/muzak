import fs from "node:fs";
import path from "node:path";

export interface InstanceLockInfo {
  pid: number;
  port: number;
  token: string;
  startedAt: string;
}

export interface ExistingInstanceResult {
  running: boolean;
  dashboardUrl: string | null;
  info: InstanceLockInfo | null;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    // EPERM means process exists but belongs to another user/privilege level
    return code === "EPERM";
  }
}

export async function checkExistingInstance(
  lockPath: string,
  fetchFn: typeof fetch = fetch,
): Promise<ExistingInstanceResult> {
  if (!fs.existsSync(lockPath)) {
    return { running: false, dashboardUrl: null, info: null };
  }

  let parsed: Partial<InstanceLockInfo>;
  try {
    parsed = JSON.parse(fs.readFileSync(lockPath, "utf8")) as Partial<InstanceLockInfo>;
  } catch {
    safeUnlink(lockPath);
    return { running: false, dashboardUrl: null, info: null };
  }

  if (
    typeof parsed.pid !== "number" ||
    typeof parsed.port !== "number" ||
    typeof parsed.token !== "string" ||
    !parsed.token
  ) {
    safeUnlink(lockPath);
    return { running: false, dashboardUrl: null, info: null };
  }

  if (!isPidAlive(parsed.pid)) {
    safeUnlink(lockPath);
    return { running: false, dashboardUrl: null, info: null };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1_500);
  try {
    const res = await fetchFn(`http://127.0.0.1:${parsed.port}/api/health`, {
      signal: controller.signal,
    });
    if (res.ok) {
      const body = (await res.json()) as { ok?: unknown; app?: unknown };
      if (body.ok === true && body.app === "muzak-standalone") {
        const info: InstanceLockInfo = {
          pid: parsed.pid,
          port: parsed.port,
          token: parsed.token,
          startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : "",
        };
        return {
          running: true,
          dashboardUrl: `http://127.0.0.1:${info.port}/?token=${encodeURIComponent(info.token)}`,
          info,
        };
      }
    }
  } catch {
    // Health endpoint unreachable -> treat lock as stale
  } finally {
    clearTimeout(timeout);
  }

  safeUnlink(lockPath);
  return { running: false, dashboardUrl: null, info: null };
}

export function writeInstanceLock(lockPath: string, info: InstanceLockInfo): void {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  fs.writeFileSync(lockPath, JSON.stringify(info, null, 2), {
    encoding: "utf8",
    mode: 0o600,
  });
  if (process.platform !== "win32") {
    fs.chmodSync(lockPath, 0o600);
  }
}

export function removeInstanceLock(lockPath: string, ownerPid: number): void {
  if (!fs.existsSync(lockPath)) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath, "utf8")) as { pid?: unknown };
    if (parsed.pid === ownerPid) {
      safeUnlink(lockPath);
    }
  } catch {
    safeUnlink(lockPath);
  }
}

function safeUnlink(targetPath: string): void {
  try {
    fs.unlinkSync(targetPath);
  } catch {
    // Ignore missing/locked cleanup race
  }
}
